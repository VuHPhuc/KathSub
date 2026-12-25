// Quick work on one video file (KathTrimmer's three functions): cut out a passage, cut in two, make it smaller.
// Cutting copies the streams, so it is fast and lossless. A copied clip has to begin on a key frame; MP4 / MOV can
// tell the player to skip to the chosen moment, other formats start up to a few seconds early. `precise` re-encodes
// and is exact everywhere.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runFfmpeg } = require('./ffmpeg');
const { probe, audioWarning, hasIndex, openSource, PATIENT } = require('./media');
const { writeOutput } = require('./output');
const { planCompression, pixelFormat, MIN_KBPS } = require('./smartCompress');

const COMPRESSED_MARK = 'KathSubCompressed';
const CRF = { light: 18, balanced: 23, strong: 28 };
// All real pictures (V: without cover art), sounds and subtitles of the file
const ALL_STREAMS = ['-map', '0:V', '-map', '0:a?', '-map', '0:s?'];
// For encoding: one picture and the sounds ffmpeg can decode. A single one it cannot would stop the whole job.
const decodable = (sounds) => ['-map', '0:V:0', ...sounds.flatMap((s) => ['-map', s])];
const isMp4 = (file) => /\.(mp4|m4v|mov)$/i.test(file);
const FAST_START = (file) => (isMp4(file) ? ['-movflags', '+faststart'] : []);

// x264 / x265 in yuv420p refuse an odd width or height: the last column or row goes, the rest stays untouched
const EVEN_SIZE = ['-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2'];

// Timestamp (s, as stored in the file) of the last key frame at or before `start` in a file without an index, where
// ffmpeg's seek lands anywhere between two key frames and the picture up to the next one would be missing from the clip.
// null = there is none.
// Reads packets without decoding them: the last half minute first, everything only when that holds no key frame.
async function keyFrameBefore(info, start, signal) {
  const target = info.start + start;
  for (const from of [Math.max(0, start - 30), 0]) {
    const res = await runFfmpeg([
      '-copyts', ...(from > 0 ? ['-ss', from.toFixed(3)] : []), '-t', (start - from + 1).toFixed(3), '-i', info.path,
      '-map', '0:V:0', '-c', 'copy', '-f', 'framecrc', '-',
    ], { signal, capture: true });
    if (!res.success) return null;
    // Lines "0, dts, pts, duration, size, crc", then the flags unless they are just "key frame" (0x1); pts can be missing
    const text = res.stdout.toString();
    const [, num, den] = text.match(/^#tb 0: (\d+)\/(\d+)/m) || [];
    const keys = [...text.matchAll(/^0, *(-?\d+), *(-?\d+),(?!.*F=0x[\dA-F]*[02468ACE]\b).*$/gm)]
      .map((m) => ({ dts: (m[1] * num) / den, pts: (m[2] * num) / den }))
      .filter((k) => Math.max(k.dts, k.pts) <= target);
    if (keys.length) return keys[keys.length - 1].dts;
    if (from === 0) return null;
  }
  return null;
}

// How to read start…end of the file. before: arguments for `-i` ; first, last: null when those are enough, otherwise
// the timestamps between which the output has to take what it gets. precise: the frames are decoded, not copied
async function range(info, start, end, precise, signal) {
  if (start === 0 || hasIndex(info)) {
    return { before: [...(start > 0 ? ['-ss', start.toFixed(3)] : []), '-t', (end - start).toFixed(3)], first: null, last: null };
  }
  const key = await keyFrameBefore(info, start, signal);
  // Seek roughly to before that key frame, then drop what comes before the wanted moment: the key frame itself when
  // copying (the clip starts early, as in MKV), `start` when decoding. -copyts: both in the file's own timestamps,
  // which ffmpeg otherwise shifts by an amount that depends on the tracks in use.
  const near = key === null ? 0 : Math.max(0, key - info.start - 2);
  return {
    before: ['-copyts', ...(near > 0 ? ['-ss', near.toFixed(3)] : []), '-t', (end - near + 1).toFixed(3)],
    first: precise || key === null ? info.start + start : key - 0.01,
    last: info.start + end,
  };
}

// → { success, outputPath }
async function cutClip({ info, outputPath, start, end, precise = false }, { signal, onProgress } = {}) {
  const { before, first, last } = await range(info, start, end, precise, signal);
  const after = first === null ? [] : ['-ss', first.toFixed(3), '-t', (last - first).toFixed(3)];
  const { input, sounds } = openSource(info, { before, tracks: precise ? info.audioTracks : [] });
  const codec = precise
    ? [...decodable(sounds), ...PATIENT, ...EVEN_SIZE, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k']
    // The frames before `start` get negative times, which the MP4 writer turns into that instruction to skip
    : [...ALL_STREAMS, '-c', 'copy', ...(isMp4(outputPath) ? [] : ['-avoid_negative_ts', 'make_zero'])];
  return writeOutput(outputPath, info.path, (partial) => runFfmpeg([
    '-y', ...input, ...after, ...codec, ...FAST_START(outputPath), partial,
  ], { signal, onProgress, duration: end - start, allPictures: precise }));
}

// parts: [{ start, end, outputPath }] → { success, files, warning? } ; files already written stay when a later one fails
async function cutParts({ videoPath, parts, precise }, { signal, onProgress } = {}) {
  const info = await probe(videoPath, signal);
  if (!info.success) return info;
  const files = [];
  for (const [i, part] of parts.entries()) {
    const start = Math.max(0, Number(part.start) || 0);
    const end = Math.min(info.duration || Infinity, Number(part.end) || 0);
    if (!(end - start >= 0.1)) return { success: false, error: 'Khoảng cắt không hợp lệ', files };
    const res = await cutClip({ info, start, end, precise, outputPath: part.outputPath }, {
      signal, onProgress: (p) => onProgress?.(Math.round((i * 100 + p) / parts.length)),
    });
    if (!res.success) return { ...res, files };
    files.push(res.outputPath);
  }
  onProgress?.(100);
  return { success: true, files, ...(precise && audioWarning(info)) };
}

// Subtitles a compressed file can keep. MP4 holds only its own kind, so a video with others becomes an MKV, which also
// takes the fonts they need.
const MP4_SUBS = new Set(['mov_text']);
const MKV_SUBS = new Set(['subrip', 'ass', 'ssa', 'webvtt', 'hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle']);
const compressedExt = (info) => (info.subtitleTracks.some((s) => MKV_SUBS.has(s.codec)) ? '.mkv' : '.mp4');

const MP4_SOUNDS = ['aac', 'mp3', 'ac3', 'eac3'];
const MKV_SOUNDS = [...MP4_SOUNDS, 'opus', 'vorbis', 'flac', 'dts', 'truehd'];
const AAC_KBPS = 192;
const canCopy = (info, track) => (compressedExt(info) === '.mkv' ? MKV_SOUNDS : MP4_SOUNDS).includes(track.codec);

const videoCodec = (codec, more = []) => (codec === 'h265'
  ? ['-c:v', 'libx265', '-x265-params', ['log-level=error', ...more].join(':')]
  : ['-c:v', 'libx264']);

// What the sounds of the compressed file will weigh → { success, bytes, lean }
// lean: all of them have to be made smaller, because the untouched ones would take too much of targetBytes
async function audioBytes(info, targetBytes, signal) {
  const aac = (AAC_KBPS * 125) * info.duration;
  const kept = info.audioTracks.filter((t) => canCopy(info, t));
  let bytes = (info.audioTracks.length - kept.length) * aac;
  if (kept.length) {
    const res = await runFfmpeg(['-i', info.path, ...kept.flatMap((t) => ['-map', `0:${t.index}`]), '-c', 'copy', '-f', 'null', '-'], { signal });
    if (!res.success) return res;
    bytes += Number((res.stderr.match(/audio:\s*(\d+)k/i) || [])[1] || 0) * 1024;
  }
  const small = info.audioTracks.length * aac;
  const lean = targetBytes > 0 && bytes > targetBytes * 0.2 && small < bytes;
  return { success: true, bytes: lean ? small : bytes, lean };
}

// How strong the compression can be → see decide() in smartCompress.js. targetBytes: 0 = as small as still looks sharp
const planCompress = ({ videoPath, codec = 'h265', targetBytes = 0 }, run) => planCompression({
  videoPath, codec, targetBytes, encoding: { video: videoCodec, filter: EVEN_SIZE, audioBytes },
}, run);

// Two passes: the first learns where the bits are needed, the second spends exactly what targetBytes leaves for the
// picture. Should the result still be too big, the second runs again with a little less.
async function encodeToSize({ info, codec, targetBytes, sound, before, after, partial }, { signal, onProgress }) {
  // What the container adds for every picture and every piece of sound (about 47 a second), and a little to spare
  const container = info.duration * ((info.fps || 25) + 47 * info.audioTracks.length) * 14;
  const picture = targetBytes * 0.985 - sound.bytes - container;
  let kbps = Math.floor((picture * 8) / info.duration / 1000);
  if (kbps < MIN_KBPS) return { success: false, code: 'targetTooSmall', error: 'Dung lượng này quá nhỏ cho độ dài của video' };
  // The encoders write their notes under a relative name: x265 cannot take a path with a drive letter
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kathsub_2pass_'));
  const pass = (n) => [
    ...videoCodec(codec, [`pass=${n}`, 'stats=pass.log', ...(n === 1 ? ['no-slow-firstpass=1'] : [])]),
    ...(codec === 'h265' ? [] : ['-pass', String(n), '-passlogfile', 'pass']),
    '-b:v', `${kbps}k`, '-preset', 'medium', '-pix_fmt', pixelFormat(info, codec),
  ];
  try {
    const first = await runFfmpeg(['-y', '-i', info.path, '-map', '0:V:0', '-an', '-sn', ...PATIENT, ...EVEN_SIZE, ...pass(1), '-f', 'null', '-'], {
      signal, cwd: dir, duration: info.duration, onProgress: (p) => onProgress?.(Math.round(p * 0.35)),
    });
    if (!first.success) return first;
    for (let attempt = 1; ; attempt++) {
      const res = await runFfmpeg(['-y', ...before, ...pass(2), ...after, partial], {
        signal, cwd: dir, duration: info.duration, allPictures: true, onProgress: (p) => onProgress?.(Math.round(35 + p * 0.64)),
      });
      if (!res.success) return res;
      const { size } = await fs.promises.stat(partial);
      if (size <= targetBytes || attempt === 3) return res;
      kbps = Math.floor(kbps * (targetBytes / size) * 0.98);
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// codec: 'h264' | 'h265' ; how strong, either quality: 'light' | 'balanced' | 'strong', or what planCompress() answered:
// crf and / or targetBytes (never larger than that; without crf the file uses all of it)
// → { success, outputPath, before, after, warning? }, sizes in bytes
async function compressVideo({ videoPath, outputPath, codec = 'h264', quality = 'balanced', crf = null, targetBytes = 0 }, { signal, onProgress } = {}) {
  const info = await probe(videoPath, signal);
  if (!info.success) return info;
  const sound = targetBytes > 0 ? await audioBytes(info, targetBytes, signal) : { success: true, lean: false };
  if (!sound.success) return sound;
  const mkv = /\.mkv$/i.test(outputPath);
  // Each sound stays as it is where the file can hold it
  const audio = info.audioTracks.flatMap((t, i) => (canCopy(info, t) && !sound.lean ? [`-c:a:${i}`, 'copy'] : [`-c:a:${i}`, 'aac', `-b:a:${i}`, `${AAC_KBPS}k`]));
  const subs = info.subtitleTracks.filter((s) => (mkv ? MKV_SUBS : MP4_SUBS).has(s.codec));
  const { input, sounds } = openSource(info);
  const before = [
    ...input, ...decodable(sounds), ...subs.flatMap((s) => ['-map', `0:${s.index}`]), ...(mkv ? ['-map', '0:t?', '-c:t', 'copy'] : []),
    ...PATIENT, ...EVEN_SIZE,
  ];
  const after = [
    ...(codec === 'h265' && !mkv ? ['-tag:v', 'hvc1'] : []), ...audio, ...(subs.length ? ['-c:s', 'copy'] : []),
    '-metadata', `comment=${COMPRESSED_MARK}`, ...FAST_START(outputPath),
  ];
  const strength = Number(crf) > 0 ? Number(crf) : targetBytes > 0 ? null : CRF[quality] ?? CRF.balanced;
  const res = await writeOutput(outputPath, info.path, async (partial) => {
    if (strength !== null) {
      const done = await runFfmpeg([
        '-y', ...before, ...videoCodec(codec), '-crf', String(strength), '-preset', 'medium', '-pix_fmt', pixelFormat(info, codec), ...after, partial,
      ], { signal, onProgress, duration: info.duration, allPictures: true });
      if (!done.success || !(targetBytes > 0) || (await fs.promises.stat(partial)).size <= targetBytes) return done;
    }
    return encodeToSize({ info, codec, targetBytes, sound, before, after, partial }, { signal, onProgress });
  });
  if (!res.success) return res;
  onProgress?.(100);
  const size = (await fs.promises.stat(res.outputPath)).size;
  return { ...res, before: info.size, after: size, ...(targetBytes > 0 && size > targetBytes ? { warning: 'compressOver' } : {}), ...audioWarning(info) };
}

module.exports = { cutParts, planCompress, compressVideo, compressedExt, range, COMPRESSED_MARK };
