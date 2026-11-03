import { create } from 'zustand';
import { loadPref, savePref } from '../utils/prefs';
import { DEFAULT_READING_SPEED, sanitizeReadingSpeed } from '../utils/readingSpeed';
import {
  emptyHistory, recordChange, undoStep, redoStep, breakCoalescing, beginGesture, endGesture,
} from './history';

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
// cut at the next line's start. A line that would be left shorter than 0.2 s is kept as it is.
function trimOverlaps(list) {
  const sorted = [...list].sort((a, b) => a.startTime - b.startTime);
  return sorted.map((sub, i) => {
    const next = sorted[i + 1];
    if (next && sub.endTime > next.startTime && next.startTime - sub.startTime >= 0.2) {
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

// Run a change to subtitles/overlays and record the document as it was before it as an undo step.
// key groups a typing run into one step (see store/history.js); null = own step. target: the item of a
// drag-capable update; inside a drag gesture every update of that item is one step.
function commitDoc(set, get, key, change, target = null) {
  const { subtitles, overlays, history } = get();
  const result = change();
  const after = get();
  if (after.subtitles !== subtitles || after.overlays !== overlays) {
    set({ history: recordChange(history, { subtitles, overlays }, key, Date.now(), target) });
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
export const selectIsDirty = (s) =>
  Boolean(s.videoPath) && (s.subtitles !== s.savedDoc.subtitles || s.overlays !== s.savedDoc.overlays || s.videoPath !== s.savedDoc.videoPath);

const useStore = create((set, get) => ({
  // ── Video ──────────────────────────────────────────────────────────────────
  videoPath: null,
  videoUrl: null,
  videoName: '',
  videoDuration: 0,
  currentTime: 0,
  isPlaying: false,

  // A new video starts a new, empty document: no project file, no history
  setVideo: (filePath) => get().loadDocument({ videoPath: filePath, subtitles: [], overlays: [], projectPath: null }),

  // Video + subtitles + overlays in one step (open project, restore autosave). setVideo alone would wipe the
  // subtitles. projectPath null = not saved anywhere yet; `clean: false` marks a restored autosave as unsaved;
  // savedVideoPath = the path in the file when the user had to pick the moved video again (then unsaved too).
  loadDocument: ({ videoPath, subtitles, overlays, projectPath = null, clean = true, savedVideoPath = videoPath }) => {
    const name = videoPath.split(/[\\/]/).pop();
    const encoded = encodeURIComponent(videoPath);
    set((s) => ({
      docGeneration: s.docGeneration + 1,
      videoPath,
      videoUrl: `media://local/${encoded}`,
      videoName: name,
      videoDuration: 0,
      subtitles,
      overlays,
      selectedId: null,
      selectedOverlayId: null,
      selectedTrackType: null,
      currentTime: 0,
      history: emptyHistory(),
      projectPath,
      savedDoc: clean ? { subtitles, overlays, videoPath: savedVideoPath } : { subtitles: null, overlays: null, videoPath: null },
    }));
  },
  setVideoDuration: (d) => set({ videoDuration: d }),
  setCurrentTime:  (t) => set({ currentTime: Math.max(0, t) }),
  setIsPlaying:    (p) => set({ isPlaying: p }),

  // ── Project file & undo history (document = subtitles + overlays) ─────────
  projectPath: null,
  savedDoc: { subtitles: [], overlays: [], videoPath: null },
  history: emptyHistory(),
  // +1 on every loadDocument (new video, open project, restore): a save that finishes after the document was
  // replaced must not mark the new one as saved under the old project's path
  docGeneration: 0,
  // +1 asks App.jsx to run the autosave again although the document did not change (see markSaved)
  autosaveNudge: 0,
  // "Save changes before …?" prompt: { action } while open (see utils/projectActions.js), else null
  unsavedPrompt: null,
  setUnsavedPrompt: (p) => set({ unsavedPrompt: p }),

  // After a successful save of `doc` (the state sent to main) taken at `generation`: edits made while the save
  // dialog was open stay unsaved. The next edit starts a new undo step, so undo can always land on the saved
  // state. Returns false when the document was replaced while saving: it stays unsaved, and since main
  // deleted autosave.kathsub on the successful save, the autosave is run again for the document on screen.
  markSaved: (projectPath, doc, generation) => {
    if (generation !== get().docGeneration || doc.videoPath !== get().videoPath) {
      set((s) => ({ autosaveNudge: s.autosaveNudge + 1 }));
      return false;
    }
    set((s) => ({
      projectPath,
      savedDoc: { subtitles: doc.subtitles, overlays: doc.overlays, videoPath: doc.videoPath },
      history: breakCoalescing(s.history),
    }));
    return true;
  },

  beginGesture: () => set((s) => ({ history: beginGesture(s.history) })),
  endGesture: () => set((s) => ({ history: endGesture(s.history) })),

  undo: () => {
    const s = get();
    const step = undoStep(s.history, { subtitles: s.subtitles, overlays: s.overlays });
    if (!step) return false;
    set({ ...step.doc, history: step.hist, ...validSelection(s, step.doc) });
    return true;
  },

  redo: () => {
    const s = get();
    const step = redoStep(s.history, { subtitles: s.subtitles, overlays: s.overlays });
    if (!step) return false;
    set({ ...step.doc, history: step.hist, ...validSelection(s, step.doc) });
    return true;
  },

  // ── Timeline & View Settings ───────────────────────────────────────────────
  pixelsPerSecond: 80, // Zoom level (20 to 400)
  setPixelsPerSecond: (pps) => set({ pixelsPerSecond: Math.max(20, Math.min(400, pps)) }),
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

  // ── Subtitles ──────────────────────────────────────────────────────────────
  subtitles: [],
  selectedId: null,
  subtitleStyle: loadPref('subtitleStyle', DEFAULT_SUBTITLE_STYLE),

  rememberSubtitleStyle: (sub) => {
    const subtitleStyle = { ...get().subtitleStyle, ...pickStyle(sub) };
    savePref('subtitleStyle', subtitleStyle);
    set({ subtitleStyle });
  },

  addSubtitle: (sub) =>
    commitDoc(set, get, null, () => set((s) => ({
      subtitles: [...s.subtitles, sub].sort((a, b) => a.startTime - b.startTime),
      selectedId: sub.id,
      selectedOverlayId: null,
      selectedTrackType: 'subtitle',
    }))),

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
      text: 'Phụ đề mới...',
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

  setSubtitles: (list) =>
    commitDoc(set, get, null, () => set({
      subtitles: trimOverlaps(list),
      selectedId: null,
    })),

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

  getActiveSubtitles: () => {
    const { subtitles, currentTime } = get();
    return subtitles.filter((s) => currentTime >= s.startTime && currentTime <= s.endTime);
  },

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

  getActiveOverlays: () => {
    const { overlays, currentTime } = get();
    return overlays.filter((o) => currentTime >= o.startTime && currentTime <= o.endTime);
  },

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
  mode: 'manual',          // 'manual' | 'auto'
  showAutoPanel: false,
  language: 'vi',          // UI language

  setMode:         (m) => set({ mode: m }),
  setShowAutoPanel:(v) => set({ showAutoPanel: v }),
  toggleLanguage:  ()  => set((s) => ({ language: s.language === 'vi' ? 'en' : 'vi' })),

  // ── Processing ─────────────────────────────────────────────────────────────
  isProcessing: false,
  processStatus: '',
  processProgress: 0,

  setProcessing: (active, status = '', progress = 0) =>
    set({ isProcessing: active, processStatus: status, processProgress: progress }),
}));

export default useStore;
