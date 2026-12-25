// Dubbing: subtitle lines → one WAV on the video's clock.
// Voices:
//   mms     — Xenova/mms-tts-* via @huggingface/transformers (offline, ~38 MB per language, downloaded on first use)
//   windows — voices installed in Windows, through WinRT (offline, needs no download; Vietnamese is an optional
//             language pack: Settings → Time & language → Speech → Add voices)
//   openai  — OpenAI speech API with the user's key (never stored)
// Each spoken line is cached in ~/.kathsub/dub/clips, so changing one subtitle only speaks that line again.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { CACHE_DIR, ensureModelFiles, downloadMessage } = require('./models');
const { throwIfCancelled, CANCELLED_RESULT } = require('./jobs');
const { runFfmpeg, tryUnlink, activeCommands } = require('./ffmpeg');
const { speakable, spokenPart, splitScript } = require('./speechText');

const RATE = 24000; // of the finished track; every voice here is 16 or 24 kHz
const DUB_DIR = path.join(os.homedir(), '.kathsub', 'dub');
const CLIP_DIR = path.join(DUB_DIR, 'clips');
const MAX_CLIP_BYTES = 400 * 1024 * 1024;
const MAX_TRACKS = 40;

const MMS_LANGS = { vi: 'vie', en: 'eng', ko: 'kor', es: 'spa', fr: 'fra', de: 'deu', pt: 'por', ru: 'rus' };
const mmsRepo = (lang) => `Xenova/mms-tts-${MMS_LANGS[lang]}`;
const MMS_REPOS = Object.keys(MMS_LANGS).map(mmsRepo);
const MMS_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'];
const OPENAI_VOICES = ['alloy', 'echo', 'fable', 'nova', 'onyx', 'shimmer'];

// ─── WAV ─────────────────────────────────────────────────────────────────────

function wavHeader(samples, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + samples * 2, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(samples * 2, 40);
  return h;
}

// 16-bit PCM WAV → { rate, samples } (first channel). Streamed WAVs carry a bogus data size: read to the end then.
function readWav(buf) {
  if (buf.length < 44 || buf.toString('latin1', 0, 4) !== 'RIFF') throw new Error('Giọng đọc trả về âm thanh không hợp lệ');
  let rate = 0;
  let channels = 1;
  let bits = 16;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('latin1', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      channels = buf.readUInt16LE(at + 10);
      rate = buf.readUInt32LE(at + 12);
      bits = buf.readUInt16LE(at + 22);
    } else if (id === 'data') {
      if (bits !== 16 || !rate) break;
      const end = Math.min(buf.length, at + 8 + size);
      const n = Math.floor((end - at - 8) / (2 * channels));
      const samples = new Int16Array(n);
      for (let i = 0; i < n; i++) samples[i] = buf.readInt16LE(at + 8 + i * 2 * channels);
      return { rate, samples };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error('Giọng đọc trả về định dạng âm thanh lạ');
}

const toBuffer = (samples) => Buffer.from(samples.buffer, samples.byteOffset, samples.length * 2);

// Voices pad every sentence with up to a second of silence, which would count against the line's time
function trimSilence({ rate, samples }, threshold = 180) {
  let a = 0;
  let b = samples.length;
  while (a < b && Math.abs(samples[a]) < threshold) a++;
  while (b > a && Math.abs(samples[b - 1]) < threshold) b--;
  const pad = Math.round(rate * 0.03);
  return { rate, samples: samples.subarray(Math.max(0, a - pad), Math.min(samples.length, b + pad)) };
}

// ─── Voices ──────────────────────────────────────────────────────────────────

const PS_COMMON = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
[void][Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$voices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
`;
const PS_LIST = `${PS_COMMON}
$list = @($voices | ForEach-Object { @{ id = $_.Id; name = $_.DisplayName; lang = $_.Language; gender = "$($_.Gender)" } })
ConvertTo-Json -InputObject $list -Compress
`;
const PS_SPEAK = `${PS_COMMON}
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
$asTask = $asTask.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
$job = [IO.File]::ReadAllText($env:KATHSUB_TTS_JOB, [Text.Encoding]::UTF8) | ConvertFrom-Json
$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$voice = $voices | Where-Object { $_.Id -eq $job.voice } | Select-Object -First 1
if (-not $voice) { throw 'voice-missing' }
$synth.Voice = $voice
foreach ($line in $job.lines) {
  $task = $asTask.Invoke($null, @($synth.SynthesizeTextToStreamAsync($line.text)))
  [void]$task.Wait(-1)
  $in = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($task.Result)
  $out = [IO.File]::Create($line.out)
  $in.CopyTo($out)
  $out.Close()
  $in.Close()
  [Console]::Out.WriteLine('.')
}
`;

function runPowerShell(script, { env, signal, onLine } = {}) {
  return new Promise((resolve, reject) => {
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    let err = '';
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    activeCommands.add(child); // stopped with everything else when the app quits
    child.stdout.on('data', (d) => {
      chunks.push(d);
      onLine?.(d.toString().split('.').length - 1);
    });
    child.stderr.on('data', (d) => { err = (err + d.toString()).slice(-4000); });
    const done = (fn, v) => {
      signal?.removeEventListener('abort', onAbort);
      activeCommands.delete(child);
      fn(v);
    };
    child.on('error', (e) => done(reject, e));
    child.on('close', (code) => {
      if (code === 0) return done(resolve, Buffer.concat(chunks).toString('utf8'));
      done(reject, new Error(/voice-missing/.test(err) ? 'Giọng Windows đã chọn không còn trên máy' : 'Giọng Windows không đọc được'));
    });
  });
}

let windowsVoices = null;
async function listWindowsVoices() {
  if (process.platform !== 'win32') return [];
  if (windowsVoices) return windowsVoices;
  try {
    const list = JSON.parse(await runPowerShell(PS_LIST));
    windowsVoices = list.map((v) => ({ id: v.id, name: v.name.replace(/^Microsoft /, ''), lang: v.lang.slice(0, 2).toLowerCase(), locale: v.lang, gender: v.gender.toLowerCase() }));
  } catch (err) {
    console.warn('[TTS] Windows voices:', err.message);
    return []; // asked again next time
  }
  return windowsVoices;
}

// → { mms: [{ lang, downloaded }], windows: [{ id, name, lang, gender }], openai: [name] }
async function listVoices({ refresh } = {}) {
  if (refresh) windowsVoices = null;
  return {
    mms: Object.keys(MMS_LANGS).map((lang) => ({ lang, downloaded: MMS_FILES.every((f) => fs.existsSync(path.join(CACHE_DIR, mmsRepo(lang), f))) })),
    windows: await listWindowsVoices(),
    openai: OPENAI_VOICES,
  };
}

// ─── One clip per distinct text ──────────────────────────────────────────────

const clipPath = (engine, voice, text) =>
  path.join(CLIP_DIR, `${crypto.createHash('sha1').update(JSON.stringify([1, engine, voice, text])).digest('hex')}.wav`);

const mmsPipelines = new Map();
async function loadMms(lang, { onProgress, signal }) {
  if (!MMS_LANGS[lang]) throw new Error('Giọng offline chưa hỗ trợ ngôn ngữ này');
  if (mmsPipelines.has(lang)) return mmsPipelines.get(lang);
  await ensureModelFiles(mmsRepo(lang), MMS_FILES, (file, loaded, total) => onProgress?.({
    message: downloadMessage('giọng đọc', file, loaded, total), percent: total ? Math.round((loaded / total) * 100) : 0,
  }), { signal });
  throwIfCancelled(signal);
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = CACHE_DIR;
  env.allowRemoteModels = true; // small optional files not in MMS_FILES
  const pipe = await pipeline('text-to-speech', mmsRepo(lang), { dtype: 'q8' });
  mmsPipelines.set(lang, pipe);
  return pipe;
}

// Before the model files are deleted (services/cache.js)
async function resetModels() {
  const pipes = [...mmsPipelines.values()];
  mmsPipelines.clear();
  await Promise.all(pipes.map((p) => p.dispose?.()));
}

const writeAtomic = (file, buf) => {
  fs.writeFileSync(`${file}.part`, buf);
  fs.renameSync(`${file}.part`, file);
};

// Makes sure every text has a clip on disk
async function speakAll(texts, { engine, voice, apiKey }, { onProgress, signal }) {
  fs.mkdirSync(CLIP_DIR, { recursive: true });
  const todo = [...new Set(texts)].filter((t) => !fs.existsSync(clipPath(engine, voice, t)));
  if (!todo.length) return;
  let done = 0;
  const step = (n = 1) => {
    done += n;
    onProgress?.({ message: `Đang đọc câu ${Math.min(done, todo.length)}/${todo.length}`, percent: Math.round((done / todo.length) * 80) });
  };

  if (engine === 'windows') {
    const jobFile = path.join(os.tmpdir(), `kathsub_tts_${Date.now()}.json`);
    // Written as .part and renamed after: a killed run must not leave a half clip that later counts as cached
    const lines = todo.map((text) => ({ text, out: `${clipPath(engine, voice, text)}.part` }));
    fs.writeFileSync(jobFile, JSON.stringify({ voice, lines }), 'utf8');
    try {
      await runPowerShell(PS_SPEAK, { env: { KATHSUB_TTS_JOB: jobFile }, signal, onLine: step });
      throwIfCancelled(signal);
      lines.forEach((l) => fs.renameSync(l.out, l.out.slice(0, -5)));
    } finally {
      tryUnlink(jobFile);
      lines.forEach((l) => tryUnlink(l.out));
    }
  } else if (engine === 'openai') {
    if (!apiKey) throw new Error('Cần OpenAI API key để dùng giọng này');
    const OpenAI = require('openai').default || require('openai');
    const client = new OpenAI({ apiKey });
    await each(todo, 3, async (text) => {
      const res = await client.audio.speech.create({ model: 'tts-1', voice, input: text, response_format: 'wav' }, { signal });
      writeAtomic(clipPath(engine, voice, text), Buffer.from(await res.arrayBuffer()));
      step();
    });
  } else {
    const tts = await loadMms(voice, { onProgress, signal });
    for (const text of todo) {
      throwIfCancelled(signal);
      const { audio, sampling_rate: rate } = await tts(text);
      const pcm = new Int16Array(audio.length);
      for (let i = 0; i < audio.length; i++) pcm[i] = Math.max(-1, Math.min(1, audio[i])) * 32767;
      writeAtomic(clipPath(engine, voice, text), Buffer.concat([wavHeader(pcm.length, rate), toBuffer(pcm)]));
      step();
    }
  }
}

// work(item, index) for every item, `width` at a time. After a failure no new one begins, and the error is thrown once
// the ones under way have ended: nothing writes to a file any more then.
async function each(items, width, work) {
  let next = 0;
  let failed = null;
  const worker = async () => {
    while (next < items.length && !failed) {
      const i = next++;
      try {
        await work(items[i], i);
      } catch (err) {
        failed ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: width }, worker));
  if (failed) throw failed;
}

const loadClip = (opts, text) => trimSilence(readWav(fs.readFileSync(clipPath(opts.engine, opts.voice, text))));

// ─── Fitting a clip into its line ────────────────────────────────────────────

const MAX_SQUEEZE = 1.8; // faster than this is no longer understandable

// 'keep':   the voice keeps its pace and only speeds up when it would run into the next line
// 'strict': the voice is stretched or squeezed to last exactly as long as the subtitle
// → { tempo, room }: playback speed, and the seconds after which the clip is cut
function fitClip(length, { start, end, nextStart }, { speed = 1, mode = 'keep' }) {
  const room = Math.max(0.2, nextStart - start);
  if (mode === 'strict') {
    const target = Math.max(0.2, Math.min(end - start, room));
    return { tempo: Math.max(0.65, Math.min(2.2, length / target)), room };
  }
  const natural = length / speed;
  const need = natural > room - 0.04 ? length / Math.max(0.15, room - 0.04) : speed;
  return { tempo: Math.max(speed, Math.min(Math.max(speed, MAX_SQUEEZE), need)), room };
}

async function retime({ rate, samples }, tempo, signal) {
  if (!samples.length) return new Int16Array(0);
  const res = await runFfmpeg([
    '-loglevel', 'error', '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', 'pipe:0',
    '-af', `${Math.abs(tempo - 1) > 0.01 ? `atempo=${tempo.toFixed(4)},` : ''}aresample=${RATE}`, '-f', 's16le', 'pipe:1',
  ], { input: toBuffer(samples), capture: true, signal });
  throwIfCancelled(signal);
  if (!res.success) throw new Error(res.error);
  return new Int16Array(new Uint8Array(res.stdout.subarray(0, res.stdout.length & ~1)).buffer);
}

// placed: [{ start, end, text }] sorted. Writes the track straight to disk (a film would be 350 MB in memory);
// parts of a file never written read as zeros, which is silence.
async function writeTrack(placed, duration, file, opts, { onProgress, signal }) {
  const total = Math.max(1, Math.round(duration * RATE));
  const tmp = `${file}.part`;
  const fd = fs.openSync(tmp, 'w');
  const stats = { spoken: 0, fast: 0, cut: 0 };
  try {
    fs.writeSync(fd, wavHeader(total, RATE), 0, 44, 0);
    fs.ftruncateSync(fd, 44 + total * 2);
    let done = 0;
    await each(placed, 4, async (line, i) => {
      const clip = loadClip(opts, line.text);
      const nextStart = Math.min(duration, placed[i + 1]?.start ?? duration);
      const { tempo, room } = fitClip(clip.samples.length / clip.rate, { ...line, nextStart }, opts);
      let pcm = await retime(clip, tempo, signal);
      const limit = Math.min(Math.round(room * RATE), total - Math.round(line.start * RATE));
      if (pcm.length > limit) {
        pcm = pcm.subarray(0, Math.max(0, limit));
        const fade = Math.min(pcm.length, Math.round(RATE * 0.04));
        for (let k = 0; k < fade; k++) pcm[pcm.length - 1 - k] = (pcm[pcm.length - 1 - k] * k) / fade;
        stats.cut++;
      }
      if (tempo > Math.max(1.5, opts.speed || 1)) stats.fast++;
      if (pcm.length) fs.writeSync(fd, toBuffer(pcm), 0, pcm.length * 2, 44 + Math.round(line.start * RATE) * 2);
      stats.spoken++;
      onProgress?.({ message: `Đang ghép giọng ${++done}/${placed.length}`, percent: 80 + Math.round((done / placed.length) * 19) });
    });
  } catch (err) {
    fs.closeSync(fd);
    tryUnlink(tmp);
    throw err;
  }
  fs.closeSync(fd);
  fs.renameSync(tmp, file);
  return stats;
}

// ─── Jobs ────────────────────────────────────────────────────────────────────

// Oldest files go first. Tracks are rebuilt from clips in seconds, clips from their text. keep: paths that must stay
function prune(dir, { maxFiles = Infinity, maxBytes = Infinity, keep = [] }) {
  try {
    const files = fs.readdirSync(dir).filter((n) => n.endsWith('.wav')).map((n) => {
      const p = path.join(dir, n);
      const st = fs.statSync(p);
      return { p, size: st.size, at: st.mtimeMs };
    }).sort((a, b) => b.at - a.at);
    let bytes = 0;
    files.forEach((f, i) => {
      bytes += f.size;
      if ((i >= maxFiles || bytes > maxBytes) && !keep.includes(f.p)) tryUnlink(f.p);
    });
  } catch (_) { /* nothing cached yet */ }
}

const normalize = (o) => ({
  engine: ['mms', 'windows', 'openai'].includes(o.engine) ? o.engine : 'mms',
  voice: String(o.voice || ''),
  speed: Math.max(0.7, Math.min(1.6, Number(o.speed) || 1)),
  mode: o.mode === 'strict' ? 'strict' : 'keep',
  apiKey: o.apiKey,
});

// The language numbers are written out in (services/speechText.js): the offline voices leave digits out. It follows from
// the voice, so no caller has to know. OpenAI's voices read numbers themselves, in the language of the line.
async function voiceLang({ engine, voice }) {
  if (engine === 'mms') return voice;
  return engine === 'windows' ? (await listWindowsVoices()).find((v) => v.id === voice)?.lang : undefined;
}

async function guarded(signal, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err.cancelled || signal?.aborted) return { ...CANCELLED_RESULT };
    console.error('[TTS]', err);
    return { success: false, error: err.message };
  }
}

// The video's subtitles → a WAV as long as `duration`, in ~/.kathsub/dub, for the editor's preview and export.
// inUse: tracks of the other videos in the queue, which stay however old they are
const dubSubtitles = (job, ctx = {}) => guarded(ctx.signal, async () => {
  const opts = normalize(job);
  const lang = await voiceLang(opts);
  const lines = (job.subtitles || [])
    .map((s) => ({ start: s.startTime, end: s.endTime, text: speakable(spokenPart(s), lang) }))
    .filter((l) => l.text && l.end > l.start)
    .sort((a, b) => a.start - b.start);
  if (!lines.length) return { success: false, error: 'Không có câu nào để đọc' };
  const duration = job.duration > 0 ? job.duration : lines[lines.length - 1].end + 0.5;
  const inside = lines.filter((l) => l.start < duration);
  await speakAll(inside.map((l) => l.text), opts, ctx);
  throwIfCancelled(ctx.signal);
  fs.mkdirSync(DUB_DIR, { recursive: true });
  const file = path.join(DUB_DIR, `dub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.wav`);
  const stats = await writeTrack(inside, duration, file, opts, ctx);
  prune(CLIP_DIR, { maxBytes: MAX_CLIP_BYTES });
  prune(DUB_DIR, { maxFiles: MAX_TRACKS, keep: [file, ...(job.inUse ?? [])] });
  return { success: true, path: file, duration, ...stats };
});

// Plain text → speech with natural pauses, for the voice sample; also returns where each sentence landed
const speakScript = (job, ctx = {}) => guarded(ctx.signal, async () => {
  const opts = normalize(job);
  const lang = await voiceLang(opts);
  const parts = splitScript(job.text).map((p) => ({ ...p, spoken: speakable(p.text, lang) })).filter((p) => p.spoken);
  if (!parts.length) return { success: false, error: 'Chưa có văn bản để đọc' };
  await speakAll(parts.map((p) => p.spoken), opts, ctx);
  throwIfCancelled(ctx.signal);
  let at = 0;
  const placed = parts.map((p) => {
    const clip = loadClip(opts, p.spoken);
    const len = clip.samples.length / clip.rate / opts.speed;
    const line = { start: at, end: at + len, text: p.spoken, shown: p.text };
    at += len + p.pause;
    return line;
  });
  const stats = await writeTrack(placed, at, job.outputPath, { ...opts, mode: 'keep' }, ctx);
  return {
    success: true, path: job.outputPath, duration: at, ...stats,
    subtitles: placed.map((l) => ({ startTime: l.start, endTime: l.end, text: l.shown })),
  };
});

module.exports = { listVoices, dubSubtitles, speakScript, fitClip, readWav, trimSilence, resetModels, MMS_REPOS };
