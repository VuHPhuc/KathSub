// Quick work on one video file (KathTrimmer's three functions): cut out a passage, cut in two, make it smaller.
// Cutting copies the streams, so it is fast and lossless. A copied clip has to begin on a key frame; MP4 / MOV can
// tell the player to skip to the chosen moment, other formats start up to a few seconds early. `precise` re-encodes
// and is exact everywhere.

const fs = require('fs');
const { runFfmpeg } = require('./ffmpeg');
const { probe, audioWarning, hasIndex, openSource, PATIENT } = require('./media');
const { writeOutput } = require('./output');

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

// codec: 'h264' | 'h265' ; quality: 'light' | 'balanced' | 'strong' → { success, outputPath, before, after, warning? }, sizes in bytes
async function compressVideo({ videoPath, outputPath, codec = 'h264', quality = 'balanced' }, { signal, onProgress } = {}) {
  const info = await probe(videoPath, signal);
  if (!info.success) return info;
  const video = codec === 'h265' ? ['-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error'] : ['-c:v', 'libx264'];
  // Each sound stays as it is where MP4 can hold it
  const audio = info.audioTracks.flatMap((t, i) => (['aac', 'mp3', 'ac3', 'eac3'].includes(t.codec) ? [`-c:a:${i}`, 'copy'] : [`-c:a:${i}`, 'aac', `-b:a:${i}`, '192k']));
  const { input, sounds } = openSource(info);
  const res = await writeOutput(outputPath, info.path, (partial) => runFfmpeg([
    '-y', ...input, ...decodable(sounds), ...PATIENT, ...EVEN_SIZE,
    ...video, '-crf', String(CRF[quality] ?? CRF.balanced), '-preset', 'medium', '-pix_fmt', 'yuv420p', ...audio,
    '-metadata', `comment=${COMPRESSED_MARK}`, ...FAST_START(outputPath), partial,
  ], { signal, onProgress, duration: info.duration, allPictures: true }));
  if (!res.success) return res;
  onProgress?.(100);
  return { ...res, before: info.size, after: (await fs.promises.stat(res.outputPath)).size, ...audioWarning(info) };
}

module.exports = { cutParts, compressVideo, range, COMPRESSED_MARK };
