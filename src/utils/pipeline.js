// What "Start" does to each video of the queue: subtitles → translation → (stop for a check) → voice → export.
// A step whose result is already there is skipped, so starting again after an edit only redoes what is missing.

import useStore, {
  DEFAULT_BOX_WIDTH, BOX_WIDTH_MIN, itemDoc, madeFrom, samePath, trimOverlaps,
} from '../store/subtitleStore';
import { t } from '../locales';
import { runJob, jobStep, checked, throwIfCancelled, showOutputDir } from './jobs';
import { exclusive, userBusy } from './projectActions';
import { exportOverlays } from './overlayImage';
import { burnSubtitles, coverOf, frameView } from './subtitleLayout';
import { tidyMoans } from './moans';
import { dubSignature, hasSpeech, spokenLines } from './dubLines';
import { handEdited, isTranslated, needsTranslation, sourceLanguage } from './lineLanguage';

const hasText = (s) => Boolean(s.text && s.text.trim());
const state = () => useStore.getState();
const itemOf = (id) => state().queue.find((it) => it.id === id);
const tr = (key) => t(key, state().language);


// ── Recognition ──────────────────────────────────────────────────────────────

// → { subtitles, language }, with lines that are only moaning kept, merged or dropped as the user chose
async function recognise(videoPath, addToast) {
  const res = await recogniseLines(videoPath, addToast);
  const { moans: mode } = state().transcribe;
  const { subtitles, moans } = tidyMoans(res.subtitles, mode);
  if (!subtitles.length) throw new Error(tr('onlyMoans'));
  if (moans) addToast(moansMessage(mode, moans, res.subtitles.length - subtitles.length), 'info');
  return { ...res, subtitles: trimOverlaps(subtitles) };
}

const moansMessage = (mode, moans, gone) => tr(mode === 'drop' ? 'moansDropped' : 'moansMerged')
  .replace('{n}', () => moans).replace('{m}', () => moans - gone);

// Lines read off the picture keep the place the original was in, narrowed so one near the edge stays inside.
// place 'bottom': they go to the style's own place instead, unless the original is down there already (its translation
// then hides it) or a line shown at the same time is.
export function placeOcrLines(lines, style, place) {
  const near = (s) => Math.abs(s.y - style.y) < 12;
  const moved = [];
  return lines.map((s) => {
    const together = (o) => o !== s && o.startTime < s.endTime && s.startTime < o.endTime;
    if (place === 'bottom' && !near(s) && !lines.some((o) => together(o) && (near(o) || moved.includes(o)))) {
      moved.push(s);
      return { ...s, ...style };
    }
    return {
      ...s,
      ...style,
      x: s.x,
      y: s.y,
      boxWidth: Math.max(BOX_WIDTH_MIN, Math.min(style.boxWidth ?? DEFAULT_BOX_WIDTH, 2 * Math.min(s.x, 100 - s.x))),
    };
  });
}

async function recogniseLines(videoPath, addToast) {
  const { transcribe: o, apiKey, subtitleStyle } = state();
  const ocr = o.transcribeMode === 'ocr';
  jobStep(tr(ocr ? 'stepOcr' : 'stepTranscribe'), tr(ocr ? 'preparingOcr' : 'extractingAudio'));
  if (ocr) {
    const res = checked(await window.electron.ocrVideo({ videoPath, language: o.ocrLang, region: o.ocrRegion, engine: o.ocrEngine, ollamaModel: o.ocrModel }));
    if (!res.subtitles.length) throw new Error(tr('noOcrText'));
    return { language: res.language || o.ocrLang, subtitles: placeOcrLines(res.subtitles, subtitleStyle, o.ocrPlace) };
  }
  const audio = checked(await window.electron.extractAudio(videoPath));
  const res = o.transcribeMode === 'cloud'
    ? await window.electron.transcribeApi({ audioPath: audio.audioPath, apiKey: apiKey.trim(), language: o.subLang })
    : await window.electron.transcribeLocal({ audioPath: audio.audioPath, modelSize: o.modelSize, language: o.subLang, includeVocals: o.includeVocals, accel: o.accel });
  // The GPU failed and the job finished on the CPU: say so (the next job in Auto goes straight to the CPU)
  if (res?.gpuFallback) addToast(`${tr('gpuFallback')} ${res.gpuFallback}`, 'warning');
  checked(res);
  if (!res.subtitles.length) throw new Error(tr('noSpeech'));
  return { language: res.language || (o.subLang !== 'auto' ? o.subLang : null), subtitles: res.subtitles.map((s) => ({ ...s, ...subtitleStyle })) };
}

// ── Translation ──────────────────────────────────────────────────────────────

// Videos refused for sexual content about a minor (minorIntimate), by queue id: no other translator, setting or edit gets
// around it. Kept for the session; a video taken out of the queue and added again has a new id.
const refused = new Map(); // id → the answer of the service

// → Map id → { text, sourceText } of the lines that were translated
async function translate(id, lines, sourceLang, addToast) {
  if (refused.has(id)) checked(refused.get(id));
  const { transcribe: o } = state();
  jobStep(tr('stepTranslate'), tr('preparingTranslate'));
  const source = lines.filter(hasText).map((s) => ({ id: s.id, startTime: s.startTime, endTime: s.endTime, text: s.text, sourceText: s.sourceText }));
  const answer = await window.electron.translateSubtitles({
    subtitles: source, sourceLang, targetLang: o.targetLang, engine: o.engine, ollamaModel: o.ollamaModel,
    outputMode: o.outputMode, review: o.review, genre: o.genre, tone: o.tone, address: o.address, notes: o.notes,
  });
  if (answer?.code === 'minorIntimate') refused.set(id, answer);
  const res = checked(answer);
  if (res.neutral) addToast(tr('translateNeutral'), 'info');
  // The service falls back to the source text for a line it could not translate (e.g. Ollama failing throughout)
  // and still reports success; only lines whose translation differs from the source count. Bilingual output is
  // "<source>\n<translation>", so an untranslated line ends with "\n<original>".
  const original = new Map(source.map((s) => [s.id, s.text]));
  const done = res.subtitles.filter((s) => {
    const orig = original.get(s.id);
    if (typeof s.text !== 'string' || s.text === orig) return false;
    return !(o.outputMode === 'bilingual' && s.text.endsWith(`\n${orig}`));
  });
  if (!done.length) throw new Error(tr('translateNothing'));
  return new Map(done.map((s) => [s.id, { text: s.text, sourceText: s.sourceText }]));
}

const untranslated = ({ sourceText, textLang, machineText, ...line }) => (sourceText ? { ...line, text: sourceText } : line);

// Only text changes; timing and style stay. lines: the document when the translation began. One the user rewrote since
// keeps their words. → how many did
function applyTranslation(id, translated, lines, textLang) {
  const before = new Map(lines.filter(hasText).map((s) => [s.id, s]));
  const view = frameView(itemOf(id).info, itemDoc(state(), id).picture, itemOf(id).config);
  let kept = 0;
  state().editItemSubtitles(id, (list) => list.map((s) => {
    const asked = before.get(s.id);
    if (!asked) return s;
    if (s.text !== asked.text || s.sourceText !== asked.sourceText) {
      kept++;
      return { ...s, textLang };
    }
    // Not translated this time: it keeps an earlier translation into this language, but not one into another
    if (!translated.has(s.id) && s.sourceText && s.textLang === textLang) return s;
    const next = { ...untranslated(s), ...translated.get(s.id) };
    // First translation of a line lying on the original text in the picture: unreadable without a box that hides it
    if (translated.has(s.id) && !s.sourceText && coverOf({ ...s, hasBox: true }, view)) next.hasBox = true;
    return { ...next, textLang, machineText: next.text };
  }));
  return kept;
}

// again: asked for on the card, for lines that may be translated already
async function translateItem(id, addToast, { again = false } = {}) {
  const lines = itemDoc(state(), id).subtitles;
  // Always from the original line, not from the last translation
  const source = lines.map((s) => (s.sourceText ? { ...s, text: s.sourceText } : s));
  const { targetLang } = state().transcribe;
  const from = sourceLanguage(itemOf(id), source, state().transcribe);
  if (from === targetLang) {
    if (!isTranslated(lines)) throw new Error(tr('translateSameLang'));
    // Translated into another language before, and now wanted in the one that is spoken
    state().editItemSubtitles(id, (list) => list.map(untranslated));
    state().patchItem(id, { reviewed: false });
    addToast(tr('translateUndone').replace('{n}', () => lines.filter((s) => s.sourceText).length), 'success');
    return;
  }
  const translated = await translate(id, source, from, addToast);
  const kept = applyTranslation(id, translated, lines, targetLang);
  const total = lines.filter(hasText).length;
  state().patchItem(id, { reviewed: false }); // new words: "stop to check" stops for them again
  if (kept) addToast(tr('translateKept').replace('{n}', () => kept), 'warning');
  if (translated.size < total) addToast(tr('translatePartial').replace('{done}', () => translated.size).replace('{total}', () => total), 'warning');
  else if (again && total > kept) addToast(`${tr('translateExistingDone')} ${total - kept}`, 'success');
}

// ── Voice ────────────────────────────────────────────────────────────────────

export const voiceOptions = (s = state()) => ({
  engine: s.dubbing.engine,
  voice: s.dubbing.voices[s.dubbing.engine],
  mode: s.dubbing.mode,
  speed: s.dubbing.speed,
  apiKey: s.dubbing.engine === 'openai' ? s.apiKey.trim() : undefined,
});

// Gives the video a voice for these lines, unless it has that very one. → whether it has a voice now
async function dubItem(id, addToast, { subtitles, videoPath } = itemDoc(state(), id)) {
  const { dubbing } = state();
  const { dub } = itemOf(id);
  const signature = dubSignature(subtitles, dubbing);
  // The track may be gone from the cache folder
  if (dub?.signature === signature && (await window.electron.mediaInfo(dub.path))?.success) return true;
  const lines = spokenLines(subtitles, dubbing);
  if (!hasSpeech(subtitles, dubbing) && (dub || subtitles.some(hasText))) {
    // Nothing to say, or nothing but moans: the video is still exported, with its own sound
    state().removeDub(id);
    if (subtitles.some(hasText)) addToast(tr('dubOnlyMoans'), 'info');
    return false;
  }
  jobStep(tr('stepDub'), tr('preparingDub'));
  const info = checked(await window.electron.mediaInfo(videoPath));
  const res = checked(await window.electron.ttsDub({
    ...voiceOptions(), duration: info.duration,
    subtitles: lines.map(({ startTime, endTime, text, sourceText }) => ({ startTime, endTime, text, sourceText })),
    inUse: state().queue.map((it) => it.dub?.path).filter(Boolean), // not to be cleared from the cache folder
  }));
  // First voice of this video: the original sound steps back. After that its volume is the user's.
  const duck = !dub && itemOf(id).config.origVolume === 100;
  state().setDub(id, { path: res.path, duration: res.duration, signature }, duck);
  if (res.cut) addToast(tr('dubCut').replace('{n}', () => res.cut), 'warning');
  return true;
}

// ── Export ───────────────────────────────────────────────────────────────────

const baseName = (name) => name.replace(/\.[^.]+$/, '');

// What is exported is taken once, before the voice is made: voice, picture and SRT agree even when the user goes on
// editing meanwhile
function snapshot(id) {
  const { videoPath, subtitles, overlays, picture } = itemDoc(state(), id);
  return { videoPath, subtitles, overlays, picture };
}

// outputPath: from the save dialog; without it the file goes to the output folder.
// → { outputPath: the file written, exported: what it was made from (madeFrom in the store) }
async function exportVideo(id, doc, addToast, outputPath = null) {
  const { name, config, dub } = itemOf(id);
  const { videoPath, subtitles, overlays, picture } = doc;
  jobStep(tr('stepExport'), tr('burning'));
  const prepared = await exportOverlays(overlays);
  const burned = await burnSubtitles(config.burn ? subtitles.filter(hasText) : [], { videoPath, picture, ratio: config.ratio, fit: config.fit });
  throwIfCancelled();
  const res = checked(await window.electron.renderVideo({
    videoPath, outputPath, name: `${baseName(name)}_KathSub`,
    subtitles: burned,
    overlays: prepared,
    canvas: { ratio: config.ratio, fit: config.fit, size: config.size, fps: config.fps },
    picture,
    audio: {
      origVolume: config.origVolume / 100,
      dubPath: dub?.path ?? null,
      dubVolume: config.dubVolume / 100,
    },
  }));
  if (res.warning) addToast(tr(res.warning).replace('{name}', () => name), 'warning');
  const exported = { subtitles, overlays, picture, config, voice: dub?.signature ?? null };
  if (!madeFrom(exported, itemOf(id), itemDoc(state(), id), state().dubbing)) {
    addToast(tr('changedWhileExporting').replace('{name}', () => name), 'warning');
  }
  return { outputPath: res.outputPath, exported };
}

async function exportItem(id, doc, addToast) {
  const { srt } = itemOf(id).config;
  const { outputPath, exported } = await exportVideo(id, doc, addToast);
  await showOutputDir(outputPath, addToast);
  const outputs = [outputPath];
  // The SRT goes with the exported file: named after it, and as fast as it
  const { speed } = doc.picture;
  const lines = doc.subtitles.filter(hasText).map((l) => ({ ...l, startTime: l.startTime / speed, endTime: l.endTime / speed }));
  if (srt && lines.length) {
    const res = checked(await window.electron.saveSubtitles({ name: baseName(outputPath.split(/[\\/]/).pop()), subtitles: lines, format: 'srt' }));
    outputs.push(res.outputPath);
  }
  state().setExported(id, exported, outputs);
}

// ── The queue ────────────────────────────────────────────────────────────────

// Why "Start" cannot run with the current settings, or '' when it can. ollama: last ollama-status result
export function setupProblem(s, ids, ollama) {
  const { transcribe: o, dubbing, flow, apiKey } = s;
  const items = s.queue.filter((it) => ids.includes(it.id));
  const linesOf = (it) => itemDoc(s, it.id).subtitles;
  const needsText = items.some((it) => !linesOf(it).some(hasText));
  const translates = items.some((it) => (linesOf(it).some(hasText) ? needsTranslation(it, linesOf(it), o) : o.targetLang !== 'none'));
  if (needsText && o.transcribeMode === 'cloud' && !apiKey.trim()) return 'needApiKey';
  if (needsText && o.transcribeMode === 'ocr' && o.ocrEngine === 'ollama' && !ollama?.running) return 'errOllamaNotRunning';
  if (translates && o.engine === 'ollama' && !(ollama?.running && o.ollamaModel)) return 'errOllamaNotRunning';
  const voiceProblem = !dubbing.voices[dubbing.engine] ? 'needVoice' : dubbing.engine === 'openai' && !apiKey.trim() ? 'needApiKey' : '';
  // A video that has a voice gets a new one when it is out of date, whether the switch is on or not
  const needsVoice = (it) => (flow.dub || it.dub) && it.dub?.signature !== dubSignature(linesOf(it), dubbing);
  return voiceProblem && items.some(needsVoice) ? voiceProblem : '';
}

async function processItem(id, addToast) {
  const { flow, transcribe } = state();
  const item = itemOf(id);
  let reviewed = item.reviewed || item.status === 'review';
  state().patchItem(id, { status: 'running', error: '' });
  if (!itemDoc(state(), id).subtitles.some(hasText)) {
    const { subtitles, language } = await recognise(itemDoc(state(), id).videoPath, addToast);
    // The first words were recognised while the user may have typed some: theirs win
    if (!itemDoc(state(), id).subtitles.some(hasText)) state().editItemSubtitles(id, () => subtitles);
    state().patchItem(id, { lang: language });
    reviewed = false;
  }
  throwIfCancelled();
  const lines = itemDoc(state(), id).subtitles;
  if (needsTranslation(itemOf(id), lines, transcribe)) {
    try {
      await translateItem(id, addToast);
      if (itemDoc(state(), id).subtitles !== lines) reviewed = false;
    } catch (err) {
      if (err.cancelled) throw err;
      // The recognised lines are kept; exporting them untranslated is not what was asked for
      throw new Error(`${tr('translateFailed')} ${err.message}`);
    }
  }
  if (flow.pause && !reviewed) {
    state().patchItem(id, { status: 'review', reviewed });
    return false;
  }
  state().patchItem(id, { reviewed: true });
  const doc = snapshot(id);
  if (flow.dub || itemOf(id).dub) await dubItem(id, addToast, doc);
  await exportItem(id, doc, addToast);
  return true;
}

// ids in queue order. One failing video does not stop the others; Cancel stops them all.
export async function processQueue(ids, addToast) {
  const failed = [];
  let exported = 0;
  const res = await runJob({ kind: 'queue', title: '' }, async () => {
    for (const [i, id] of ids.entries()) {
      if (!itemOf(id)) continue; // removed meanwhile; from here on the store keeps it until the next one's turn
      state().patchJob({ itemId: id, index: i + 1, total: ids.length, message: '', percent: 0 });
      try {
        if (await processItem(id, addToast)) exported++;
      } catch (err) {
        state().patchItem(id, err.cancelled ? { status: 'cancelled' } : { status: 'error', error: err.message });
        if (err.cancelled) throw err;
        console.error('[queue]', err);
        failed.push(itemOf(id).name);
      }
    }
  }, addToast);
  if (!res.success) return;
  const waiting = ids.map(itemOf).filter((it) => it?.status === 'review');
  if (failed.length) addToast(tr('queueFailed').replace('{n}', () => failed.length).replace('{names}', () => failed.join(', ')), 'error');
  if (waiting.length) {
    addToast(tr('queueReview').replace('{n}', () => waiting.length), 'info');
    if (!waiting.some((it) => it.id === state().activeItemId) && !userBusy()) state().activateItem(waiting[0].id);
  }
  if (exported) addToast(tr('queueDone').replace('{n}', () => exported), 'success');
}

// ── Single steps, from the buttons on the cards ──────────────────────────────

const single = (id, title, step, addToast) => runJob({ kind: 'step', title, itemId: id }, step, addToast);

export const recogniseAgain = (id, addToast) => single(id, tr('stepTranscribe'), async () => {
  const { subtitles, language } = await recognise(itemDoc(state(), id).videoPath, addToast);
  state().editItemSubtitles(id, () => subtitles);
  state().patchItem(id, { lang: language, reviewed: false });
  addToast(`${tr('transcribeDone')} ${subtitles.length}`, 'success');
}, addToast);

// sure: the user was asked (TranslatePrompt in App.jsx) whether their own words may be replaced
export function translateNow(id, addToast, { sure = false } = {}) {
  if (!sure && handEdited(itemDoc(state(), id).subtitles)) return state().setTranslatePrompt(id);
  return single(id, tr('stepTranslate'), () => translateItem(id, addToast, { again: true }), addToast);
}

export const dubNow = (id, addToast) => single(id, tr('stepDub'), async () => {
  if (await dubItem(id, addToast)) addToast(tr('dubReady'), 'success');
}, addToast);

// Moans of subtitles that are already there, merged or dropped as chosen; one undo step
export function tidyMoansNow(id, addToast) {
  const { moans: mode } = state().transcribe;
  const before = itemDoc(state(), id).subtitles;
  const { subtitles, moans } = tidyMoans(before, mode);
  if (!moans) return;
  state().editItemSubtitles(id, () => subtitles);
  addToast(`${moansMessage(mode, moans, before.length - subtitles.length)}. ${tr('undoHint')}`, 'success');
}

// "Export MP4 as…": a place and name of the user's own
export async function exportAs(id, addToast) {
  const chosen = await exclusive(() => window.electron.saveVideoFile(`${baseName(itemOf(id).name)}_KathSub.mp4`));
  if (!chosen) return;
  const source = state().queue.find((it) => samePath(it.videoPath, chosen));
  if (source) {
    addToast(tr('exportOverSource').replace('{name}', () => source.name), 'error');
    return;
  }
  await single(id, tr('stepExport'), async () => {
    const doc = snapshot(id);
    if (itemOf(id).dub) await dubItem(id, addToast, doc);
    const { outputPath } = await exportVideo(id, doc, addToast, chosen);
    addToast(`${tr('exportedTo')} ${outputPath}`, 'success');
  }, addToast);
}
