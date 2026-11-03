// Audio peaks for the timeline waveform: decoded once per video with the bundled ffmpeg, then cached on disk in
// ~/.kathsub/waveforms so opening the same file again is instant. The cache is small and prunes itself (oldest
// files go first once it passes MAX_CACHE_BYTES / MAX_CACHE_FILES), so the model cache manager does not list it.
//
// Peaks: one Uint16 (largest |sample|, 0..32767) per 10 ms of audio. 100 per second is 4 px per peak at the
// timeline's widest zoom (400 px/s) and matches the 0.01 s grid clips snap to; a 2-hour video is 720 000 peaks
// = 1.4 MB, small enough to send over IPC in one go and to scan only the visible part on every redraw.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { decodePeaks } = require('./ffmpeg');

const PEAKS_PER_SECOND = 100;
// 2: peaks start at t = 0 of the file (leading audio delay / gaps filled); version-1 files are recomputed
const FORMAT_VERSION = 2;
const MAGIC = 'KSWF';
const HEADER_BYTES = 16; // MAGIC · u16 version · u16 flags · u32 peaksPerSecond · u32 count
const FLAG_NO_AUDIO = 1;
const MAX_CACHE_BYTES = 64 * 1024 * 1024; // ≈ 45 hours of video
const MAX_CACHE_FILES = 300;

let cacheDir = path.join(os.homedir(), '.kathsub', 'waveforms');

// The key changes when the file is replaced or edited (size / mtime), so a stale waveform is never shown
function cacheKey(videoPath, stat) {
  let p = path.resolve(videoPath);
  if (process.platform === 'win32') p = p.toLowerCase();
  const raw = JSON.stringify([FORMAT_VERSION, PEAKS_PER_SECOND, p, stat.size, Math.round(stat.mtimeMs)]);
  return crypto.createHash('sha1').update(raw).digest('hex');
}

function encode({ peaks, noAudio }) {
  const count = noAudio ? 0 : peaks.length;
  const buf = Buffer.alloc(HEADER_BYTES + count * 2);
  buf.write(MAGIC, 0, 'latin1');
  buf.writeUInt16LE(FORMAT_VERSION, 4);
  buf.writeUInt16LE(noAudio ? FLAG_NO_AUDIO : 0, 6);
  buf.writeUInt32LE(PEAKS_PER_SECOND, 8);
  buf.writeUInt32LE(count, 12);
  for (let i = 0; i < count; i++) buf.writeUInt16LE(peaks[i], HEADER_BYTES + i * 2);
  return buf;
}

// → { noAudio, data: Buffer (little-endian Uint16 peaks) } or null when the file is not a valid cache entry
function decode(buf) {
  if (buf.length < HEADER_BYTES || buf.toString('latin1', 0, 4) !== MAGIC) return null;
  if (buf.readUInt16LE(4) !== FORMAT_VERSION || buf.readUInt32LE(8) !== PEAKS_PER_SECOND) return null;
  const count = buf.readUInt32LE(12);
  if (buf.length !== HEADER_BYTES + count * 2) return null;
  return { noAudio: (buf.readUInt16LE(6) & FLAG_NO_AUDIO) !== 0, data: buf.subarray(HEADER_BYTES) };
}

async function readCache(file) {
  let buf;
  try {
    buf = await fs.promises.readFile(file);
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[Waveform] Cannot read cache:', err.message);
    return null;
  }
  const entry = decode(buf);
  if (!entry) {
    await fs.promises.rm(file, { force: true }).catch(() => {});
    return null;
  }
  const now = new Date();
  fs.promises.utimes(file, now, now).catch(() => {}); // most recently used: pruned last
  return entry;
}

// Written to a temp name and renamed, so a crash mid-write never leaves a half file under the real name
async function writeCache(file, result) {
  await fs.promises.mkdir(cacheDir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.promises.writeFile(tmp, encode(result));
    await fs.promises.rename(tmp, file);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

// Keeps the newest entries within MAX_CACHE_BYTES / MAX_CACHE_FILES; leftovers of crashed writes go too
async function prune() {
  let names;
  try {
    names = await fs.promises.readdir(cacheDir);
  } catch (_) {
    return;
  }
  const entries = [];
  for (const name of names) {
    const full = path.join(cacheDir, name);
    try {
      const st = await fs.promises.stat(full);
      if (!st.isFile()) continue;
      if (name.endsWith('.tmp')) {
        if (Date.now() - st.mtimeMs > 3600e3) await fs.promises.rm(full, { force: true });
        continue;
      }
      if (name.endsWith('.peaks')) entries.push({ full, size: st.size, mtime: st.mtimeMs });
    } catch (_) { /* gone meanwhile */ }
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  let total = 0;
  for (let i = 0; i < entries.length; i++) {
    total += entries[i].size;
    if (i >= MAX_CACHE_FILES || total > MAX_CACHE_BYTES) {
      await fs.promises.rm(entries[i].full, { force: true }).catch(() => {});
    }
  }
}

const toResult = (entry, cached, ms) => (entry.noAudio
  ? { success: true, noAudio: true, peaksPerSecond: PEAKS_PER_SECOND, cached, ms }
  : { success: true, peaksPerSecond: PEAKS_PER_SECOND, data: entry.data, cached, ms });

async function compute(videoPath, signal) {
  const t0 = Date.now();
  let stat;
  try {
    stat = await fs.promises.stat(videoPath);
  } catch (err) {
    return { success: false, code: 'notFound', error: err.message };
  }
  const file = path.join(cacheDir, `${cacheKey(videoPath, stat)}.peaks`);
  const hit = await readCache(file);
  if (hit) return toResult(hit, true, Date.now() - t0);

  const res = await decodePeaks(videoPath, { peaksPerSecond: PEAKS_PER_SECOND, signal });
  if (!res.success) return res;
  try {
    await writeCache(file, res);
    await prune();
  } catch (err) {
    console.warn('[Waveform] Cannot write cache:', err.message); // still show the waveform this time
  }
  const data = res.noAudio ? null : Buffer.from(res.peaks.buffer, res.peaks.byteOffset, res.peaks.byteLength);
  return toResult({ noAudio: !!res.noAudio, data }, false, Date.now() - t0);
}

// One waveform job at a time: asking for another video stops the one in progress (it resolves cancelled);
// asking again for the same video joins the running job.
let active = null;

function getPeaks(videoPath) {
  if (typeof videoPath !== 'string' || !videoPath) {
    return Promise.resolve({ success: false, code: 'invalidPath', error: 'Invalid video path' });
  }
  if (active && active.videoPath === videoPath) return active.promise;
  active?.ac.abort();
  const job = { videoPath, ac: new AbortController() };
  job.promise = compute(videoPath, job.ac.signal)
    .catch((err) => ({ success: false, error: err.message }))
    .finally(() => { if (active === job) active = null; });
  active = job;
  return job.promise;
}

function cancel() {
  active?.ac.abort();
}

// Tests point the cache at a scratch folder
function setCacheDir(dir) {
  cacheDir = dir;
}

module.exports = { getPeaks, cancel, PEAKS_PER_SECOND, MAX_CACHE_BYTES, MAX_CACHE_FILES, setCacheDir, cacheKey, prune };
