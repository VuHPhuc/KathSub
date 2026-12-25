// What a media file contains, and still pictures of it, read with the bundled ffmpeg (there is no ffprobe in
// ffmpeg-static). Results are remembered per file version, since lists ask for the same videos again and again.

const fs = require('fs');
const path = require('path');
const { runFfmpeg } = require('./ffmpeg');
const { CANCELLED_RESULT } = require('./jobs');

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.avi', '.mov', '.webm', '.flv', '.m4v', '.wmv', '.ts', '.mts', '.mpg', '.mpeg']);
const isVideoPath = (p) => VIDEO_EXT.has(path.extname(String(p || '')).toLowerCase());

const infoCache = new Map();

// The text `ffmpeg -i file` prints about its input
function parseProbe(text) {
  const dur = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const video = text.match(/Stream #0:\d+.*?: Video: (.+)/);
  // By stream number: a track shared by several programs of a .ts is listed once for each
  const audios = [...new Map([...text.matchAll(/Stream #0:(\d+).*?: Audio: (.+)/g)].map((m) => [Number(m[1]), m[2]]))];
  const audio = audios[0]?.[1];
  const out = {
    format: (text.match(/Input #0, (.+?), from /) || [])[1] || '',
    duration: dur ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : 0,
    start: Number((text.match(/Duration: .*?, start: (-?[\d.]+)/) || [])[1]) || 0, // timestamp the file begins with
    hasVideo: Boolean(video), hasAudio: Boolean(audio),
    // The tracks ffmpeg can decode: iPhones add a spatial one it cannot, and it would refuse the whole file.
    // index: number of the stream in the file ; codec: '' while ffmpeg has met no sound in it (see probe)
    audioTracks: audios.filter(([, a]) => !/^(none|ac4|mpegh_3d_audio)\b/.test(a))
      .map(([index, a]) => ({ index, codec: /\b0 channels\b/.test(a) ? '' : a.match(/^\w*/)[0] })),
    // Subtitles stored as a track of the file. codec: 'subrip', 'ass', 'hdmv_pgs_subtitle'…
    subtitleTracks: [...new Map([...text.matchAll(/Stream #0:(\d+).*?: Subtitle: (\w+)/g)].map((m) => [Number(m[1]), m[2]]))]
      .map(([index, codec]) => ({ index, codec })),
    compressed: /Kath(?:Sub|Trimmer)Compressed/.test(text), // written by services/cutter.js and by KathTrimmer
    // As players show it: upright and with square pixels. stretched: the stored pixels are not square (DVD, HDV)
    width: 0, height: 0, stretched: false, fps: 0, vcodec: '', pixFmt: '', acodec: '', sampleRate: 0, channels: '',
  };
  if (video) {
    const v = video[1];
    out.vcodec = (v.match(/^(\w+)/) || [])[1] || '';
    out.pixFmt = (v.match(/\b(yuv\w+|nv12|p010\w*|rgb\w*|gbrp\w*)\b/) || [])[1] || '';
    const size = v.match(/\b(\d{2,5})x(\d{2,5})\b/);
    if (size) [out.width, out.height] = [Number(size[1]), Number(size[2])];
    // Shape of a pixel, the container's word after the codec's. Under 1 % off square is an encoder's rounding.
    const sar = [...v.matchAll(/\bSAR (\d+):(\d+)/g)].map((m) => m[1] / m[2]).pop();
    if (sar > 0.2 && sar < 5 && Math.abs(sar - 1) > 0.01) {
      out.width = Math.round((out.width * sar) / 2) * 2;
      out.stretched = true;
    }
    out.fps = Number((v.match(/([\d.]+) fps/) || v.match(/([\d.]+) tbr/) || [])[1]) || 0;
    // Phone videos: stored sideways with a rotation; players and ffmpeg's decoder turn them upright
    const rot = text.match(/rotation of (-?[\d.]+) degrees/);
    if (rot && Math.abs(Math.round(Number(rot[1]))) % 180 === 90) [out.width, out.height] = [out.height, out.width];
  }
  if (audio) {
    out.acodec = (audio.match(/^(\w+)/) || [])[1] || '';
    out.sampleRate = Number((audio.match(/(\d+) Hz/) || [])[1]) || 0;
    out.channels = (audio.match(/\d+ Hz, ([^,]+)/) || [])[1]?.trim() || '';
  }
  return out;
}

// ffmpeg -i only looks at the first seconds. A track it met no sound in can begin later, or be empty (a clip cut from
// after its end), and an empty one stops an export.
async function hasSound(file, track, signal) {
  return Boolean(track.codec) || (await runFfmpeg(['-i', file, '-map', `0:${track.index}`, '-frames:a', '1', '-f', 'null', '-'], { signal })).success;
}

// For the result of a job that encodes: the file has sound, but none that could be kept
const audioWarning = (info) => (info.hasAudio && !info.audioTracks.length ? { warning: 'audioUnreadable' } : {});

// MPEG transport / program streams (.ts .mts .mpg) have no index, and their clock can jump
const hasIndex = (info) => !/^(mpegts|mpeg)$/.test(info.format);

// How a job that encodes opens its video. before: arguments for `-i`; tracks: the sounds it wants
// → { input: arguments, sounds: what to map for each track }
// ffmpeg writes nothing until every sound has begun. The pictures made until then wait in memory, all of them for a
// track that begins late or ended before the passage. So the sounds are read through an input of their own, which gets
// to the first one at once. Not for files without an index: ffmpeg sets the clock of each input by the tracks in use,
// and sound and picture would drift apart. There the pictures do wait (see PATIENT).
function openSource(info, { before = [], tracks = info.audioTracks } = {}) {
  const file = [...before, '-i', info.path];
  const apart = tracks.length > 0 && hasIndex(info);
  return { input: apart ? [...file, ...file] : file, sounds: tracks.map((t) => `${apart ? 1 : 0}:${t.index}`) };
}

// Output option: as many pictures may wait as need be. By default ffmpeg drops them once 50 MB are waiting.
const PATIENT = ['-max_muxing_queue_size', '100000000'];

// → { success, path, name, size, duration, width, height, fps, hasAudio, ... } | cancelled | { success: false, error }
async function probe(filePath, signal) {
  try {
    const file = path.resolve(filePath);
    const stat = await fs.promises.stat(file);
    if (!stat.isFile()) return { success: false, code: 'notFile', error: 'Not a file' };
    const key = `${file}|${stat.size}|${Math.round(stat.mtimeMs)}`;
    if (infoCache.has(key)) return infoCache.get(key);
    // No output file: ffmpeg prints the streams and exits with code 1
    const res = await runFfmpeg(['-i', file], { signal, ok: (code, err) => /Input #0/.test(err), fullLog: true });
    if (!res.success) return res;
    const info = { success: true, path: file, name: path.basename(file), size: stat.size, modified: stat.mtimeMs, ...parseProbe(res.stderr) };
    const sound = await Promise.all(info.audioTracks.map((track) => hasSound(file, track, signal)));
    if (signal?.aborted) return { ...CANCELLED_RESULT }; // and nothing remembered: the tracks were not looked through
    info.audioTracks = info.audioTracks.filter((_, i) => sound[i]);
    infoCache.set(key, info);
    return info;
  } catch (err) {
    return { success: false, code: 'read', detail: err.code || err.message, error: err.message };
  }
}

// One small JPEG at `time`, as a data URL, or null when the frame cannot be read
// fast: the key frame before `time` instead of the exact frame, which saves decoding up to it
async function thumbnail(filePath, time = 0, width = 160, fast = false) {
  const res = await runFfmpeg([
    '-loglevel', 'error', ...(fast ? ['-skip_frame', 'nokey', '-noaccurate_seek'] : []), '-ss', String(Math.max(0, time)), '-i', path.resolve(filePath),
    '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${Math.round(width)}:round(ow/dar/2)*2`, '-q:v', '5', '-f', 'mjpeg', 'pipe:1',
  ], { capture: true });
  if (res.success && res.stdout?.length) return `data:image/jpeg;base64,${res.stdout.toString('base64')}`;
  return fast ? thumbnail(filePath, time, width) : null; // e.g. no key frame left before the end of the file
}

async function thumbnails(filePath, times, width, fast) {
  const out = new Array(times.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < times.length) {
      const i = next++;
      out[i] = await thumbnail(filePath, times[i], width, fast);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return out;
}

// "movie.srt" next to "movie.mp4", or null
function sidecarPath(videoPath) {
  const srt = videoPath.replace(/\.[^.\\/]+$/, '.srt');
  return srt !== videoPath && fs.existsSync(srt) ? srt : null;
}

module.exports = { probe, parseProbe, audioWarning, hasIndex, openSource, PATIENT, thumbnail, thumbnails, sidecarPath, isVideoPath };
