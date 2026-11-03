// Whisper service — supports OpenAI API (cloud) and @huggingface/transformers v3 (local)
// Both are loaded via dynamic import to avoid CommonJS/ESM conflicts.

let localPipeline = null;  // cached pipeline instance
let localKey = null;       // `${modelSize}|${device}` the cached pipeline was built with

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Node has no AudioContext, so transformers.js cannot read a file path itself.
// Decode the 16 kHz mono PCM s16le WAV produced by ffmpeg.extractAudio into Float32Array.
function readWavAsFloat32(audioPath) {
  const buf = require('fs').readFileSync(audioPath);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('File audio không phải WAV hợp lệ');
  }

  let offset = 12;
  let fmt = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;

    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.bitsPerSample !== 16 || fmt.channels !== 1 || fmt.sampleRate !== 16000) {
        throw new Error('Audio phải là PCM 16-bit, mono, 16 kHz');
      }
      // ffmpeg may leave size = 0xFFFFFFFF when streaming; clamp to the real file length
      const end = Math.min(body + size, buf.length);
      const count = Math.floor((end - body) / 2);
      const samples = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        samples[i] = buf.readInt16LE(body + i * 2) / 32768;
      }
      return samples;
    }

    offset = body + size + (size % 2); // chunks are word-aligned
  }
  throw new Error('Không tìm thấy dữ liệu audio trong file WAV');
}

// Whisper hallucinates loops on music, moans or noise ("ああああ…", "ねえ、ねえ、ねえ…") that can fill a
// whole 30 s window. Keep at most 3 copies of any short run; a 400-char loop also makes Ollama abort
// with "token repeat limit reached", which used to throw away the whole job.
function collapseRepeats(text) {
  return text.replace(/(.{1,20}?)\1{3,}/gs, '$1$1$1');
}

function makeId() {
  return `sub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function buildSubtitles(segments) {
  return segments
    .filter((s) => s.text && s.text.trim())
    .map((s) => ({
      id: makeId(),
      startTime: s.startTime ?? s.start ?? 0,
      endTime:   s.endTime   ?? s.end   ?? (s.start ?? 0) + 3,
      text: collapseRepeats(s.text.trim()),
      x: 50,
      y: 85,
      fontSize: 24,
      fontFamily: 'Montserrat',
      color: '#ffffff',
      hasBox: false,
      backgroundColor: '#000000',
      bold: true,
      italic: false,
      outlineColor: '#000000',
      outlineWidth: 2,
    }));
}

// ─── Cloud: OpenAI Whisper API ────────────────────────────────────────────────

async function transcribeWithAPI(audioPath, apiKey, language, onProgress, { signal } = {}) {
  try {
    throwIfCancelled(signal);
    const fs = require('fs');
    onProgress?.({ status: 'uploading', message: 'Đang gửi audio lên Whisper API...', percent: 10 });

    const { OpenAI } = await import('openai');
    const openai = new OpenAI({ apiKey });

    onProgress?.({ status: 'transcribing', message: 'Đang nhận dạng giọng nói...', percent: 30 });

    const response = await openai.audio.transcriptions.create({
      file: fs.createReadStream(audioPath),
      model: 'whisper-1',
      language: language && language !== 'auto' ? language : undefined,
      response_format: 'verbose_json',
      timestamp_granularities: ['segment'],
    }, { signal });
    throwIfCancelled(signal);

    onProgress?.({ status: 'processing', message: 'Đang xử lý kết quả...', percent: 90 });

    const segments = (response.segments || []).map((seg) => ({
      startTime: seg.start,
      endTime: seg.end,
      text: seg.text,
    }));

    const subtitles = buildSubtitles(segments);
    onProgress?.({ status: 'done', message: 'Hoàn thành!', percent: 100 });
    return { success: true, subtitles };
  } catch (err) {
    if (signal?.aborted) return { ...CANCELLED_RESULT };
    return { success: false, error: err.message };
  }
}

// ─── Local: @huggingface/transformers v3 (Whisper) ───────────────────────────
// transformers.js v2 (onnxruntime 1.14) could not load large-v3 models and its timestamps/language
// handling garbled Japanese (34 % character errors on a clean test dialogue vs 3 % now).

const path = require('path');
const zlib = require('zlib');
const vad = require('./vad');
const gpu = require('./gpu');
const { CACHE_DIR, ensureModelFiles, downloadMessage } = require('./models');
const { throwIfCancelled, CANCELLED_RESULT } = require('./jobs');

const SR = 16000;

// large-v3-turbo: large-v3 encoder with a 4-layer decoder, close to large-v3 accuracy at medium speed
const MODEL_REPOS = {
  tiny: 'Xenova/whisper-tiny',
  base: 'Xenova/whisper-base',
  small: 'Xenova/whisper-small',
  medium: 'Xenova/whisper-medium',
  'large-v3-turbo': 'onnx-community/whisper-large-v3-turbo',
  // large-v3-turbo fine-tuned on Japanese anime / visual-novel voices (efwkjn/whisper-ja-anime-v0.3): far fewer
  // misheard words in moaned or shouted lines. Japanese only, with its own smaller Japanese vocabulary.
  'anime-ja': 'willopcbeta/whisper-ja-anime-v0.3-ONNX',
};
// Per-model differences: anime-ja ships no 8-bit encoder (4-bit instead) and only knows Japanese
const MODEL_OPTIONS = {
  'anime-ja': { encoder: 'q4', language: 'ja' },
};
const DTYPE_SUFFIX = { q8: 'quantized', q4: 'q4', fp16: 'fp16' };
// GPU (DirectML, see gpu.js): only the encoder moves to the GPU, in fp16; the decoder stays on the CPU in q8.
// auto: Auto uses the GPU for this model — only where it was measured faster on the RTX 5050 laptop (2026-11-03,
// 167 s noisy English clip): large-v3-turbo 52.7 s → 37.0 s, same text. small (37.4 → 36.0 s) and base (21.1 → 21.2 s)
// gain nothing because their CPU decoder dominates; medium's fp16 encoder ran out of GPU memory (8007000E);
// anime-ja shares turbo's encoder but its fp16 export was not tested, so Auto keeps it on the CPU.
// Choosing "GPU" explicitly still tries any model (with the CPU fallback).
// cpuMs: the CPU (q8) encoder's time per 30 s window measured on that laptop (i.e. a mid-range CPU); the GPU self-test
// must beat half of it (or half of the CPU time it measures itself when the result is borderline) for Auto — an
// integrated GPU passed the self-test at 25 s per window (gpu.js).
const GPU_ENCODER = {
  tiny: { dtype: 'fp16', auto: false },
  base: { dtype: 'fp16', auto: false },
  small: { dtype: 'fp16', auto: false },
  medium: { dtype: 'fp16', auto: false },
  'large-v3-turbo': { dtype: 'fp16', auto: true, cpuMs: 2054 },
  'anime-ja': { dtype: 'fp16', auto: false },
};
const encoderDtype = (size, device) => (device === 'gpu' ? GPU_ENCODER[size].dtype : MODEL_OPTIONS[size]?.encoder ?? 'q8');
const encoderFile = (size, device) => `onnx/encoder_model_${DTYPE_SUFFIX[encoderDtype(size, device)]}.onnx`;
const whisperFiles = (size, device = 'cpu') => [
  'config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json',
  encoderFile(size, device), 'onnx/decoder_model_merged_quantized.onnx',
];
const VAD_REPO = 'onnx-community/silero-vad';
const VAD_FILE = 'onnx/model.onnx';

const MAX_CHUNK_S = 25;    // Whisper sees 30 s windows; leave room so chunks end in a pause
const MAX_SEGMENT_S = 8;   // a subtitle line longer than this is re-split at pauses
const SPLIT_S = 6;         // a looping chunk longer than this is redone per speech region (pieces up to this long)

// v3 silently falls back to English when no language is given, so detect it ourselves:
// one decoder step after <|startoftranscript|> scores every language token. The 3 longest speech
// chunks vote (summed probabilities), so an opening of music or breathing cannot decide alone.
async function detectLanguage(pipe, audio, chunks) {
  const { Tensor } = await import('@huggingface/transformers');
  const picks = [...chunks].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, 3);
  if (!picks.length) picks.push({ start: 0, end: 30 });

  const t2i = pipe.tokenizer.model.tokens_to_ids;
  const sot = t2i.get('<|startoftranscript|>');
  const langs = [...t2i].flatMap(([token, id]) => {
    const m = /^<\|([a-z]{2,3})\|>$/.exec(token);
    return m ? [[m[1], id]] : [];
  });
  const votes = new Map();
  for (const c of picks) {
    const slice = audio.subarray(Math.floor(c.start * SR), Math.floor(Math.min(c.end, c.start + 29.5) * SR));
    const { input_features } = await pipe.processor(slice);
    const out = await pipe.model({
      input_features,
      decoder_input_ids: new Tensor('int64', BigInt64Array.from([BigInt(sot)]), [1, 1]),
    });
    const logits = out.logits.data;
    const offset = logits.length - out.logits.dims.at(-1);
    // Softmax over the language tokens only
    const max = Math.max(...langs.map(([, id]) => logits[offset + id]));
    const exps = langs.map(([, id]) => Math.exp(logits[offset + id] - max));
    const sum = exps.reduce((n, e) => n + e, 0);
    langs.forEach(([lang], k) => votes.set(lang, (votes.get(lang) ?? 0) + exps[k] / sum));
  }
  return [...votes].reduce((best, v) => (v[1] > best[1] ? v : best), [null, -1])[0];
}

// What Whisper invents for breathing or silence (YouTube outros it was trained on); only dropped in
// non-speech sounds, where it cannot be what was said
const NON_SPEECH_HALLUCINATIONS = /ご視聴|ご清聴|チャンネル登録|字幕|視聴者|thanks? (you )?for watching|subscribe|subtitles? by/i;
// Lines that are only sound tags or symbols ("♪～", "(音楽)", "【拍手】", "(笑)") say nothing
const isTagOnly = (text) =>
  !String(text).replace(/[(（【[［][^)）】\]］]*[)）】\]］]/g, '').replace(/[\s\p{P}\p{S}]/gu, '');

// Whisper's own hallucination test: looping text compresses far better than real speech
function looksLikeLoop(text) {
  const bytes = Buffer.from(text, 'utf8');
  return bytes.length > 60 && bytes.length / zlib.deflateSync(bytes).length > 2.4;
}

// split: on a loop, do not retry; return { kept, loopFrom } instead — the lines before the loop (their timestamps are
// fine) and where the loop starts — so the caller can redo the rest per speech region. The retry with
// repetition_penalty also penalises the timestamp tokens: every line came back exactly 2.00 s long, end to end
// (24.82-26.82, 26.82-28.82, ...), so lines sat over pauses and real speech looked like an empty gap.
async function transcribeSpan(pipe, audio, start, end, lang, vocal = false, { split = false } = {}) {
  const slice = audio.subarray(Math.floor(start * SR), Math.floor(end * SR));
  const dur = end - start;
  const opts = {
    language: lang,
    task: 'transcribe',
    return_timestamps: true,
    // Real speech needs ~10 tokens/s at most; the cap stops a loop from filling the window.
    // Moans/shouts are a few short words, so they get a much tighter cap.
    max_new_tokens: vocal ? Math.ceil(dur * 6) + 8 : Math.min(440, Math.ceil(dur * 12) + 24),
  };

  const round = (t) => Math.round(t * 100) / 100;
  let r = await pipe(slice, opts);
  if (looksLikeLoop((r.chunks ?? []).map((c) => c.text).join(''))) {
    if (split) {
      // The loop starts at the first line that loops by itself or never ended (it ran into max_new_tokens);
      // without one (a loop spread over many short lines) the whole span is redone
      const chunks = r.chunks ?? [];
      let k = chunks.findIndex((c) => looksLikeLoop(c.text) || c.timestamp?.[1] == null);
      if (k < 0) k = 0;
      return {
        kept: toSegments(chunks.slice(0, k)),
        loopFrom: Math.min(end, start + (chunks[k]?.timestamp?.[0] ?? 0)),
      };
    }
    r = await pipe(slice, { ...opts, no_repeat_ngram_size: 4, repetition_penalty: 1.3 });
    // Its timestamps are not to be trusted (see above): the span is short here, so it becomes one line
    const text = (r.chunks ?? []).map((c) => c.text).join('').trim();
    if (!text || (vocal && (NON_SPEECH_HALLUCINATIONS.test(text) || isTagOnly(text)))) return [];
    return [{ startTime: round(start), endTime: round(end), text }];
  }

  return toSegments(r.chunks ?? []);

  function toSegments(list) {
    return list
      .filter((c) => !(vocal && (NON_SPEECH_HALLUCINATIONS.test(c.text) || isTagOnly(c.text))))
      .map((c) => {
        const s = Math.min(end, start + (c.timestamp?.[0] ?? 0));
        let e = Math.min(end, start + (c.timestamp?.[1] ?? dur));
        if (e <= s) e = Math.min(end, s + 2);
        return { startTime: round(s), endTime: round(e), text: c.text };
      });
  }
}

// Whisper often packs two speakers' lines into one segment separated by a space
// ("助かる 前回は1時間も…"). Japanese and Chinese are written without spaces, so there a space is an
// utterance break: give each part its own line, cut at the longest pauses the VAD found inside the
// segment, or by text length when there are fewer pauses than parts.
function splitUtterances(seg, speech, lang) {
  if (!['ja', 'zh'].includes(lang)) return [seg];
  const parts = seg.text.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return [seg];

  const round = (t) => Math.round(t * 100) / 100;
  const inside = speech
    .map((r) => ({ start: Math.max(r.start, seg.startTime), end: Math.min(r.end, seg.endTime) }))
    .filter((r) => r.end - r.start > 0.15);

  if (inside.length >= parts.length) {
    const cuts = inside
      .slice(1)
      .map((r, i) => ({ i: i + 1, gap: r.start - inside[i].end }))
      .sort((a, b) => b.gap - a.gap)
      .slice(0, parts.length - 1)
      .map((c) => c.i)
      .sort((a, b) => a - b);
    const bounds = [0, ...cuts, inside.length];
    return parts.map((text, k) => ({
      startTime: round(k === 0 ? seg.startTime : inside[bounds[k]].start),
      endTime: round(k === parts.length - 1 ? seg.endTime : inside[bounds[k + 1] - 1].end),
      text,
    }));
  }

  const totalChars = parts.reduce((n, p) => n + p.length, 0);
  const dur = seg.endTime - seg.startTime;
  let t = seg.startTime;
  return parts.map((text) => {
    const s = t;
    t += (dur * text.length) / totalChars;
    return { startTime: round(s), endTime: round(t), text };
  });
}

// Dispose the cached pipeline (frees its GPU memory when it ran on the GPU)
async function releasePipeline() {
  const pipe = localPipeline;
  localPipeline = null;
  localKey = null;
  try {
    await pipe?.dispose?.();
  } catch (err) {
    console.warn('[Whisper] Failed to dispose model:', err.message);
  }
}

// One model per size and device: the encoder on the GPU (DirectML adapter `adapter`) or everything on the CPU
async function loadPipeline(modelSize, repo, device, adapter = 0) {
  const key = device === 'gpu' ? `${modelSize}|gpu${adapter}` : `${modelSize}|cpu`;
  if (localPipeline && localKey === key) return localPipeline;
  await releasePipeline(); // a different size, device or adapter
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = CACHE_DIR;
  env.allowRemoteModels = true; // small optional files not in whisperFiles()
  const load = () => pipeline('automatic-speech-recognition', repo, {
    device: { encoder_model: device === 'gpu' ? 'dml' : 'cpu', decoder_model_merged: 'cpu' },
    dtype: { encoder_model: encoderDtype(modelSize, device), decoder_model_merged: 'q8' },
  });
  localPipeline = device === 'gpu' ? await gpu.withDmlAdapter(adapter, load) : await load();
  localKey = key;
  return localPipeline;
}

// Mel bins the encoder expects (80, or 128 for large-v3 models), for the GPU self-test
function melBins(repo) {
  try {
    return JSON.parse(require('fs').readFileSync(path.join(CACHE_DIR, repo, 'preprocessor_config.json'), 'utf8')).feature_size || 80;
  } catch (_) {
    return 80;
  }
}

const DEVICE_LABEL = { gpu: 'GPU', cpu: 'CPU' };

// includeVocals: also subtitle moans, shouts and breathing that are not speech ("イク", "あっ")
// signal: the job's AbortSignal, checked between steps and between chunks (a chunk already being decoded finishes first)
// accel: hardware acceleration setting, 'auto' | 'gpu' | 'cpu' (gpu.js). The result says which device ran
// (`device`) and, when the GPU failed and the job finished on the CPU, why (`gpuFallback`).
async function transcribeLocal(audioPath, modelSize = 'small', language, onProgress, { includeVocals = false, signal, accel = 'auto' } = {}) {
  const check = () => throwIfCancelled(signal);
  let device = null; // 'gpu' | 'cpu' once decided (progress events before that carry no device)
  let adapter = 0;   // DirectML adapter the GPU self-test picked
  let gpuFallback = null;
  let gpuWork = false;
  // Every progress event carries the device in use, so the dialog can show it
  const report = (p) => onProgress?.({ ...p, device: device ?? undefined });
  const downloadReport = (file, loaded, total) => report({
    status: 'downloading',
    message: downloadMessage(`model ${modelSize}`, file, loaded, total),
    percent: Math.round(3 + (total ? loaded / total : 0) * 40),
  });
  try {
    check();
    if (!Object.hasOwn(MODEL_REPOS, modelSize)) modelSize = 'small';
    const repo = MODEL_REPOS[modelSize];

    report({ status: 'loading', message: `Đang chuẩn bị model Whisper ${modelSize}...`, percent: 3 });

    const gpuModel = `whisper:${modelSize}`;
    const plan = GPU_ENCODER[modelSize];
    const gpuFile = path.join(CACHE_DIR, repo, encoderFile(modelSize, 'gpu'));
    // Switch to the CPU for the rest of this job.
    // kind 'gpu': the GPU failed — remembered for this model (Auto skips it next time).
    // kind 'download': the GPU weights could not be downloaded (offline...) — not a GPU problem, tried again next job.
    // kind 'badFile': the GPU weight file is damaged — deleted, downloaded again next job.
    const fallBack = async (err, kind = 'gpu') => {
      gpuFallback = gpu.shortError(err);
      console.warn(`[Whisper] GPU not used (${kind}), continuing on the CPU:`, gpuFallback);
      if (kind === 'gpu') await gpu.recordFailure(gpuModel, gpuFallback, gpuFile);
      if (gpuWork) {
        gpuWork = false;
        gpu.endGpuWork();
      }
      await releasePipeline();
      if (kind === 'badFile') {
        try {
          require('fs').rmSync(gpuFile, { force: true });
        } catch (rmErr) {
          console.warn('[Whisper] Could not delete the damaged GPU weight file:', rmErr.message);
        }
        gpuFallback = `file model GPU bị hỏng, sẽ tải lại lần sau (${gpuFallback})`;
      } else if (kind === 'download') {
        gpuFallback = `không tải được model GPU (${gpuFallback})`;
      }
      device = 'cpu';
      report({ status: 'loading', message: `GPU không dùng được, chuyển sang CPU: ${gpuFallback}`, percent: 44, notice: 'gpuFallback' });
      await ensureModelFiles(repo, whisperFiles(modelSize, 'cpu'), downloadReport, { signal });
      check();
    };

    const want = await gpu.shouldTryGpu(accel, gpuModel, plan.auto, gpuFile);
    if (want.tryGpu) {
      let downloaded = false;
      try {
        await ensureModelFiles(repo, whisperFiles(modelSize, 'gpu'), downloadReport, { signal });
        downloaded = true;
      } catch (err) {
        if (err.cancelled || signal?.aborted) throw err;
        await fallBack(err, 'download');
      }
      check();
      if (downloaded) {
        report({ status: 'loading', message: 'Đang kiểm tra GPU...', percent: 44 });
        const probe = await gpu.confirmGpu(gpuModel, gpuFile, 'whisper-encoder', {
          melBins: melBins(repo), cpuEstMs: plan.cpuMs, cpuFile: path.join(CACHE_DIR, repo, encoderFile(modelSize, 'cpu')), signal,
        });
        if (probe.badFile) await fallBack(new Error(probe.error), 'badFile');
        else if (!probe.ok) await fallBack(new Error(probe.error));
        else if (probe.fast === false && gpu.normMode(accel) === 'auto') {
          // Works, but not faster than the CPU (an integrated GPU): Auto stays on the CPU, nothing is wrong
          device = 'cpu';
          await ensureModelFiles(repo, whisperFiles(modelSize, 'cpu'), downloadReport, { signal });
        } else {
          device = 'gpu';
          adapter = probe.adapter ?? 0;
        }
      }
    } else {
      device = 'cpu';
      await ensureModelFiles(repo, whisperFiles(modelSize, 'cpu'), downloadReport, { signal });
    }
    await ensureModelFiles(VAD_REPO, [VAD_FILE], undefined, { signal });
    check();

    const load = async () => {
      if (!(localPipeline && localKey === (device === 'gpu' ? `${modelSize}|gpu${adapter}` : `${modelSize}|cpu`))) {
        report({ status: 'loading', message: `Đang nạp model Whisper ${modelSize} (${DEVICE_LABEL[device]})...`, percent: 45 });
      }
      if (device === 'gpu' && !gpuWork) {
        gpuWork = true;
        await gpu.beginGpuWork(gpuModel, gpuFile);
      }
      return loadPipeline(modelSize, repo, device, adapter);
    };
    let pipe;
    try {
      pipe = await load();
    } catch (err) {
      // Only onnxruntime / DirectML errors are GPU problems; anything else fails the job as before
      if (device !== 'gpu' || signal?.aborted || !(gpu.isGpuError(err) || gpu.isBadFileError(err))) throw err;
      await fallBack(err, gpu.isBadFileError(err) ? 'badFile' : 'gpu');
      pipe = await load();
    }
    check(); // a CPU model stays cached for the next run; a GPU one is released at the end of the job

    const audio = readWavAsFloat32(audioPath);

    // The VAD (2 MB, one 32 ms window at a time) always runs on the CPU
    report({ status: 'vad', message: 'Đang tìm các đoạn có giọng nói...', percent: 50 });
    const probs = await vad.speechProbs(audio, path.join(CACHE_DIR, VAD_REPO, VAD_FILE), (f) => {
      check(); // called every ~64 s of audio; the throw ends the VAD loop
      report({ status: 'vad', message: `Đang tìm các đoạn có giọng nói... ${Math.round(f * 100)}%`, percent: Math.round(50 + f * 6) });
    });
    check();
    const speech = vad.speechRegions(probs);
    const chunks = vad.groupChunks(speech, probs, MAX_CHUNK_S);
    if (includeVocals) {
      for (const c of vad.groupChunks(vad.loudRegions(audio, speech), probs, 4)) chunks.push({ ...c, vocal: true });
      chunks.sort((a, b) => a.start - b.start);
    }
    if (!chunks.length) {
      // Speech under loud music can fool the VAD; better to transcribe everything than nothing
      const total = audio.length / SR;
      for (let t = 0; t < total; t += MAX_CHUNK_S) chunks.push({ start: t, end: Math.min(total, t + MAX_CHUNK_S) });
    }

    // Language detection + decoding; on a GPU failure it runs again from the start on the CPU
    const decode = async () => {
      // A single-language model transcribes only its own language
      let lang = MODEL_OPTIONS[modelSize]?.language ?? (language && language !== 'auto' ? language : null);
      if (!lang) {
        report({ status: 'detecting', message: `Đang nhận biết ngôn ngữ... (${DEVICE_LABEL[device]})`, percent: 58 });
        lang = await detectLanguage(pipe, audio, chunks.filter((c) => !c.vocal));
      }

      const segments = [];
      for (let i = 0; i < chunks.length; i++) {
        check();
        report({
          status: 'transcribing',
          message: `Đang nhận dạng giọng nói (${DEVICE_LABEL[device]})... ${Math.round((i / chunks.length) * 100)}%`,
          percent: Math.round(60 + (i / chunks.length) * 34),
        });
        const { start, end, vocal } = chunks[i];
        let found = await transcribeSpan(pipe, audio, start, end, lang, vocal, { split: !vocal && end - start > SPLIT_S });
        if (!Array.isArray(found)) {
          // Looped on a long chunk (moaning between lines): the lines before the loop stay, the rest is redone per
          // speech region, timed by the VAD
          const { kept, loopFrom } = found;
          found = [...kept];
          const from = kept.length ? Math.max(loopFrom, kept[kept.length - 1].endTime) : start;
          const inside = speech
            .map((r) => ({ start: Math.max(r.start, from), end: Math.min(r.end, end) }))
            .filter((r) => r.end - r.start > 0.1);
          for (const piece of vad.groupChunks(inside, probs, SPLIT_S, 0.3)) {
            check();
            found.push(...(await transcribeSpan(pipe, audio, piece.start, piece.end, lang)));
          }
        }
        for (const seg of found) {
          if (seg.endTime - seg.startTime <= MAX_SEGMENT_S) {
            segments.push(seg);
            continue;
          }
          // One text stuck over a long stretch (often moans or music): redo it in short pieces cut at pauses
          for (const piece of vad.groupChunks([{ start: seg.startTime, end: seg.endTime }], probs, 6)) {
            check();
            segments.push(...(await transcribeSpan(pipe, audio, piece.start, piece.end, lang)));
          }
        }
      }
      return { segments, lang };
    };

    let decoded;
    try {
      decoded = await decode();
    } catch (err) {
      // Only onnxruntime / DirectML errors are GPU problems; anything else fails the job as before (no CPU rerun)
      if (device !== 'gpu' || signal?.aborted || err.cancelled || !gpu.isGpuError(err)) throw err;
      await fallBack(err);
      pipe = await load();
      check();
      decoded = await decode();
    }
    const { segments, lang } = decoded;

    report({ status: 'processing', message: 'Đang xử lý kết quả...', percent: 95 });
    const subtitles = buildSubtitles(segments.flatMap((seg) => splitUtterances(seg, speech, lang)));
    report({ status: 'done', message: `Hoàn thành! (${DEVICE_LABEL[device]})`, percent: 100 });
    return { success: true, subtitles, language: lang, device, gpuFallback };
  } catch (err) {
    // Cancelled by the user: keep a CPU model loaded for the next run (a GPU one is released below)
    if (signal?.aborted || err.cancelled) return { ...CANCELLED_RESULT };
    // Reset pipeline so next call tries again fresh
    await releasePipeline();
    return { success: false, error: err.message, device, gpuFallback };
  } finally {
    // Give the GPU memory back between jobs (NLLB or another app may need it); the next job reloads in a few seconds
    if (/\|gpu\d+$/.test(localKey ?? '')) await releasePipeline();
    if (gpuWork) gpu.endGpuWork();
  }
}

// Drop the cached Whisper pipeline and VAD session (after their files were deleted from the cache),
// so the next run downloads and loads them again instead of using stale objects
async function resetModels() {
  await releasePipeline();
  await vad.reset();
}

// GPU acceleration status for one model size, for the setting's hint:
// { supported, failed, reason, discrete, speed: { gpuMs, cpuMs, cpuEstMs, slowerThanMs, fast, adapter } | null }
async function gpuStatus(modelSize) {
  if (!Object.hasOwn(MODEL_REPOS, modelSize)) return gpu.getStatus();
  const status = await gpu.getStatus(`whisper:${modelSize}`, path.join(CACHE_DIR, MODEL_REPOS[modelSize], encoderFile(modelSize, 'gpu')));
  if (status.speed && status.speed.cpuEstMs == null) status.speed.cpuEstMs = GPU_ENCODER[modelSize].cpuMs ?? null;
  return { ...status, autoUsesGpu: GPU_ENCODER[modelSize].auto };
}

module.exports = { transcribeWithAPI, transcribeLocal, resetModels, gpuStatus, MODEL_REPOS, VAD_REPO };
