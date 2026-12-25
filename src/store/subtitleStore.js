import { create } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { loadPref, savePref } from '../utils/prefs';
import { DEFAULT_READING_SPEED, sanitizeReadingSpeed } from '../utils/readingSpeed';
import {
  emptyHistory, recordChange, undoStep, redoStep, breakCoalescing, beginGesture, endGesture,
} from './history';
import { DEFAULT_PICTURE } from '../utils/picture';
import { dubSignature, hasSpeech } from '../utils/dubLines';
import { needsTranslation } from '../utils/lineLanguage';
import { t } from '../locales';

// Style fields a subtitle carries; the last style the user set is remembered for new subtitles
export const STYLE_KEYS = [
  'x', 'y', 'fontSize', 'fontFamily', 'color', 'hasBox', 'backgroundColor',
  'bold', 'italic', 'outlineColor', 'outlineWidth', 'boxWidth',
];

// Widest a line may run before it wraps, in % of the video width (preview and burned-in export)
export const DEFAULT_BOX_WIDTH = 80;
export const BOX_WIDTH_MIN = 50;
export const BOX_WIDTH_MAX = 95;

const DEFAULT_SUBTITLE_STYLE = {
  x: 50,
  y: 84,
  fontSize: 26,
  fontFamily: 'Montserrat',
  color: '#ffffff',
  hasBox: false,
  backgroundColor: '#000000',
  bold: true,
  italic: false,
  outlineColor: '#000000',
  outlineWidth: 2,
  boxWidth: DEFAULT_BOX_WIDTH,
};

// Transcribed or imported lines can run into the next one; the subtitle track has one row, so a line that does is
// cut at the next line's start. A line that would be left shorter than 0.2 s is kept as it is, and so is one that
// mayCut says no to.
export function trimOverlaps(list, mayCut = () => true) {
  const sorted = [...list].sort((a, b) => a.startTime - b.startTime);
  return sorted.map((sub, i) => {
    const next = sorted[i + 1];
    if (next && sub.endTime > next.startTime && next.startTime - sub.startTime >= 0.2 && mayCut(sub)) {
      return { ...sub, endTime: next.startTime };
    }
    return sub;
  });
}

function pickStyle(sub) {
  const style = {};
  for (const k of STYLE_KEYS) if (sub[k] !== undefined) style[k] = sub[k];
  return style;
}

// Pass as the last argument of updateSubtitle / updateOverlay from text and number fields: a typing run
// within the coalescing window is one undo step. Without it every call is its own step (clicks, toggles,
// selects, colour picks), unless it happens inside a mouse drag (startDragGesture).
export const TYPING = { coalesce: true };

// True when applying patch to item would change nothing (a preset already applied, the same font picked again)
const isNoop = (item, patch) => Object.keys(patch).every((k) => Object.is(item[k], patch[k]));

// Events that end a drag. pointer* and visibilitychange cover the cases where mouseup never arrives
// (pointer capture lost, window hidden mid-drag); a stale gesture also ends at the next unrelated edit.
const GESTURE_END_EVENTS = ['mouseup', 'pointerup', 'pointercancel', 'blur'];
let gestureCleanup = null;

// Call on mousedown of anything draggable that edits the document: every update until mouseup (or the window
// losing focus) is one undo step, however long the mouse rests mid-drag.
export function startDragGesture() {
  gestureCleanup?.(); // listeners left by a drag whose end never came
  useStore.getState().beginGesture();
  const end = () => {
    gestureCleanup?.();
    useStore.getState().endGesture();
  };
  const onVisibility = () => { if (document.hidden) end(); };
  for (const ev of GESTURE_END_EVENTS) window.addEventListener(ev, end);
  document.addEventListener('visibilitychange', onVisibility);
  gestureCleanup = () => {
    for (const ev of GESTURE_END_EVENTS) window.removeEventListener(ev, end);
    document.removeEventListener('visibilitychange', onVisibility);
    gestureCleanup = null;
  };
}

// ── Queue ────────────────────────────────────────────────────────────────────
// One item per video. The item that is open has its document in the store's top-level fields (what every editor
// component reads); the others keep theirs in item.parked, undo history included.
const DOC_KEYS = [
  'docGeneration', 'videoPath', 'videoUrl', 'videoName', 'videoDuration', 'currentTime',
  'subtitles', 'overlays', 'picture', 'selectedId', 'selectedOverlayId', 'selectedTrackType',
  'history', 'projectPath', 'savedDoc',
];
const CLOSED_DOC = {
  docGeneration: 0, videoPath: null, videoUrl: null, videoName: '', videoDuration: 0, currentTime: 0,
  subtitles: [], overlays: [], picture: DEFAULT_PICTURE, selectedId: null, selectedOverlayId: null, selectedTrackType: null,
  history: emptyHistory(), projectPath: null, savedDoc: { subtitles: [], overlays: [], picture: DEFAULT_PICTURE, videoPath: null },
};

let generations = 0; // every document loaded gets its own number, kept while it is parked
function newDocument({ videoPath, subtitles = [], overlays = [], picture = DEFAULT_PICTURE, config = null, projectPath = null, clean = true, savedVideoPath = videoPath }) {
  return {
    ...CLOSED_DOC,
    docGeneration: ++generations,
    videoPath,
    videoUrl: `media://local/${encodeURIComponent(videoPath)}`,
    videoName: videoPath.split(/[\\/]/).pop(),
    subtitles,
    overlays,
    picture,
    history: emptyHistory(),
    projectPath,
    savedDoc: clean ? { subtitles, overlays, picture, config, videoPath: savedVideoPath } : { subtitles: null, overlays: null, picture: null, config: null, videoPath: null },
  };
}

const takeDoc = (s) => Object.fromEntries(DOC_KEYS.map((k) => [k, s[k]]));

// The document of a queue item, open or parked
export const itemDoc = (s, id) => (id === s.activeItemId ? s : s.queue.find((it) => it.id === id)?.parked ?? null);

export const activeItem = (s) => s.queue.find((it) => it.id === s.activeItemId) ?? null;

export const samePath = (a, b) => a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();

export const DEFAULT_EXPORT = {
  ratio: 'source', fit: 'contain', size: 'source', fps: 'source',
  origVolume: 100, dubVolume: 100, // % ; the original is lowered to DUCKED_VOLUME when the first dub is made
  burn: true, srt: false,
};
const DUCKED_VOLUME = 20;
export const sameConfig = (a, b) => Object.keys(DEFAULT_EXPORT).every((k) => a?.[k] === b?.[k]);
// The settings the user chose, for a project file: a dub is not saved with it, so neither is the volume lowered for one
const ownConfig = ({ config, ducked }) => (ducked ? { ...config, origVolume: 100 } : config);

const newItem = (videoPath, exportConfig) => ({
  id: `item_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  videoPath,
  name: videoPath.split(/[\\/]/).pop(),
  status: 'ready', // ready · running · review (paused for the user) · done · error · cancelled
  error: '',
  info: null, // media-info result
  thumb: null,
  lang: null, // language of the subtitles, when recognition found it
  dub: null, // { path, duration, signature }
  ducked: false, // config.origVolume was lowered by the app for the dub, and the user has not touched it since
  reviewed: false, // the user has been past "stop to check" with the lines as they are
  exported: null, // what the last file of the queue was made from (madeFrom below)
  outputs: [],
  config: { ...exportConfig },
  parked: null,
});

// What an undo step holds
const docOf = ({ subtitles, overlays, picture }) => ({ subtitles, overlays, picture });

// Whether exporting now would give the file `exported` was made into ({ subtitles, overlays, picture, config, voice },
// voice = signature of the dub or null). By value: a change that is taken back is none.
const sameValues = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
const sameItems = (a, b) => a.length === b.length && a.every((x, i) => sameValues(x, b[i]));
export function madeFrom(exported, item, doc, dubbing) {
  return Boolean(exported) && sameConfig(item.config, exported.config) && sameValues(doc.picture, exported.picture)
    && sameItems(doc.overlays, exported.overlays) && sameItems(doc.subtitles, exported.subtitles)
    && (item.dub ? dubSignature(doc.subtitles, dubbing) : null) === exported.voice;
}

// After a change: "done" is only true when "Start" would make the same file again, so the item goes back to the queue,
// or is done again when the change was taken back. An error or a cancelled job is over then, except for a file that
// cannot be read. s: the state after the change
function settled(item, s, doc = itemDoc(s, item.id)) {
  if (item.status === 'running' || item.status === 'review' || item.info?.success === false) return item;
  const done = madeFrom(item.exported, item, doc, s.dubbing)
    && !(s.flow.dub && !item.dub && hasSpeech(doc.subtitles, s.dubbing))
    && !needsTranslation(item, doc.subtitles, s.transcribe);
  const status = done ? 'done' : 'ready';
  return status === item.status ? item : { ...item, status, error: '' };
}

// … to the video on screen
const settledQueue = (s) => {
  const item = activeItem(s);
  const next = item && settled(item, s);
  return next === item ? s.queue : s.queue.map((it) => (it === item ? next : it));
};

// … to a setting all videos share. What went wrong with a video stays in sight, unless its file is the right one again
const settledAll = (s) => s.queue.map((it) => {
  const next = settled(it, s);
  return next.status === 'done' || it.status === 'done' ? next : it;
});

// What a project file and the autosave hold of a queue item
export function projectDoc(s, id) {
  const doc = itemDoc(s, id);
  return { videoPath: doc.videoPath, ...docOf(doc), config: ownConfig(s.queue.find((it) => it.id === id)) };
}

// Run a change to subtitles / overlays / picture and record the document as it was before it as an undo step.
// key groups a typing run into one step (see store/history.js); null = own step. target: the item of a
// drag-capable update; inside a drag gesture every update of that item is one step.
function commitDoc(set, get, key, change, target = null) {
  const { history } = get();
  const before = docOf(get());
  const result = change();
  const after = get();
  if (Object.keys(before).some((k) => after[k] !== before[k])) {
    set({
      history: recordChange(history, before, key, Date.now(), target),
      queue: settledQueue(after),
    });
  }
  return result;
}

// An undo can remove the item that is selected; a selection pointing at nothing would break the panels
function validSelection(s, doc) {
  const subOk = Boolean(s.selectedId) && doc.subtitles.some((x) => x.id === s.selectedId);
  const ovOk = Boolean(s.selectedOverlayId) && doc.overlays.some((x) => x.id === s.selectedOverlayId);
  const lost = (s.selectedTrackType === 'subtitle' && !subOk) || (s.selectedTrackType === 'overlay' && !ovOk);
  return {
    selectedId: subOk ? s.selectedId : null,
    selectedOverlayId: ovOk ? s.selectedOverlayId : null,
    selectedTrackType: lost ? null : s.selectedTrackType,
  };
}

// Unsaved changes = the document differs from what was last saved / opened. Items are never mutated in
// place, so reference equality is exact, and undoing back to the saved state counts as clean again.
// The export settings only count once there is a project file: a ratio alone is no work to ask about.
export function selectIsDirty(s, id = s.activeItemId) {
  const doc = itemDoc(s, id);
  if (!doc?.videoPath) return false;
  const { savedDoc } = doc;
  return doc.subtitles !== savedDoc.subtitles || doc.overlays !== savedDoc.overlays || doc.picture !== savedDoc.picture
    || doc.videoPath !== savedDoc.videoPath
    || Boolean(doc.projectPath && !sameConfig(ownConfig(s.queue.find((it) => it.id === id)), savedDoc.config));
}

// On screen at the current time. A line gives way to the one that starts where it ends; the end of the video has none.
const showing = ({ currentTime: at, videoDuration }) => (x) => at >= x.startTime && (at < x.endTime || (at === x.endTime && at >= videoDuration));

// ── Settings ─────────────────────────────────────────────────────────────────
const DEFAULT_TRANSCRIBE = {
  transcribeMode: 'local', modelSize: 'large-v3-turbo', subLang: 'auto', targetLang: 'none',
  engine: 'nllb', outputMode: 'translated', ollamaModel: '', includeVocals: false, review: true,
  ocrLang: 'en', ocrRegion: 'bottom', ocrEngine: 'tesseract', ocrModel: '', genre: 'general', accel: 'auto',
  ocrPlace: 'original', // lines read off the picture stay where the original was, or go to the style's place: 'bottom'
  moans: null,          // lines that are only moaning: 'keep' · 'merge' · 'drop' (utils/moans.js); set when loaded
  tone: 'natural',      // 18+ wording for Ollama: 'soft' · 'natural' · 'blunt'
  address: 'auto',      // Vietnamese forms of address for Ollama, a key of ADDRESS in services/translate.js
  notes: '',            // the user's words to the translator (Ollama)
  beforeAdult: null,    // what setGenre changed when the video became 18+, put back when it no longer is
};
// What an 18+ video needs: moans recognised, then taken together, and the translation checked twice
const ADULT_OPTIONS = { includeVocals: true, review: true, moans: 'merge' };
const pickAdult = (o) => Object.fromEntries(Object.keys(ADULT_OPTIONS).map((k) => [k, o[k]]));
const loadTranscribe = () => {
  const o = loadPref('transcribeOptions', DEFAULT_TRANSCRIBE);
  return {
    ...o,
    accel: ['auto', 'gpu', 'cpu'].includes(o.accel) ? o.accel : 'auto',
    moans: o.moans ?? (o.genre === 'adult' ? ADULT_OPTIONS.moans : 'keep'),
  };
};
// voices: the voice last picked for each engine (mms: the language code)
// skipMoans: lines that are only moaning get no voice, the original sound is left there
export const DEFAULT_DUBBING = { engine: 'mms', voices: { mms: 'vi', windows: '', openai: 'nova' }, mode: 'keep', speed: 1, skipMoans: true };

// The settings a finished dub depends on
const voiceKey = (d) => JSON.stringify([d.engine, d.voices[d.engine], d.mode, d.speed, d.skipMoans]);

const savedAs = (pref, key, s, patch) => {
  const value = { ...s[key], ...patch };
  savePref(pref, value);
  return { [key]: value };
};

const useStore = create((set, get) => ({
  // ── Video ──────────────────────────────────────────────────────────────────
  videoPath: null,
  videoUrl: null,
  videoName: '',
  videoDuration: 0,
  currentTime: 0,
  isPlaying: false,

  // Video + subtitles + overlays + export settings in one step (open project, restore autosave), in the queue item of
  // that video, or a new one. projectPath null = not saved anywhere yet; `clean: false` marks a restored autosave as
  // unsaved; savedVideoPath = the path in the file when the user had to pick the moved video again (then unsaved too).
  // config: null in a project of an older version, the item keeps its own then.
  loadDocument: (doc) => {
    const existing = get().queue.find((it) => samePath(it.videoPath, doc.videoPath));
    const item = existing ?? newItem(doc.videoPath, get().exportDefaults);
    const config = { ...ownConfig(item), ...doc.config };
    const loaded = newDocument({ ...doc, config });
    if (existing) {
      get().activateItem(item.id);
      const fresh = { config, ducked: false, reviewed: false, exported: null, status: 'ready', error: '', dub: null, outputs: [], lang: null };
      set((s) => ({ ...loaded, queue: s.queue.map((it) => (it.id === item.id ? { ...it, ...fresh } : it)) }));
    } else {
      set((s) => ({ queue: [...s.queue, { ...item, config, parked: loaded }] }));
      get().activateItem(item.id);
    }
    return item.id;
  },
  setVideoDuration: (d) => set({ videoDuration: d }),
  setCurrentTime:  (t) => set({ currentTime: Math.max(0, t) }),
  setIsPlaying:    (p) => set({ isPlaying: p }),

  // ── Project file & undo history (document = subtitles + overlays + picture) ──
  projectPath: null,
  savedDoc: { subtitles: [], overlays: [], picture: DEFAULT_PICTURE, videoPath: null },
  history: emptyHistory(),
  // Which loaded document this is: a save that finishes after the user moved on to another one must mark the
  // document it wrote, never the one on screen
  docGeneration: 0,
  // +1 asks App.jsx to run the autosave again although the document did not change (see markSaved)
  autosaveNudge: 0,
  // "Save changes before …?" prompt: { action, itemId } while open (see utils/projectActions.js), else null
  unsavedPrompt: null,
  setUnsavedPrompt: (p) => set({ unsavedPrompt: p }),
  // "The timeline already has subtitles" prompt: { itemId, parsed } while open (see utils/subtitleImport.js), else null
  importPrompt: null,
  setImportPrompt: (p) => set({ importPrompt: p }),
  // "Translate again?" prompt: the id of the video while open (see translateNow in utils/pipeline.js), else null
  translatePrompt: null,
  setTranslatePrompt: (id) => set({ translatePrompt: id }),

  // After a successful save of `doc` (the state sent to main) taken at `generation`: edits made while the save
  // dialog was open stay unsaved. The next edit starts a new undo step, so undo can always land on the saved
  // state. Returns false when that document is gone (replaced or removed while saving). Main deleted
  // autosave.kathsub on the successful save, so unless it held this document the autosave is run again.
  markSaved: (projectPath, doc, generation) => {
    const saved = (d) => ({
      projectPath,
      savedDoc: { ...docOf(doc), config: doc.config, videoPath: doc.videoPath },
      history: breakCoalescing(d.history),
    });
    if (generation === get().docGeneration) {
      set(saved);
      return true;
    }
    const parked = get().queue.some((it) => it.parked?.docGeneration === generation);
    set((s) => ({
      autosaveNudge: s.autosaveNudge + 1,
      queue: parked
        ? s.queue.map((it) => (it.parked?.docGeneration === generation ? { ...it, parked: { ...it.parked, ...saved(it.parked) } } : it))
        : s.queue,
    }));
    return parked;
  },

  beginGesture: () => set((s) => ({ history: beginGesture(s.history) })),
  endGesture: () => set((s) => ({ history: endGesture(s.history) })),

  undo: () => {
    const s = get();
    const step = undoStep(s.history, docOf(s));
    if (!step) return false;
    set({ ...step.doc, history: step.hist, ...validSelection(s, step.doc), queue: settledQueue({ ...s, ...step.doc }) });
    return true;
  },

  redo: () => {
    const s = get();
    const step = redoStep(s.history, docOf(s));
    if (!step) return false;
    set({ ...step.doc, history: step.hist, ...validSelection(s, step.doc), queue: settledQueue({ ...s, ...step.doc }) });
    return true;
  },

  // ── Queue of videos ────────────────────────────────────────────────────────
  queue: [],
  activeItemId: null,
  exportDefaults: loadPref('exportDefaults', DEFAULT_EXPORT), // what a newly added video starts with

  // Paths already in the queue are not added twice. Opens the first new one when nothing is open, or when a single
  // video was added (the user just opened it). → ids of the items for these paths
  addToQueue: (paths) => {
    const ids = [];
    const added = [];
    for (const p of paths) {
      const known = [...get().queue, ...added].find((it) => samePath(it.videoPath, p));
      if (!known) added.push({ ...newItem(p, get().exportDefaults), parked: newDocument({ videoPath: p }) });
      ids.push((known ?? added[added.length - 1]).id);
    }
    if (added.length) set((s) => ({ queue: [...s.queue, ...added] }));
    if (ids.length && (paths.length === 1 || !get().activeItemId)) get().activateItem(ids[0]);
    return ids;
  },

  // Open another item; the one on screen is put aside with its undo history
  activateItem: (id) => {
    const s = get();
    const next = s.queue.find((it) => it.id === id);
    if (!next || id === s.activeItemId) return;
    const current = s.activeItemId ? { ...takeDoc(s), history: endGesture(s.history) } : null;
    set({
      ...next.parked,
      activeItemId: id,
      isPlaying: false,
      cropping: false,
      pixelsPerSecond: 0,
      queue: s.queue.map((it) => {
        if (it.id === id) return { ...it, parked: null };
        return it.id === s.activeItemId ? { ...it, parked: current } : it;
      }),
    });
  },

  // Items leave the queue; the files on disk stay. The caller asks about unsaved work first. The one being processed
  // stays: its job is about to write into it.
  removeItems: (ids) => {
    const s = get();
    const gone = new Set(ids.filter((id) => id !== s.job?.itemId));
    const at = s.queue.findIndex((it) => it.id === s.activeItemId);
    const queue = s.queue.filter((it) => !gone.has(it.id));
    if (!gone.has(s.activeItemId)) return set({ queue });
    const neighbour = s.queue.slice(at + 1).find((it) => !gone.has(it.id)) ?? queue[queue.length - 1] ?? null;
    set({
      ...(neighbour ? neighbour.parked : CLOSED_DOC),
      activeItemId: neighbour?.id ?? null,
      isPlaying: false,
      cropping: false,
      pixelsPerSecond: 0,
      queue: queue.map((it) => (it.id === neighbour?.id ? { ...it, parked: null } : it)),
    });
  },

  patchItem: (id, patch) => set((s) => ({ queue: s.queue.map((it) => (it.id === id ? { ...it, ...patch } : it)) })),

  // Export settings the user chose for one item, or (all) those of `id` for the whole queue. The next videos start with
  // them too, except for the volume of the original beside a dub: they have none yet. A volume the app lowered for a dub
  // is not the user's choice and stays with its video.
  setItemConfig: (id, patch, { all = false } = {}) => {
    const source = get().queue.find((it) => it.id === id);
    if (!source) return;
    const { origVolume, ...others } = source.config;
    const chosen = { ...(all && others), ...(all && !source.ducked && { origVolume }), ...patch };
    const exportDefaults = { ...get().exportDefaults, ...chosen, ...(source.dub && { origVolume: get().exportDefaults.origVolume }) };
    savePref('exportDefaults', exportDefaults);
    set((s) => ({
      exportDefaults,
      queue: s.queue.map((it) => {
        if (!all && it.id !== id) return it;
        const next = { ...it, config: { ...it.config, ...chosen }, ducked: it.ducked && !('origVolume' in chosen) };
        return sameConfig(next.config, it.config) ? next : settled(next, s);
      }),
    }));
  },

  // The video has a (new) voice. duck: its first one, so the original sound steps back
  setDub: (id, dub, duck) => set((s) => ({
    queue: s.queue.map((it) => (it.id === id
      ? settled({ ...it, dub, ...(duck && { ducked: true, config: { ...it.config, origVolume: DUCKED_VOLUME } }) }, s)
      : it)),
  })),

  // Without its dub the video has its own sound again, as loud as before the app lowered it
  removeDub: (id) => set((s) => ({
    queue: s.queue.map((it) => (it.id === id ? settled({ ...it, dub: null, ducked: false, config: ownConfig(it) }, s) : it)),
  })),

  // The queue wrote the video. "Done", unless it was changed meanwhile
  setExported: (id, exported, outputs) => set((s) => ({
    queue: s.queue.map((it) => (it.id === id ? settled({ ...it, status: 'ready', exported, outputs }, s) : it)),
  })),

  // A job's result for an item that may or may not be on screen: one undo step in that item's own history.
  // change: (subtitles) → new list, or the same one when there is nothing to change
  editItemSubtitles: (id, change) => {
    if (id === get().activeItemId) {
      commitDoc(set, get, null, () => set((s) => {
        const subtitles = change(s.subtitles);
        return { subtitles, ...validSelection(s, { subtitles, overlays: s.overlays }) };
      }));
      return;
    }
    set((s) => {
      const doc = itemDoc(s, id);
      const subtitles = doc && change(doc.subtitles);
      if (!doc || subtitles === doc.subtitles) return s;
      const parked = { ...doc, subtitles, selectedId: null, history: recordChange(doc.history, docOf(doc), null, Date.now()) };
      return { queue: s.queue.map((it) => (it.id === id ? settled({ ...it, parked }, s, parked) : it)) };
    });
  },

  // ── Timeline & View Settings ───────────────────────────────────────────────
  pixelsPerSecond: 0, // zoom; 0 = the whole video in view (Timeline.jsx keeps it between that and its maximum)
  setPixelsPerSecond: (pixelsPerSecond) => set({ pixelsPerSecond }),
  snapEnabled: true,
  toggleSnap: () => set((s) => ({ snapEnabled: !s.snapEnabled })),
  activeRightTab: 'subtitles', // 'subtitles' | 'overlays' | 'style'
  setActiveRightTab: (tab) => set({ activeRightTab: tab }),

  // Reading-speed limits (badges in the panel, tint on timeline clips); a user setting, not part of the document
  readingSpeed: sanitizeReadingSpeed(loadPref('readingSpeed', DEFAULT_READING_SPEED)),
  setReadingSpeed: (patch) => {
    const readingSpeed = sanitizeReadingSpeed({ ...get().readingSpeed, ...patch });
    savePref('readingSpeed', readingSpeed);
    set({ readingSpeed });
  },

  // ── Picture: crop, mirror, turn, speed (utils/picture.js) ──────────────────
  picture: DEFAULT_PICTURE,
  setPicture: (patch) => commitDoc(set, get, `picture:${Object.keys(patch)}`, () => set((s) => ({ picture: { ...s.picture, ...patch } }))),
  cropping: false, // the crop frame is shown over the video
  setCropping: (cropping) => set({ cropping }),

  // ── Subtitles ──────────────────────────────────────────────────────────────
  subtitles: [],
  selectedId: null,
  subtitleStyle: loadPref('subtitleStyle', DEFAULT_SUBTITLE_STYLE),

  rememberSubtitleStyle: (sub) => {
    const subtitleStyle = { ...get().subtitleStyle, ...pickStyle(sub) };
    savePref('subtitleStyle', subtitleStyle);
    set({ subtitleStyle });
  },


  addSubtitleAtTime: (currentTime, duration) => {
    const { subtitles, selectedId, selectedTrackType, subtitleStyle } = get();
    const id = `sub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const dur = duration || 300;
    // Never on top of another line: inside one, the new line starts where it ends; it stops at the next one
    let start = Math.max(0, Math.round(currentTime * 100) / 100);
    for (let covering; (covering = subtitles.find((s) => start >= s.startTime && start < s.endTime));) {
      start = covering.endTime; // lines back to back: keep going to the first gap
    }
    const next = subtitles.find((s) => s.startTime >= start);
    const limit = next && next.startTime - start >= 0.3 ? next.startTime : dur;
    const end = Math.min(dur, limit, Math.round((start + 2.5) * 100) / 100);

    // Kế thừa style & vị trí từ sub trước đó hoặc sub đang chọn
    let sourceSub = null;
    if (selectedTrackType === 'subtitle' && selectedId) {
      sourceSub = subtitles.find((s) => s.id === selectedId);
    }
    if (!sourceSub && subtitles.length > 0) {
      const prevSubs = subtitles.filter((s) => s.startTime <= start);
      if (prevSubs.length > 0) {
        sourceSub = prevSubs[prevSubs.length - 1];
      } else {
        sourceSub = subtitles[0];
      }
    }

    const sub = {
      id,
      startTime: start,
      endTime: end - start >= 0.3 ? end : start + 0.5, // no room before the next line: the old 0.5 s minimum
      text: t('newSubtitleText', get().language),
      // No subtitle to inherit from (new video) → the style the user last set
      ...subtitleStyle,
      ...(sourceSub ? pickStyle(sourceSub) : {}),
    };
    commitDoc(set, get, null, () => set((s) => ({
      subtitles: [...s.subtitles, sub].sort((a, b) => a.startTime - b.startTime),
      selectedId: id,
      selectedOverlayId: null,
      selectedTrackType: 'subtitle',
      activeRightTab: 'subtitles',
    })));
    return sub;
  },

  copyStyleFromPreviousSubtitle: (targetId) => {
    const { subtitles } = get();
    const sorted = [...subtitles].sort((a, b) => a.startTime - b.startTime);
    const currentIndex = sorted.findIndex((s) => s.id === targetId);
    if (currentIndex <= 0) {
      return false; // Không có phụ đề trước đó
    }
    const prevSub = sorted[currentIndex - 1];
    const stylePatch = {
      x: prevSub.x,
      y: prevSub.y,
      fontSize: prevSub.fontSize,
      fontFamily: prevSub.fontFamily,
      color: prevSub.color,
      hasBox: prevSub.hasBox ?? false,
      backgroundColor: prevSub.backgroundColor,
      bold: prevSub.bold,
      italic: prevSub.italic,
      outlineColor: prevSub.outlineColor,
      outlineWidth: prevSub.outlineWidth,
      boxWidth: prevSub.boxWidth ?? DEFAULT_BOX_WIDTH,
    };
    if (isNoop(sorted[currentIndex], stylePatch)) return true; // already the same style: no undo step
    commitDoc(set, get, null, () => set((s) => ({
      subtitles: s.subtitles.map((sub) => (sub.id === targetId ? { ...sub, ...stylePatch } : sub)),
    })));
    return true;
  },

  applyStyleToAllSubtitles: (sourceId) => {
    const { subtitles } = get();
    const sourceSub = subtitles.find((s) => s.id === sourceId);
    if (!sourceSub) return false;

    const stylePatch = {
      x: sourceSub.x,
      y: sourceSub.y,
      fontSize: sourceSub.fontSize,
      fontFamily: sourceSub.fontFamily,
      color: sourceSub.color,
      hasBox: sourceSub.hasBox ?? false,
      backgroundColor: sourceSub.backgroundColor,
      bold: sourceSub.bold,
      italic: sourceSub.italic,
      outlineColor: sourceSub.outlineColor,
      outlineWidth: sourceSub.outlineWidth,
      boxWidth: sourceSub.boxWidth ?? DEFAULT_BOX_WIDTH,
    };

    if (!subtitles.every((sub) => isNoop(sub, stylePatch))) {
      commitDoc(set, get, null, () => set((s) => ({
        subtitles: s.subtitles.map((sub) => ({ ...sub, ...stylePatch })),
      })));
    }
    get().rememberSubtitleStyle(stylePatch);
    return true;
  },

  // opts: TYPING from text / number fields (see above)
  updateSubtitle: (id, patch, opts) => {
    const item = get().subtitles.find((sub) => sub.id === id);
    if (!item || isNoop(item, patch)) return; // nothing changes: no undo step, not "unsaved"
    // Typing: same item + same fields within the window = one undo step. Drag: same item + same fields as the
    // gesture's first update = the gesture's step (a text edit or another item ends a gesture left open).
    const target = `updateSubtitle:${id}:${Object.keys(patch).sort().join(',')}`;
    commitDoc(set, get, opts?.coalesce ? target : null, () => set((s) => ({
      subtitles: s.subtitles
        .map((sub) => (sub.id === id ? { ...sub, ...patch } : sub))
        .sort((a, b) => a.startTime - b.startTime),
    })), target);
    if (STYLE_KEYS.some((k) => k in patch)) get().rememberSubtitleStyle(patch);
  },

  deleteSubtitle: (id) => {
    if (!get().subtitles.some((sub) => sub.id === id)) return;
    commitDoc(set, get, null, () => set((s) => ({
      subtitles: s.subtitles.filter((sub) => sub.id !== id),
      selectedId: s.selectedId === id ? null : s.selectedId,
    })));
  },

  // Merge fields into the given subtitles (Map id → patch, e.g. a translation's text + sourceText); timing and style stay.
  // Lines that are gone (the user undid them while the job ran) or already equal are skipped; nothing left = no step.
  patchSubtitles: (patchesById) => {
    const changes = (sub) => patchesById.has(sub.id) && !isNoop(sub, patchesById.get(sub.id));
    if (!get().subtitles.some(changes)) return;
    commitDoc(set, get, null, () => set((s) => ({
      subtitles: s.subtitles.map((sub) => (changes(sub) ? { ...sub, ...patchesById.get(sub.id) } : sub)),
    })));
  },


  // Collapse the selected card (second click on it): nothing selected, the video stays where it is
  deselectSubtitle: () => set({ selectedId: null }),

  selectSubtitle: (id) => {
    const sub = get().subtitles.find((s) => s.id === id);
    set({
      selectedId: id,
      selectedOverlayId: null,
      selectedTrackType: 'subtitle',
      activeRightTab: 'subtitles',
      ...(sub ? { currentTime: sub.startTime } : {}),
    });
    if (sub) {
      const vid = document.getElementById('main-video');
      if (vid) vid.currentTime = sub.startTime;
    }
  },

  getActiveSubtitles: () => get().subtitles.filter(showing(get())),

  // ── Overlays / Icons / Stickers ────────────────────────────────────────────
  overlays: [],
  selectedOverlayId: null,

  addOverlayAtTime: (currentTime, duration, item = {}) => {
    const id = `ov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const dur = duration || 300;
    const start = Math.max(0, Math.round(currentTime * 100) / 100);
    const end = Math.min(dur, Math.round((start + 3) * 100) / 100);

    const overlay = {
      id,
      type: item.type || 'emoji', // 'emoji' | 'image' | 'badge'
      content: item.content || '🔥',
      label: item.label || 'Icon',
      startTime: start,
      endTime: Math.max(start + 0.5, end),
      x: item.x ?? 50,
      y: item.y ?? 40,
      scale: item.scale ?? 1.2,
      opacity: item.opacity ?? 1,
      rotation: item.rotation ?? 0,
      backgroundColor: item.backgroundColor || '',
      color: item.color || '#ffcc00',
    };

    commitDoc(set, get, null, () => set((s) => ({
      overlays: [...s.overlays, overlay].sort((a, b) => a.startTime - b.startTime),
      selectedOverlayId: id,
      selectedId: null,
      selectedTrackType: 'overlay',
      activeRightTab: 'overlays',
    })));
    return overlay;
  },

  updateOverlay: (id, patch, opts) => {
    const item = get().overlays.find((ov) => ov.id === id);
    if (!item || isNoop(item, patch)) return;
    const target = `updateOverlay:${id}:${Object.keys(patch).sort().join(',')}`;
    commitDoc(set, get, opts?.coalesce ? target : null, () => set((s) => ({
      overlays: s.overlays
        .map((ov) => (ov.id === id ? { ...ov, ...patch } : ov))
        .sort((a, b) => a.startTime - b.startTime),
    })), target);
  },

  deleteOverlay: (id) => {
    if (!get().overlays.some((ov) => ov.id === id)) return;
    commitDoc(set, get, null, () => set((s) => ({
      overlays: s.overlays.filter((ov) => ov.id !== id),
      selectedOverlayId: s.selectedOverlayId === id ? null : s.selectedOverlayId,
    })));
  },

  selectOverlay: (id) => {
    const ov = get().overlays.find((o) => o.id === id);
    set({
      selectedOverlayId: id,
      selectedId: null,
      selectedTrackType: 'overlay',
      activeRightTab: 'overlays',
      ...(ov ? { currentTime: ov.startTime } : {}),
    });
    if (ov) {
      const vid = document.getElementById('main-video');
      if (vid) vid.currentTime = ov.startTime;
    }
  },

  getActiveOverlays: () => get().overlays.filter(showing(get())),

  // ── Split Tool (Cắt clip tại playhead) ──────────────────────────────────────
  splitAtPlayhead: () => {
    const { currentTime, selectedId, selectedOverlayId, selectedTrackType, subtitles, overlays } = get();

    if (selectedTrackType === 'subtitle' && selectedId) {
      const sub = subtitles.find((s) => s.id === selectedId);
      if (sub && currentTime > sub.startTime + 0.2 && currentTime < sub.endTime - 0.2) {
        const firstPart = { ...sub, endTime: currentTime };
        const secondPart = {
          ...sub,
          id: `sub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          startTime: currentTime,
        };
        commitDoc(set, get, null, () => set({
          subtitles: [
            ...subtitles.filter((s) => s.id !== selectedId),
            firstPart,
            secondPart,
          ].sort((a, b) => a.startTime - b.startTime),
          selectedId: secondPart.id,
        }));
        return true;
      }
    } else if (selectedTrackType === 'overlay' && selectedOverlayId) {
      const ov = overlays.find((o) => o.id === selectedOverlayId);
      if (ov && currentTime > ov.startTime + 0.2 && currentTime < ov.endTime - 0.2) {
        const firstPart = { ...ov, endTime: currentTime };
        const secondPart = {
          ...ov,
          id: `ov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          startTime: currentTime,
        };
        commitDoc(set, get, null, () => set({
          overlays: [
            ...overlays.filter((o) => o.id !== selectedOverlayId),
            firstPart,
            secondPart,
          ].sort((a, b) => a.startTime - b.startTime),
          selectedOverlayId: secondPart.id,
        }));
        return true;
      }
    }
    return false;
  },

  // ── UI ──────────────────────────────────────────────────────────────────────
  language: 'vi',          // UI language
  page: 'editor',          // 'editor' | 'cut' | 'gif'
  setPage: (page) => set({ page }),
  showInspector: loadPref('showInspector', true), // the subtitle list right of the video
  // Pictures and sound hidden at once when someone walks in (Header, key B). Only in this window: exports are made
  // from the file, and the next start shows everything again
  covered: false,
  toggleCovered: () => set((s) => ({ covered: !s.covered })),
  toggleInspector: () => set((s) => {
    savePref('showInspector', !s.showInspector);
    return { showInspector: !s.showInspector };
  }),
  outputDir: '', // where main writes exports; only shown here, main decides
  setOutputDir: (outputDir) => set({ outputDir }),

  // ── Settings of the processing steps, remembered across restarts ───────────
  transcribe: loadTranscribe(),
  dubbing: loadPref('dubbing', DEFAULT_DUBBING),
  // Which steps "Start" runs, and whether it stops before voice and export so the lines can be checked
  flow: loadPref('flow', { dub: false, pause: false }),
  setTranscribe: (patch) => set((s) => {
    const next = savedAs('transcribeOptions', 'transcribe', s, patch);
    const same = ['targetLang', 'existingSrcLang'].every((k) => next.transcribe[k] === s.transcribe[k]);
    return same ? next : { ...next, queue: settledAll({ ...s, ...next }) };
  }),
  // The genre is what makes a video 18+ (the switch and the genre list both come here). Without one: back to the
  // genre before 18+
  setGenre: (genre) => {
    const { transcribe: o, setTranscribe } = get();
    const next = genre ?? o.beforeAdult?.genre ?? 'general';
    if (next === o.genre) return;
    if (next === 'adult') setTranscribe({ genre: next, ...ADULT_OPTIONS, beforeAdult: { genre: o.genre, ...pickAdult(o) } });
    else if (o.genre === 'adult') setTranscribe({ moans: 'keep', ...o.beforeAdult, genre: next, beforeAdult: null });
    else setTranscribe({ genre: next });
  },
  setDubbing: (patch) => set((s) => {
    const next = savedAs('dubbing', 'dubbing', s, patch);
    if (voiceKey(next.dubbing) === voiceKey(s.dubbing)) return next;
    return { ...next, queue: settledAll({ ...s, ...next }) };
  }),
  setFlow: (patch) => set((s) => {
    const next = savedAs('flow', 'flow', s, patch);
    return { ...next, queue: settledAll({ ...s, ...next }) };
  }),
  apiKey: '', // OpenAI; never written to disk
  setApiKey: (apiKey) => set({ apiKey }),

  // Ollama as last seen: { installed, running, models, visionModels } or null before the first check
  ollama: null,
  setOllama: (ollama) => set({ ollama }),
  setupBusy: false, // Ollama is being installed / a model downloaded or deleted: no job may start
  setSetupBusy: (setupBusy) => set({ setupBusy }),

  // ── The running job ────────────────────────────────────────────────────────
  // One at a time in the whole app (main refuses a second one). { kind, itemId, title, message, percent, device,
  // cancelling }; started and ended by utils/jobs.js
  job: null,
  setJob: (job) => set({ job }),
  patchJob: (patch) => set((s) => (s.job ? { job: { ...s.job, ...patch } } : {})),
}));

// The named fields of the store. A component that takes the whole store is drawn again on every frame of a playing
// video, one that names its fields only when they change.
export const useFields = (...keys) => useStore(useShallow((s) => Object.fromEntries(keys.map((k) => [k, s[k]]))));

export default useStore;
