// Video passage → animated GIF (KathGifMaker). The passage is sampled at a frame rate; the user may drop single
// frames before exporting. Both steps sample with the same filter, so frame n of the preview is frame n of the GIF.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runFfmpeg, tryUnlink } = require('./ffmpeg');
const { probe } = require('./media');
const { range } = require('./cutter');
const { writeOutput } = require('./output');

const MAX_FRAMES = 600;

// → { success, input: arguments, filter } · { success: false, error }
async function sampling({ videoPath, start, end, fps }, signal) {
  const info = await probe(videoPath);
  if (!info.success) return info;
  const { before, first, last } = await range(info, Number(start), Number(end), true, signal);
  // .ts / .mpg: cut here, by the file's own timestamps, then count from 0 like every other file
  const cut = first === null ? '' : `trim=${first.toFixed(3)}:${last.toFixed(3)},setpts=PTS-${first.toFixed(3)}/TB,`;
  // Pictures and GIFs are shown pixel by pixel, whatever shape the video gives its pixels (DVD, HDV)
  const square = info.stretched ? `,scale=${info.width}:${info.height},setsar=1` : '';
  return { success: true, input: [...before, '-i', info.path], filter: `${cut}fps=${Number(fps)}${square}` };
}

// JPEGs one after another in one buffer. FF D9 ends a picture and cannot occur inside its data.
function splitJpegs(buffer) {
  const out = [];
  let from = 0;
  for (let at = buffer.indexOf('ffd9', from, 'hex'); at !== -1; at = buffer.indexOf('ffd9', from, 'hex')) {
    out.push(buffer.subarray(from, at + 2));
    from = at + 2;
  }
  return out;
}

// → { success, frames: [data URL] }
async function gifFrames(job, { signal, onProgress } = {}) {
  const count = Math.ceil((job.end - job.start) * job.fps);
  if (!(count > 0)) return { success: false, error: 'Khoảng thời gian không hợp lệ' };
  if (count > MAX_FRAMES) return { success: false, error: `Tối đa ${MAX_FRAMES} khung, đoạn này có ${count}. Hãy chọn đoạn ngắn hơn hoặc giảm FPS.` };
  const { input, filter, ...source } = await sampling(job, signal);
  if (!source.success) return source;
  const res = await runFfmpeg([
    ...input, '-an', '-vf', `${filter},scale=w='min(480,iw)':h=-2`, '-c:v', 'mjpeg', '-q:v', '5', '-f', 'image2pipe', '-fps_mode', 'passthrough', '-',
  ], { signal, capture: true });
  if (!res.success) return res;
  onProgress?.(100);
  return { success: true, frames: splitJpegs(res.stdout).map((jpg) => `data:image/jpeg;base64,${jpg.toString('base64')}`) };
}

// [0,1,2,5,7,8] → "between(n,0,2)+between(n,5,5)+between(n,7,8)"
function selection(indices) {
  const runs = [];
  for (const i of [...indices].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && i === last[1] + 1) last[1] = i;
    else runs.push([i, i]);
  }
  return runs.map(([a, b]) => `between(n,${a},${b})`).join('+');
}

// job: { videoPath, outputPath, start, end, fps, frames: indices to keep, delay: ms per frame, width, height (0 = from
// the ratio, both 0 = as the video), loop: 0 = forever, n = play n times }. → { success, outputPath, size }
async function makeGif(job, { signal, onProgress } = {}) {
  if (!job.frames?.length) return { success: false, error: 'Chưa chọn khung nào' };
  const { input, filter, ...source } = await sampling(job, signal);
  if (!source.success) return source;
  const delay = Math.max(20, Number(job.delay) || 100) / 1000; // viewers play anything under 20 ms slower, not faster
  const w = Math.round(Number(job.width) || 0);
  const h = Math.round(Number(job.height) || 0);
  const scale = w || h ? `,scale=${w || -1}:${h || -1}:flags=lanczos` : '';
  const chain = `${filter},select='${selection(job.frames)}',settb=1/1000,setpts=N*${delay}/TB${scale}`; // fps leaves a time base of one frame, too coarse for other delays
  const palette = path.join(os.tmpdir(), `kathsub_palette_${Date.now()}.png`);
  const duration = job.frames.length * delay;
  try {
    // One palette for the whole GIF first; doing both in one pass would hold every frame in memory
    const first = await runFfmpeg(['-y', ...input, '-an', '-vf', `${chain},palettegen=stats_mode=diff`, '-frames:v', '1', palette], { signal });
    if (!first.success) return first;
    onProgress?.(35);
    const res = await writeOutput(job.outputPath, job.videoPath, (partial) => runFfmpeg([
      '-y', ...input, '-i', palette, '-an', '-lavfi', `[0:v]${chain}[v];[v][1:v]paletteuse=dither=sierra2_4a:diff_mode=rectangle`,
      // GIF counts in hundredths of a second; left alone, ffmpeg would round to whole source frames
      '-fps_mode', 'passthrough', '-enc_time_base', '1/100', '-loop', String(loopFlag(job.loop)), '-final_delay', String(Math.round(delay * 100)), partial,
    ], { signal, duration, onProgress: (p) => onProgress?.(35 + Math.round(p * 0.64)) }));
    if (!res.success) return res;
    onProgress?.(100);
    return { ...res, size: (await fs.promises.stat(res.outputPath)).size };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    tryUnlink(palette);
  }
}

// ffmpeg counts repeats after the first play: 0 = forever, -1 = play once, 2 = three times
const loopFlag = (plays) => (plays > 1 ? plays - 1 : plays === 1 ? -1 : 0);

module.exports = { gifFrames, makeGif, splitJpegs, selection, MAX_FRAMES };
