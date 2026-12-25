// Final video: picture edits (crop, mirror, turn), shape (ratio, size, fps), stickers, burned-in subtitles, the mix of
// the original sound with the dub, and the speed of it all.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runFfmpeg, buildASS, assResolution, getFontsDir, escapeFilterPath, tryUnlink } = require('./ffmpeg');
const { probe, audioWarning, openSource, PATIENT } = require('./media');
const { writeOutput } = require('./output');

const RATIOS = { '9:16': 9 / 16, '16:9': 16 / 9, '4:5': 4 / 5, '1:1': 1 };
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const clamp = (v, lo, hi, dflt) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.max(lo, Math.min(hi, Number(v))) : dflt);

// The user's edits of the picture itself, in this order: crop (fractions of the source), mirror, turn clockwise.
// → { filters, width, height } ; src/utils/picture.js draws the same in the preview
function pictureFilters(info, picture) {
  let { width, height } = info;
  // Square pixels first: every size after this, and the letters libass draws, count in them
  const filters = info.stretched ? [`scale=${width}:${height},setsar=1`] : [];
  const c = picture?.crop;
  if (c) {
    const w = Math.min(even(clamp(c.w, 0.02, 1, 1) * width), width);
    const h = Math.min(even(clamp(c.h, 0.02, 1, 1) * height), height);
    filters.push(`crop=${w}:${h}:${Math.min(width - w, Math.round(clamp(c.x, 0, 1, 0) * width))}:${Math.min(height - h, Math.round(clamp(c.y, 0, 1, 0) * height))}`);
    [width, height] = [w, h];
  }
  if (picture?.flipH) filters.push('hflip');
  if (picture?.flipV) filters.push('vflip');
  const turn = { 90: 'transpose=1', 180: 'hflip,vflip', 270: 'transpose=2' }[picture?.rotate];
  if (turn) filters.push(turn);
  return picture?.rotate % 180 === 90 ? { filters, width: height, height: width } : { filters, width, height };
}

// Output picture for a source of w×h. canvas: { ratio: 'source' | '9:16'…, size: 'source' | short side in px }
function outputSize(w, h, { ratio = 'source', size = 'source' } = {}) {
  const r = RATIOS[ratio] || w / h;
  const short = Number(size) > 0 ? Number(size) : Math.min(w, h);
  return r >= 1 ? { width: even(short * r), height: even(short) } : { width: even(short), height: even(short / r) };
}

// contain = whole picture with black bars, cover = fills the frame and cuts the sides
function shapeFilter(src, out, fit = 'contain') {
  if (src.width === out.width && src.height === out.height) return '';
  const { width: w, height: h } = out;
  return fit === 'cover'
    ? `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`
    : `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
}

// amix and atempo count samples and ignore timestamps: silence has to fill a late start and holes of the original
// sound, or everything after them, the dub included, plays at the wrong time
const ON_TIME = 'aresample=async=1:first_pts=0';

// sounds: the source's own, as given by openSource
function audioGraph({ sounds, origVolume, dubIndex, dubVolume, normalize, speed = 1 }) {
  const orig = sounds.length > 0;
  const dub = dubIndex != null && dubVolume > 0;
  if (!orig && !dub) return { args: ['-an'], filters: [] };
  const codec = ['-c:a', 'aac', '-b:a', '192k'];
  const tail = [
    ...(normalize ? ['loudnorm=I=-14:TP=-1.5:LRA=11'] : []),
    ...(speed !== 1 ? [`atempo=${speed}`] : []), // keeps the pitch
    'aresample=48000',
  ];
  // Nothing to mix: every track stays (languages, commentary, separate microphone), each treated the same
  if (!dub) {
    return { args: [...sounds.flatMap((s) => ['-map', s]), '-af', [ON_TIME, `volume=${origVolume}`, ...tail].join(','), ...codec], filters: [] };
  }
  const filters = [`[${dubIndex}:a:0]volume=${dubVolume}[a_dub]`];
  if (orig) {
    filters.push(`[${sounds[0]}]${ON_TIME},volume=${origVolume}[a_orig]`);
    // normalize=0: amix would otherwise halve both sounds, whatever volumes the user set
    tail.unshift('amix=inputs=2:duration=longest:dropout_transition=0:normalize=0');
  }
  filters.push(`${orig ? '[a_orig]' : ''}[a_dub]${tail.join(',')}[a_out]`);
  return { args: ['-map', '[a_out]', ...codec], filters };
}

const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p'];

// job: { videoPath, outputPath, subtitles, overlays, canvas: { ratio, size, fit, fps },
//        picture: { crop, flipH, flipV, rotate, speed }, audio: { origVolume, dubPath, dubVolume, normalize } }
// Overlay images are drawn by the renderer for a 1080 px short side and scaled here to the real one.
// → { success, outputPath (see writeOutput), width, height, duration, warning? } | cancelled | { success: false, error }
async function renderVideo(job, { signal, onProgress } = {}) {
  const info = await probe(job.videoPath, signal);
  if (!info.success) return info;
  if (!info.hasVideo || !info.width) return { success: false, error: 'File không có hình ảnh video' };
  const speed = clamp(job.picture?.speed, 0.5, 2, 1);
  const length = info.duration / speed;

  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const tmp = os.tmpdir();
  const temps = [];

  try {
    const origVolume = clamp(job.audio?.origVolume, 0, 2, 1);
    const { input: inputs, sounds } = openSource(info, { tracks: origVolume > 0 ? info.audioTracks : [] });
    let inputCount = inputs.filter((arg) => arg === '-i').length;

    const pic = pictureFilters(info, job.picture);
    const out = outputSize(pic.width, pic.height, job.canvas);
    const { resX, resY } = assResolution(out.width, out.height);
    // At another speed the frames are first retimed (at the end), and only then brought to a steady rate
    const fps = Number(job.canvas?.fps) > 0 ? Number(job.canvas.fps) : 0;
    const chain = [...pic.filters, shapeFilter(pic, out, job.canvas?.fit), fps && speed === 1 ? `fps=${fps}` : ''].filter(Boolean);
    const filters = [`[0:v:0]${chain.length ? chain.join(',') : 'null'}[v0]`];
    let stream = 'v0';

    const unit = Math.min(out.width, out.height) / 1080;
    (job.overlays || []).forEach((ov, i) => {
      const m = String(ov.imageDataUrl || '').match(/^data:image\/[\w.+-]+;base64,(.+)$/);
      if (!m) return;
      const img = `kathsub_ov_${stamp}_${i}.png`;
      fs.writeFileSync(path.join(tmp, img), Buffer.from(m[1], 'base64'));
      temps.push(path.join(tmp, img));
      // A single frame, not `-loop 1`: overlay repeats it, and an endless input would never let the export finish
      inputs.push('-i', path.join(tmp, img));
      filters.push(`[${inputCount}:v]scale=w='max(2,iw*${unit.toFixed(5)})':h=-1[ov${i}]`);
      filters.push(`[${stream}][ov${i}]overlay=x=main_w*${(clamp(ov.x, 0, 100, 50) / 100).toFixed(4)}-overlay_w/2:y=main_h*${(clamp(ov.y, 0, 100, 50) / 100).toFixed(4)}-overlay_h/2:enable='between(t,${ov.startTime.toFixed(3)},${ov.endTime.toFixed(3)})'[vo${i}]`);
      stream = `vo${i}`;
      inputCount++;
    });

    if (job.subtitles?.length) {
      const ass = `kathsub_burn_${stamp}.ass`;
      fs.writeFileSync(path.join(tmp, ass), buildASS(job.subtitles, resX, resY, { burn: true }), 'utf8');
      temps.push(path.join(tmp, ass));
      const fonts = getFontsDir();
      if (!fonts) console.warn('[render] bundled fonts not found: the burned-in subtitles use system fonts');
      // `ass`, not `subtitles`: that one leaves libass at simple shaping, without the kerning the preview has.
      // The .ass is relative to cwd: no drive letter or quote to escape.
      filters.push(`[${stream}]ass=${ass}${fonts ? `:fontsdir=${escapeFilterPath(fonts)}` : ''}[vsub]`);
      stream = 'vsub';
    }
    if (speed !== 1) {
      filters.push(`[${stream}]setpts=PTS/${speed},fps=${fps || info.fps || 30}[vfast]`);
      stream = 'vfast';
    }

    let dubIndex = null;
    if (job.audio?.dubPath && fs.existsSync(job.audio.dubPath)) {
      inputs.push('-i', path.resolve(job.audio.dubPath));
      dubIndex = inputCount++;
    }
    const audio = audioGraph({
      sounds,
      origVolume,
      dubIndex,
      dubVolume: clamp(job.audio?.dubVolume, 0, 2, 1),
      normalize: Boolean(job.audio?.normalize),
      speed,
    });

    const res = await writeOutput(job.outputPath, job.videoPath, (partial) => runFfmpeg([
      '-y', ...inputs,
      // Two graphs: a single one takes no picture before the sound has begun, and raw pictures are huge to keep waiting
      '-filter_complex', filters.join(';'), ...(audio.filters.length ? ['-filter_complex', audio.filters.join(';')] : []),
      '-map', `[${stream}]`, ...audio.args, ...X264, ...PATIENT,
      ...(length > 0 ? ['-t', length.toFixed(3)] : []),
      ...(/\.(mp4|m4v|mov)$/i.test(partial) ? ['-movflags', '+faststart'] : []),
      partial,
    ], { signal, onProgress, duration: length, cwd: tmp, allPictures: true }));
    if (!res.success) return res;
    onProgress?.(100);
    return { ...res, ...out, duration: length, ...(origVolume > 0 && audioWarning(info)) };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    temps.forEach(tryUnlink);
  }
}

module.exports = { renderVideo };
