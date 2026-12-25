const ffmpeg = require('fluent-ffmpeg');
const ffmpegStatic = require('ffmpeg-static');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { CANCELLED_RESULT } = require('./jobs');

// ─── FFmpeg Binary Resolver (Packaged vs Dev) ────────────────────────────────
function getFfmpegPath() {
  let p = ffmpegStatic;
  if (!p) {
    p = 'ffmpeg';
  }
  // When running inside packaged Electron app (.asar), binaries are in app.asar.unpacked
  if (typeof p === 'string' && p.includes('app.asar')) {
    const unpacked = p.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) {
      p = unpacked;
    }
  }
  // Extra fallback: check resourcesPath
  if (process.resourcesPath) {
    const isWin = process.platform === 'win32';
    const exeName = isWin ? 'ffmpeg.exe' : 'ffmpeg';
    const directUnpacked = path.join(
      process.resourcesPath,
      'app.asar.unpacked',
      'node_modules',
      'ffmpeg-static',
      exeName
    );
    if (fs.existsSync(directUnpacked)) {
      p = directUnpacked;
    }
  }
  return p;
}

ffmpeg.setFfmpegPath(getFfmpegPath());

// ─── Bundled fonts ───────────────────────────────────────────────────────────

// Folder with the fonts of the preview (src/index.css), for libass; null when there is none. ffmpeg is another process
// and cannot read inside app.asar: the packaged app unpacks dist/fonts (package.json asarUnpack).
function getFontsDir() {
  const root = path.join(__dirname, '..', '..');
  const unpacked = root.replace(/app\.asar$/, 'app.asar.unpacked');
  const candidates = unpacked !== root ? [path.join(unpacked, 'dist', 'fonts')] : [path.join(root, 'public', 'fonts'), path.join(root, 'dist', 'fonts')];
  return candidates.find((dir) => {
    try {
      return fs.readdirSync(dir).some((f) => /\.ttf$/i.test(f));
    } catch (_) {
      return false;
    }
  }) || null;
}

// A path as the value of a filter option inside -filter_complex. ffmpeg unescapes it twice: the graph, then the option.
const escapeFilterPath = (p) => p.replace(/\\/g, '/').replace(/([\\:'])/g, '\\$1').replace(/([\\'[\],;])/g, '\\$1');

// ─── Helpers ─────────────────────────────────────────────────────────────────

function pad2(n) { return String(n).padStart(2, '0'); }
function pad3(n) { return String(n).padStart(3, '0'); }

function toSRTTime(seconds) {
  // Round once, on the whole value: rounding only the fraction turned 1.9996 into "00:00:01,1000"
  const total = Math.max(0, Math.round((Number(seconds) || 0) * 1000));
  const ms = total % 1000;
  const sec = Math.floor(total / 1000);
  return `${pad2(Math.floor(sec / 3600))}:${pad2(Math.floor((sec % 3600) / 60))}:${pad2(sec % 60)},${pad3(ms)}`;
}

function toVTTTime(seconds) {
  return toSRTTime(seconds).replace(',', '.');
}

function toASSTime(seconds) {
  if (isNaN(seconds) || seconds < 0) seconds = 0;
  const h  = Math.floor(seconds / 3600);
  const m  = Math.floor((seconds % 3600) / 60);
  const s  = Math.floor(seconds % 60);
  const cs = Math.floor((seconds % 1) * 100);
  return `${h}:${pad2(m)}:${pad2(s)}.${pad2(cs)}`;
}

function colorToAss(colorStr) {
  if (!colorStr) return '&H00FFFFFF';
  colorStr = colorStr.trim();

  let r = 255, g = 255, b = 255, a = 1;

  if (colorStr.startsWith('#')) {
    let hex = colorStr.slice(1);
    if (hex.length === 3) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
    } else if (hex.length === 6) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    } else if (hex.length === 8) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
      a = parseInt(hex.slice(6, 8), 16) / 255;
    }
  } else if (colorStr.startsWith('rgb')) {
    const match = colorStr.match(/rgba?\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/);
    if (match) {
      r = parseInt(match[1], 10);
      g = parseInt(match[2], 10);
      b = parseInt(match[3], 10);
      if (match[4] !== undefined) {
        a = parseFloat(match[4]);
      }
    }
  }

  // In ASS, Alpha is 00 (opaque) to FF (fully transparent)
  const assA = Math.max(0, Math.min(255, Math.round((1 - a) * 255))).toString(16).padStart(2, '0').toUpperCase();
  const assB = Math.max(0, Math.min(255, b)).toString(16).padStart(2, '0').toUpperCase();
  const assG = Math.max(0, Math.min(255, g)).toString(16).padStart(2, '0').toUpperCase();
  const assR = Math.max(0, Math.min(255, r)).toString(16).padStart(2, '0').toUpperCase();

  return `&H${assA}${assB}${assG}${assR}`;
}

// Tag for colour n (1 text, 3 outline, 4 background). The alpha needs a tag of its own: with it in the colour tag, half
// transparent black came out as white.
function colorTag(n, colorStr) {
  const ass = colorToAss(colorStr);
  const alpha = ass.slice(2, 4);
  return `\\${n}c&H00${ass.slice(4)}${alpha === '00' ? '' : `\\${n}a&H${alpha}&`}`;
}

function buildSRT(subtitles) {
  const sorted = [...subtitles].sort((a, b) => a.startTime - b.startTime);
  return sorted.map((sub, i) =>
    `${i + 1}\n${toSRTTime(sub.startTime)} --> ${toSRTTime(sub.endTime)}\n${sub.text}\n`
  ).join('\n') + '\n';
}

function buildVTT(subtitles) {
  const sorted = [...subtitles].sort((a, b) => a.startTime - b.startTime);
  const body = sorted.map((sub, i) =>
    `${i + 1}\n${toVTTTime(sub.startTime)} --> ${toVTTTime(sub.endTime)}\n${sub.text}`
  ).join('\n\n');
  return `WEBVTT\n\n${body}\n`;
}

// PlayRes must have the aspect of the picture it is burned into, or libass stretches the letters. The short
// side is always 1080, so one font size looks the same on a 16:9 and a 9:16 picture.
function assResolution(width, height) {
  if (!(width > 0) || !(height > 0)) return { resX: 1920, resY: 1080 };
  return width >= height
    ? { resX: Math.round((1080 * width) / height), resY: 1080 }
    : { resX: 1080, resY: Math.round((1080 * height) / width) };
}

// Text libass draws letter by letter, as the preview shows it: `{` would open a tag and hide what follows, `\n` typed as
// two characters would break the line (a word joiner after the backslash prevents it), blanks at the ends of a line would
// be dropped and an empty line made half as high (\h is a blank that stays). A line break at the very end shows nothing.
const literalText = (text) => text.replace(/\r?\n$/, '').split(/\r?\n/).map((line) => line
  .replace(/\\/g, '\\\u2060').replace(/\{/g, '\\{')
  .replace(/^ +| +$/g, (blanks) => '\\h'.repeat(blanks.length)) || '\\h').join('\\N');

// WrapStyle 1 fills each line before starting the next, like the browser does in the preview; 0 would even the lines out.
// burn: for the video itself, not for a file the user keeps. Subtitles marked `wrapped` come with the lines of the
// preview (src/utils/subtitleLayout.js) and are not wrapped again (\q2). Their background is one box around all lines, as
// in the preview: BorderStyle 4, which only libass knows. Other players get 3, a box around each line.
// Subtitles with a `cover` (% of the picture, set by burnSubtitles) also get a plain box over the original text there,
// below every text. A file the user keeps has none.
function buildASS(subtitles, resX = 1920, resY = 1080, { burn = false } = {}) {
  const sorted = [...subtitles].sort((a, b) => a.startTime - b.startTime);

  const header = `[Script Info]
Title: KathSub Generated Subtitles
ScriptType: v4.00+
WrapStyle: 1
ScaledBorderAndShadow: yes
Kerning: yes
PlayResX: ${resX}
PlayResY: ${resY}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Montserrat,54,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,5,20,20,20,1
Style: Boxed,Montserrat,54,&H00FFFFFF,&H000000FF,&H00000000,${burn ? '&H00000000,-1,0,0,0,100,100,0,0,4,0,10' : '&H80000000,-1,0,0,0,100,100,0,0,3,10,0'},5,20,20,20,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const covered = burn ? sorted.filter((sub) => sub.hasBox && sub.cover) : [];
  const covers = covered.map(({ startTime, endTime, backgroundColor, cover }) => {
    const x0 = Math.floor((cover.x0 / 100) * resX), y0 = Math.floor((cover.y0 / 100) * resY);
    const w = Math.ceil((cover.x1 / 100) * resX) - x0, h = Math.ceil((cover.y1 / 100) * resY) - y0;
    const tags = `{\\an7\\pos(${x0},${y0})\\bord0\\shad0${colorTag(1, backgroundColor || '#000000')}\\p1}`;
    return `Dialogue: 0,${toASSTime(startTime)},${toASSTime(endTime)},Default,,0,0,0,,${tags}m 0 0 l ${w} 0 ${w} ${h} 0 ${h}`;
  });
  const layer = covers.length ? 1 : 0;

  const events = sorted.map((sub) => {
    const start = toASSTime(sub.startTime);
    const end = toASSTime(sub.endTime);

    const rawFont = sub.fontFamily || 'Montserrat';
    const fontName = rawFont.split(',')[0].trim().replace(/['"]/g, '');
    const fontSize = Number(((sub.fontSize || 24) * 2.2).toFixed(2)); // a whole number could break a line elsewhere than the preview

    const primaryColor = colorTag(1, sub.color || '#ffffff');
    const posX = Math.round(((sub.x ?? 50) / 100) * resX);
    const posY = Math.round(((sub.y ?? 84) / 100) * resY);

    const bold = sub.bold ? '\\b1' : '\\b0';
    const italic = sub.italic ? '\\i1' : '\\i0';

    let styleName = 'Default';
    let tags = '';

    if (sub.hasBox) {
      styleName = 'Boxed';
      // The box takes the outline's colour and width as its own colour and padding in BorderStyle 3, the shadow's in 4.
      // boxPad: measured in the preview where its box is wider than the text
      const box = sub.backgroundColor || '#000000';
      const boxTags = burn ? `${colorTag(4, box)}\\bord0\\xshad${sub.boxPad ?? 10}\\yshad10` : `${colorTag(3, box)}\\bord10`;
      tags = `{\\an5\\pos(${posX},${posY})\\fn${fontName}\\fs${fontSize}${bold}${italic}${primaryColor}${boxTags}}`;
    } else {
      styleName = 'Default';
      // In ASS BorderStyle=1, \3c is outline color, \bord is text outline width
      const outlineColor = colorTag(3, sub.outlineColor || '#000000');
      const outlineW = sub.outlineWidth ? `\\bord${Math.round(sub.outlineWidth * 1.5)}` : '\\bord3';
      tags = `{\\an5\\pos(${posX},${posY})\\fn${fontName}\\fs${fontSize}${bold}${italic}${primaryColor}${outlineColor}${outlineW}}`;
    }

    const text = burn ? (sub.wrapped ? '{\\q2}' : '') + literalText(sub.text || '') : (sub.text || '').replace(/\r?\n/g, '\\N');

    // libass wraps at PlayResX minus the side margins, even with \pos: the editor's box width becomes the margins.
    // In the preview the padding of a background box (10) is part of that width. libass measures a line by its ink,
    // the browser by its advance, which is wider by the blank beside the outer letters: 0.075 of the font size on average.
    // Only an exported .ass and lines that could not be measured (not `wrapped`) still depend on this.
    const boxWidth = Math.max(30, Math.min(100, sub.boxWidth ?? 80));
    const marginLR = Math.round((resX * (100 - boxWidth)) / 200 + (sub.hasBox ? 10 : 0) + (0.075 * fontSize) / 2);

    return `Dialogue: ${layer},${start},${end},${styleName},,${marginLR},${marginLR},0,,${tags}${text}`;
  });

  return header + [...covers, ...events].join('\n') + '\n';
}

// ─── Extract audio for Whisper ───────────────────────────────────────────────

// `signal` (optional): aborting it kills ffmpeg and resolves { cancelled: true } (the user pressed Cancel)
async function extractAudio(videoPath, { signal } = {}) {
  const outputPath = path.join(os.tmpdir(), `kathsub_audio_${Date.now()}.wav`);

  // Always resolve: a rejected IPC promise left the transcribe dialog stuck in "processing"
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ ...CANCELLED_RESULT });

    const cmd = ffmpeg(videoPath)
      .noVideo()
      .audioFrequency(16000)
      .audioChannels(1)
      .audioCodec('pcm_s16le')
      .output(outputPath);
    const onAbort = () => {
      try {
        cmd.kill('SIGKILL');
      } catch (_) {}
    };
    const finish = (result) => {
      signal?.removeEventListener('abort', onAbort);
      activeCommands.delete(cmd);
      resolve(result);
    };

    cmd
      .on('end', () => {
        // Finished in the same moment the user cancelled: nobody will use the WAV
        if (signal?.aborted) {
          tryUnlink(outputPath);
          return finish({ ...CANCELLED_RESULT });
        }
        finish({ success: true, audioPath: outputPath });
      })
      .on('error', (err) => {
        tryUnlink(outputPath);
        finish(signal?.aborted ? { ...CANCELLED_RESULT } : { success: false, error: err.message });
      });
    signal?.addEventListener('abort', onAbort, { once: true });
    activeCommands.add(cmd); // also killed by cancelAll() when the app quits
    cmd.run();
  });
}

// ─── Export subtitle file ────────────────────────────────────────────────────

async function exportSubtitle(subtitles, outputPath, format) {
  try {
    let content = '';
    if (format === 'vtt') {
      content = buildVTT(subtitles);
    } else if (format === 'ass') {
      content = buildASS(subtitles);
    } else {
      content = buildSRT(subtitles);
    }
    fs.writeFileSync(outputPath, content, 'utf8');
    return { success: true, outputPath };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// ─── Run ffmpeg ──────────────────────────────────────────────────────────────

const activeCommands = new Set();

function cancelAll() {
  for (const cmd of activeCommands) {
    try {
      cmd.kill('SIGKILL');
    } catch (_) {}
  }
  activeCommands.clear();
}

// Runs ffmpeg with `args` and never rejects: { success, stdout?, stderr } · CANCELLED_RESULT when `signal` aborted
// · { success: false, error }. duration (s) turns -progress lines into onProgress(0..99); capture returns stdout;
// input is written to stdin; ok(code, stderr) can accept an exit code other than 0 (probing exits with 1).
// stderr: the end of the log, enough for error messages; with fullLog all of it (up to LOG_MAX), for what ffmpeg says
// about the input, which a file with many chapters or subtitle tracks pushes far up.
// allPictures: for a job that encodes a video. ffmpeg can drop pictures on the way to the file and still exit with 0;
// that becomes a failure.
const LOG_TAIL = 16000;
const LOG_MAX = 16e6;

// ffmpeg's statistics (-loglevel verbose, at the very end of the log) count what the encoder made and what reached the
// file. Unlike a comparison with the length of the source, they do not blame the job for a damaged source.
function lostPictures(log) {
  const [, made, written] = log.match(/Output stream #\d+:\d+ \(video\): (\d+) frames encoded; (\d+) packets muxed/) || [];
  return Number(written) < Number(made);
}

// Lines of successful jobs that only sound like an error: libass trying the licence texts beside the bundled fonts as
// fonts and looking for a letter in the next font, sound formats without a parser, the statistics' "0 decode errors"
const HARMLESS = /Error opening memory font '.*\.txt'\s*$|Glyph 0x[\da-f]+ not found|parser not found for codec|\d decode errors/i;

function runFfmpeg(args, { signal, duration = 0, onProgress, capture = false, input = null, cwd, ok, fullLog = false, allPictures = false } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ ...CANCELLED_RESULT });
    const { spawn } = require('child_process');
    const full = ['-hide_banner', ...(input ? [] : ['-nostdin']), ...(onProgress ? ['-progress', 'pipe:1', '-nostats'] : []), ...(allPictures ? ['-loglevel', 'verbose'] : []), ...args];
    let child;
    try {
      child = spawn(getFfmpegPath(), full, { windowsHide: true, cwd, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return resolve({ success: false, error: err.message });
    }
    const chunks = [];
    let stderr = '';
    let settled = false;
    const onAbort = () => { try { child.kill('SIGKILL'); } catch (_) {} };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      activeCommands.delete(child);
      resolve(signal?.aborted ? { ...CANCELLED_RESULT } : result);
    };
    child.stdout.on('data', (d) => {
      if (capture) chunks.push(d);
      if (!onProgress || !(duration > 0)) return;
      const times = [...d.toString().matchAll(/out_time_(?:us|ms)=(\d+)/g)];
      if (times.length) onProgress(Math.min(99, Math.round((Number(times[times.length - 1][1]) / 1e6 / duration) * 100)));
    });
    child.stderr.on('data', (d) => {
      if (!fullLog) stderr = (stderr + d.toString()).slice(-LOG_TAIL);
      else if (stderr.length < LOG_MAX) stderr += d.toString();
    });
    child.on('error', (err) => finish({ success: false, error: err.message }));
    child.on('close', (code, killedBy) => {
      if (code === 0 && allPictures && lostPictures(stderr)) {
        return finish({ success: false, code: 'picturesLost', error: 'Video ghi ra bị thiếu hình nên không được giữ lại. Hãy thử lại.' });
      }
      if (code === 0 || ok?.(code, stderr)) return finish({ success: true, stdout: capture ? Buffer.concat(chunks) : undefined, stderr });
      // The last lines are ffmpeg's own summary; the reason is usually the last line naming an error. There is none
      // when ffmpeg was ended from outside or crashed.
      const why = stderr.trim().split(/\r?\n/).reverse().find((l) => /error|invalid|no such|not found|denied|unable|failed/i.test(l) && !HARMLESS.test(l));
      finish({ success: false, error: (why || `FFmpeg dừng giữa chừng (mã thoát ${code ?? killedBy})`).slice(0, 300) });
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    activeCommands.add(child);
    if (input) {
      child.stdin.on('error', () => {}); // ffmpeg closed early: its exit code tells
      child.stdin.end(input);
    }
  });
}

function tryUnlink(p) {
  try { fs.unlinkSync(p); } catch (_) { /* ignore */ }
}

// ─── Audio peaks for the timeline waveform ──────────────────────────────────

// Mono 16 kHz is plenty for an amplitude envelope and keeps the pipe at 32 kB per second of video
const PEAK_SAMPLE_RATE = 16000;

// Folds a stream of s16le chunks into one peak (largest |sample|, 0..32767) per `samplesPerPeak` samples.
// Chunks may split a sample in two; the odd byte is carried over to the next chunk.
function createPeakAccumulator(samplesPerPeak) {
  let out = new Uint16Array(4096);
  let count = 0;
  let cur = 0;    // peak of the bucket being filled
  let inBucket = 0;
  let carry = null; // one byte left from the previous chunk

  const push = (v) => {
    if (count === out.length) {
      const bigger = new Uint16Array(out.length * 2);
      bigger.set(out);
      out = bigger;
    }
    out[count++] = v;
  };

  return {
    write(chunk) {
      let buf = chunk;
      if (carry) {
        buf = Buffer.concat([carry, chunk]);
        carry = null;
      }
      const n = buf.length >> 1;
      if (buf.length & 1) carry = Buffer.from(buf.subarray(buf.length - 1));
      if (!n) return;
      // Int16Array needs an even byte offset; pooled Buffers do not always have one
      const samples = buf.byteOffset & 1
        ? new Int16Array(new Uint8Array(buf.subarray(0, n * 2)).buffer)
        : new Int16Array(buf.buffer, buf.byteOffset, n);
      for (let i = 0; i < n; i++) {
        let v = samples[i];
        if (v < 0) v = v === -32768 ? 32767 : -v;
        if (v > cur) cur = v;
        if (++inBucket === samplesPerPeak) {
          push(cur);
          cur = 0;
          inBucket = 0;
        }
      }
    },
    // The last, partly filled bucket counts too
    end() {
      if (inBucket > 0) push(cur);
      inBucket = 0;
      cur = 0;
      return out.slice(0, count);
    },
  };
}

// ffmpeg says this when the file has no audio stream (with `-map 0:a:0?` nothing is left to write)
const NO_AUDIO_RE = /does not contain any stream|matches no streams|Output file #0 does not contain/i;

// Decodes the first audio stream to mono PCM on stdout (no temp file) and folds it into peaks.
// → { success: true, peaks: Uint16Array, peaksPerSecond } · { success: true, noAudio: true }
//   · CANCELLED_RESULT when `signal` aborted (another video was opened) · { success: false, error }
function decodePeaks(videoPath, { peaksPerSecond = 100, signal } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ ...CANCELLED_RESULT });
    const { spawn } = require('child_process');
    const acc = createPeakAccumulator(Math.round(PEAK_SAMPLE_RATE / peaksPerSecond));
    let stderrTail = '';
    let settled = false;
    let child;
    try {
      child = spawn(getFfmpegPath(), [
        '-hide_banner', '-nostdin', '-loglevel', 'error',
        '-i', videoPath,
        '-map', '0:a:0?', '-vn', '-sn', '-dn',
        // Raw PCM has no timestamps: fill a late start (audio delay, edit list) and timestamp gaps (TS) with
        // silence from t = 0, so peak i really is at i / peaksPerSecond on the video's clock
        '-af', 'aresample=async=1:first_pts=0',
        '-ac', '1', '-ar', String(PEAK_SAMPLE_RATE),
        '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1',
        // Second, discarded output: the video stream (copied, not decoded). ffmpeg shifts timestamps by the
        // start of the streams it reads; without the video an MPEG-TS whose audio starts after the picture
        // would be shifted to the audio's own start and drawn early. With it, t = 0 is where the player starts.
        '-map', '0:v:0?', '-c', 'copy', '-f', 'null', '-',
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return resolve({ success: false, error: err.message });
    }

    const onAbort = () => {
      try { child.kill('SIGKILL'); } catch (_) {}
    };
    const finish = (result) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      activeCommands.delete(child);
      resolve(result);
    };

    child.stdout.on('data', (chunk) => acc.write(chunk));
    child.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-2000); });
    child.on('error', (err) => finish(signal?.aborted ? { ...CANCELLED_RESULT } : { success: false, error: err.message }));
    child.on('close', (code) => {
      if (signal?.aborted) return finish({ ...CANCELLED_RESULT });
      const peaks = acc.end();
      if (code === 0) {
        // Exit 0 with nothing decoded = no audio stream to write
        return finish(peaks.length ? { success: true, peaks, peaksPerSecond } : { success: true, noAudio: true });
      }
      if (NO_AUDIO_RE.test(stderrTail)) return finish({ success: true, noAudio: true });
      finish({ success: false, error: stderrTail.trim().split(/\r?\n/).pop() || `ffmpeg exited with code ${code}` });
    });
    signal?.addEventListener('abort', onAbort, { once: true });
    activeCommands.add(child); // child.kill('SIGKILL') like a fluent-ffmpeg command: cancelAll() covers it
  });
}

module.exports = {
  extractAudio, exportSubtitle, cancelAll, buildSRT, buildVTT, buildASS, assResolution, getFfmpegPath, getFontsDir, escapeFilterPath, runFfmpeg, tryUnlink, activeCommands,
  decodePeaks, createPeakAccumulator, PEAK_SAMPLE_RATE,
};
