// How far one video can be compressed and still look sharp. A few short passages are encoded at several strengths and
// compared with the source by VMAF (0..100: how alike two pictures look to people). From these points come the size of
// the whole file and its score at any strength, and so the strength to use, or a warning that the size asked for is
// too small. The encoding itself is done by cutter.js.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { runFfmpeg } = require('./ffmpeg');
const { probe } = require('./media');

// Strengths tried on the passages. The last one is only there to judge small sizes.
const GRID = { h264: [17, 21, 25, 31], h265: [18, 23, 28, 34] };
// Never stronger than this without being asked: VMAF hardly minds that fine grain and texture are gone, people do
const STRONGEST = { h264: 24, h265: 26 };
const SHARP = 95; // what the app aims for: no difference to be seen in normal viewing
const SOFT = 93; // below this it warns
const WORST_LAG = 4; // the hardest passage may score this much less than the whole
const ROOM = 0.85; // sizes come from passages; closer to the limit than this, two passes keep to it exactly
const WORTH_IT = 0.9; // a result above this share of the source is not worth another generation
const MIN_KBPS = 100; // the encoders do not get below this in any useful way

const PASSAGES = [3, 8]; // for a clip, for five minutes and more: measuring must not take longer than encoding
const PASSAGE_SECONDS = 4;
const KEY_EVERY = 250; // pictures from one key frame to the next, at most (x264 and x265 alike)

const isTenBit = (info) => /p0?1[02]/.test(info.pixFmt);
// H.264 in 10 bits plays almost nowhere, so only H.265 keeps them
const pixelFormat = (info, codec) => (codec === 'h265' && isTenBit(info) ? 'yuv420p10le' : 'yuv420p');

// [{ start, length }], spread over the video. A short one is taken whole.
function passages(duration) {
  const [least, most] = PASSAGES;
  const count = Math.min(most, least + Math.floor(duration / 60));
  if (duration <= count * PASSAGE_SECONDS) return [{ start: 0, length: duration }];
  const step = duration / count;
  return Array.from({ length: count }, (_, i) => ({ start: step * i + (step - PASSAGE_SECONDS) / 2, length: PASSAGE_SECONDS }));
}

// Straight lines through the points [x, y] (x rising), going on beyond both ends
function line(points, x) {
  let i = 1;
  while (i < points.length - 1 && x > points[i][0]) i++;
  const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
  return x1 === x0 ? y0 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
}

// points: [{ crf, bytes (picture of the whole video), score }], crf rising · audioBytes, sourceBytes, targetBytes (0: none)
// → { verdict, crf, bytes, score, sharpCrf, sharpBytes, possible } , sizes of the whole file
//   ok: encode with `crf`, or when that is null, to targetBytes
//   tooSmall: targetBytes would not look sharp; sharpBytes would (null: only about the size of the source would)
//   noGain: no smaller file looks sharp
function decide({ points, codec, duration, audioBytes, sourceBytes, targetBytes = 0 }) {
  // More compression can only make it smaller and worse; a point that says otherwise is noise
  const even = [];
  for (const p of points) {
    const last = even[even.length - 1];
    even.push({ crf: p.crf, bytes: Math.min(p.bytes, last ? last.bytes * 0.999 : Infinity), score: Math.min(p.score, last ? last.score - 0.001 : 100) });
  }
  const sizeAt = (crf) => Math.exp(line(even.map((p) => [p.crf, Math.log(p.bytes)]), crf));
  const scoreAt = (crf) => Math.max(0, Math.min(100, line(even.map((p) => [p.crf, p.score]), crf)));
  const crfForSize = (bytes) => line(even.map((p) => [Math.log(p.bytes), p.crf]).reverse(), Math.log(bytes));
  const crfForScore = line(even.map((p) => [p.score, p.crf]).reverse(), SHARP);

  const crf = Math.round(Math.max(even[0].crf, Math.min(STRONGEST[codec], crfForScore)) * 10) / 10;
  const bytes = sizeAt(crf) + audioBytes;
  const sharpBytes = bytes < sourceBytes * WORTH_IT ? Math.round(bytes) : null;
  const sharp = { crf, sharpCrf: crf, bytes: Math.round(bytes), score: scoreAt(crf), sharpBytes, possible: true };

  const target = targetBytes > 0 && targetBytes < sourceBytes ? targetBytes : 0;
  if (!target || bytes <= target * ROOM) return { ...sharp, verdict: sharpBytes ? 'ok' : 'noGain' };

  const picture = target - audioBytes;
  const possible = (picture * 8) / duration / 1000 >= MIN_KBPS;
  const score = possible ? scoreAt(crfForSize(picture)) : 0;
  return { verdict: score >= SOFT ? 'ok' : 'tooSmall', crf: null, sharpCrf: crf, bytes: target, score, sharpBytes, possible };
}

// Bytes per second that a passage stands for. It begins with a key frame, by far its largest picture, which the whole
// video has much more rarely than once in every few seconds.
function rateOf(sizes, length) {
  const [key = 0, ...others] = sizes;
  const keySeconds = Math.max(length, (KEY_EVERY * length) / Math.max(1, sizes.length));
  return others.reduce((a, b) => a + b, 0) / length + key / keySeconds;
}

// Encodes one passage at every strength in one go, with a lossless copy to compare with
// → { success, points: [{ crf, rate (bytes/s), score }] }
async function measure({ info, dir, codec, start, length, video, filter }, signal) {
  const pix = pixelFormat(info, codec);
  const picture = ['-map', '0:V:0', '-an', '-sn', '-dn', '-map_chapters', '-1', ...filter, '-fps_mode', 'passthrough', '-pix_fmt', pix];
  const crfs = GRID[codec];
  let res = await runFfmpeg([
    '-y', '-ss', start.toFixed(3), '-t', length.toFixed(3), '-i', info.path,
    ...picture, '-c:v', 'ffv1', '-level', '3', '-slices', '16', 'source.mkv',
    ...crfs.flatMap((crf, i) => [...picture, ...video(), '-crf', String(crf), '-preset', 'medium', `try${i}.mkv`]),
  ], { signal, cwd: dir });
  if (!res.success) return res;

  // VMAF is made for 1080p on a screen in front of you, with a second version for 4K. Smaller pictures are enlarged
  // like a player does in full screen: flaws grow with them. Frames are paired by number, whatever their timestamps.
  const short = Math.min(info.width, info.height);
  const scale = short < 1080 ? `,scale=${info.width >= info.height ? '-2:1080' : '1080:-2'}:flags=bicubic` : '';
  const model = short >= 2000 ? 'model=version=vmaf_4k_v0.6.1:' : '';
  const threads = Math.max(1, Math.floor(os.cpus().length / crfs.length));
  const ready = `settb=1/1000,setpts=N*40${scale}`;
  res = await runFfmpeg([
    '-i', 'source.mkv', ...crfs.flatMap((_, i) => ['-i', `try${i}.mkv`]),
    '-lavfi', [
      `[0:v]${ready},split=${crfs.length}${crfs.map((_, i) => `[s${i}]`).join('')}`,
      ...crfs.map((_, i) => `[${i + 1}:v]${ready}[t${i}];[t${i}][s${i}]libvmaf@q${i}=${model}n_threads=${threads}:n_subsample=5[o${i}]`),
    ].join(';'),
    ...crfs.flatMap((_, i) => ['-map', `[o${i}]`]), '-f', 'null', '-',
  ], { signal, cwd: dir });
  if (!res.success) return res;

  const list = await runFfmpeg([
    ...crfs.flatMap((_, i) => ['-i', `try${i}.mkv`]), ...crfs.flatMap((_, i) => ['-map', `${i}:v`]), '-c', 'copy', '-f', 'framecrc', '-',
  ], { signal, cwd: dir, capture: true });
  if (!list.success) return list;
  // Lines "stream, dts, pts, duration, size, crc"
  const packets = [...list.stdout.toString().matchAll(/^(\d+), *-?\d+, *-?\d+, *\d+, *(\d+),/gm)].map((m) => [Number(m[1]), Number(m[2])]);

  const points = [];
  for (const [i, crf] of crfs.entries()) {
    const score = Number(res.stderr.match(new RegExp(`libvmaf@q${i} .*VMAF score: ([\\d.]+)`))?.[1]);
    const sizes = packets.filter(([stream]) => stream === i).map(([, size]) => size);
    if (!Number.isFinite(score) || !sizes.length) return { success: false, error: 'Không đo được độ nét của video này' };
    points.push({ crf, score, rate: rateOf(sizes, length) });
  }
  return { success: true, points };
}

// encoding: how cutter.js would write this video: { video(): encoder arguments, filter, audioBytes }
// → { success, ...decide() } | cancelled | { success: false, error }
async function planCompression({ videoPath, codec, targetBytes, encoding }, { signal, onProgress } = {}) {
  const info = await probe(videoPath, signal);
  if (!info.success) return info;
  const sound = await encoding.audioBytes(info, targetBytes, signal);
  if (!sound.success) return sound;
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'kathsub_plan_'));
  try {
    const parts = passages(info.duration);
    const all = [];
    for (const [i, part] of parts.entries()) {
      onProgress?.(Math.round((i / parts.length) * 100));
      const res = await measure({ info, dir, codec, ...part, video: () => encoding.video(codec), filter: encoding.filter }, signal);
      if (!res.success) return res;
      all.push(res.points);
    }
    const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
    const points = GRID[codec].map((crf, i) => {
      const scores = all.map((p) => p[i].score);
      return { crf, bytes: mean(all.map((p) => p[i].rate)) * info.duration, score: Math.min(mean(scores), Math.min(...scores) + WORST_LAG) };
    });
    onProgress?.(100);
    return { success: true, ...decide({ points, codec, duration: info.duration, audioBytes: sound.bytes, sourceBytes: info.size, targetBytes }) };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

module.exports = { planCompression, decide, passages, rateOf, pixelFormat, isTenBit, MIN_KBPS };
