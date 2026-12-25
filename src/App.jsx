import React, { useState, useEffect, useCallback, useRef } from 'react';
import useStore, { selectIsDirty, itemDoc, samePath, useFields } from './store/subtitleStore';
import { loadPref, savePref } from './utils/prefs';
import { t } from './locales';
import { saveProject, openProject, answerUnsaved, projectName } from './utils/projectActions';
import { applyImport, openDropped } from './utils/subtitleImport';
import { startAutosave, restoreRecoveries, discardRecoveries } from './utils/autosave';
import { listenForProgress } from './utils/jobs';
import { translateNow } from './utils/pipeline';
import Rail from './components/Layout/Rail';
import Header from './components/Layout/Header';
import StatusBar from './components/Layout/StatusBar';
import EditorPage from './components/Editor/EditorPage';
import CutPage from './components/Tools/CutPage';
import GifPage from './components/Tools/GifPage';
import ModelCache from './components/AutoTranscribe/ModelCache';
import useOllama from './components/AutoTranscribe/useOllama';
import Toast from './components/Toast/Toast';
import UpdateNotice from './components/UpdateNotice/UpdateNotice';
import { Check } from './components/common/ui';
import { isTextField, releaseMouseFocus } from './components/common/keys';
import { IconMinimize, IconMaximize, IconClose } from './components/Icons/StudioIcons';

// Pages other than the editor stay mounted once opened, so the markers and the chosen frames survive a look elsewhere
const TOOL_PAGES = { cut: CutPage, gif: GifPage };

// They wait while the screen is covered and are all shown at once after that: no more than can be read, errors first
const latest = (toasts) => {
  const kept = [...toasts];
  while (kept.length > 3) kept.splice(Math.max(0, kept.findIndex((x) => x.type !== 'error')), 1);
  return kept;
};

export default function App() {
  const page = useStore((s) => s.page);
  const [showModels, setShowModels] = useState(false);
  const [visited, setVisited] = useState(() => new Set());
  const [toasts, setToasts]     = useState([]);
  const [isDragging, setIsDragging] = useState(false);

  const addToast = useCallback((message, type = 'info') => {
    // Unique even for several toasts in the same millisecond (used as the React key)
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => {
      const next = [...prev, { id, message, type }];
      return useStore.getState().covered ? latest(next) : next;
    });
    const leave = () => setToasts((prev) => prev.filter((t) => t.id !== id));
    setTimeout(() => {
      if (!useStore.getState().covered) { leave(); return; }
      // Not shown while the screen is covered (it may name a file): its time starts when the cover is off
      const off = useStore.subscribe((s) => { if (!s.covered) { off(); setTimeout(leave, 4000); } });
    }, 4000);
  }, []);

  useEffect(() => {
    if (page in TOOL_PAGES) setVisited((v) => (v.has(page) ? v : new Set(v).add(page)));
  }, [page]);

  useEffect(() => listenForProgress(), []);
  useEffect(() => startAutosave(), []);

  // ── Global drag & drop for video and subtitle files ──────────────────────
  useEffect(() => {
    // MUST preventDefault on every dragover/dragenter so Electron doesn't
    // navigate the window to the file URL on drop.
    const onDragEnter = (e) => { e.preventDefault(); e.stopPropagation(); setIsDragging(true); };
    const onDragOver  = (e) => { e.preventDefault(); e.stopPropagation(); setIsDragging(true); };
    const onDragLeave = (e) => { e.preventDefault(); e.stopPropagation(); setIsDragging(false); };
    const onDrop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);

      // A question is open: what it is about must not change behind it
      if (document.querySelector('[aria-modal="true"]')) return;
      // The extension decides (utils/subtitleImport.js): MIME types are unreliable for drags from Windows Explorer
      const paths = [...e.dataTransfer.files].map((f) => window.electron.getPathForFile(f)).filter(Boolean);
      if (!paths.length) return;
      // The cutter and the GIF maker take a dropped video themselves; on the editor page they join the queue
      const target = useStore.getState().page;
      if (target in TOOL_PAGES) window.dispatchEvent(new CustomEvent('kathsub-drop', { detail: { page: target, paths } }));
      else openDropped(paths, addToast);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover',  onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop',      onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover',  onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop',      onDrop);
    };
  }, [addToast]);

  // Recovery files of earlier sessions waiting for "restore / discard", oldest first (autosave section)
  const [recoveries, setRecoveries] = useState([]);
  const [damaged, setDamaged] = useState([]); // the ones that cannot be opened and were not asked about yet
  const unsavedPrompt = useStore((s) => s.unsavedPrompt);
  const importPrompt = useStore((s) => s.importPrompt);
  const translatePrompt = useStore((s) => s.translatePrompt);
  const modalOpen = useRef(false);
  modalOpen.current = recoveries.length > 0 || damaged.length > 0 || Boolean(unsavedPrompt || importPrompt || translatePrompt) || showModels || page !== 'editor';

  // ── Keyboard: undo / redo, save / open project ───────────────────────────
  useEffect(() => {
    const onKeyDown = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || modalOpen.current) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : '';
      if (key === 's') {
        e.preventDefault(); // also keeps the Timeline's "S = split" from firing
        saveProject({ saveAs: e.shiftKey }, addToast);
      } else if (key === 'o' && !e.shiftKey) {
        e.preventDefault();
        openProject(addToast);
      } else if (key === 'z' || key === 'y') {
        // Typing in a text field: its own undo (the store keeps the coalesced step for later)
        if (isTextField(e.target)) return;
        e.preventDefault();
        const { undo, redo } = useStore.getState();
        if (key === 'y' || e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [addToast]);

  // ── Cover the picture ────────────────────────────────────────────────────
  // B on every page, over a dialog too: it is pressed in a hurry. Only a letter being typed goes to its field.
  const language = useStore((s) => s.language);
  const covered = useStore((s) => s.covered);
  useEffect(() => { window.electron?.setLanguage(language); }, [language]); // for the dialogs of Windows
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.code !== 'KeyB' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isTextField(e.target) || e.target.tagName === 'SELECT') return;
      e.preventDefault();
      useStore.getState().toggleCovered();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  // The whole window is muted, not the players: the dub, a voice sample and a video started while covered are silent
  // too, and the user's own volume stays as it is
  useEffect(() => {
    if (covered) {
      document.querySelectorAll('video, audio').forEach((el) => el.pause());
      setToasts(latest);
    }
    window.electron?.muteWindow(covered).catch((err) => console.warn('muteWindow:', err));
  }, [covered]);

  // ── Autosave for crash recovery ──────────────────────────────────────────
  // At start-up main moves what the last session left in autosave.kathsub to a recovery file and lists every
  // recovery file. This session autosaves into autosave.kathsub from its first edit; recovery files are only
  // deleted by "Discard" or a successful restore, so an unanswered or cancelled one is offered again next start.
  useEffect(() => {
    if (!window.electron?.recoveryList) return;
    let alive = true;
    window.electron.recoveryList().then((list) => {
      if (!alive || !Array.isArray(list)) return;
      const older = loadPref(OLDER_PREF, []);
      const known = loadPref(DAMAGED_PREF, []);
      setRecoveries(list.filter((r) => r.project).map((r) => ({ ...r, older: older.includes(r.id) })));
      setDamaged(list.filter((r) => !r.project && !known.includes(r.id)));
    }).catch((err) => console.error('recoveryList error:', err));
    return () => { alive = false; };
  }, []);

  // The ones not ticked stay in the prompt. One that was cancelled on the way (video picker or "save changes?" prompt)
  // keeps its file and is offered again at the next start, and so is another version of a video that is back now:
  // taking it would replace what was just restored. It is remembered as the older one, for the newer may be gone by then.
  const resolveRecoveries = async (list, restore) => {
    const back = restore ? await restoreRecoveries(list, addToast) || [] : [];
    if (!restore) await discardRecoveries(list);
    const passed = recoveries.filter((r, i) => !list.includes(r) && back.some((b) => sameVideo(b, r) && recoveries.indexOf(b) > i));
    savePref(OLDER_PREF, recoveries.filter((r) => r.older || passed.includes(r)).map((r) => r.id));
    setRecoveries(recoveries.filter((r) => !list.includes(r) && !back.some((b) => sameVideo(b, r))));
  };

  return (
    // After a mouse click the keys go on working for the editor: Space plays, it does not press the button again
    <div className={`app${covered ? ' covered' : ''}`} onClickCapture={releaseMouseFocus} style={{ '--covered-note': JSON.stringify(t('coveredNote', language)) }}>
      <TitleBar />
      {recoveries.length > 0 && <RecoveryPrompt key={recoveries.length} recoveries={recoveries} onResolve={resolveRecoveries} onLater={() => setRecoveries([])} />}
      {damaged.length > 0 && !recoveries.length && <DamagedPrompt files={damaged} onDone={() => setDamaged([])} />}
      {importPrompt && <ImportPrompt prompt={importPrompt} addToast={addToast} />}
      {translatePrompt && <TranslatePrompt itemId={translatePrompt} addToast={addToast} />}
      {unsavedPrompt && <UnsavedPrompt {...unsavedPrompt} />}
      <div className="shell">
        <Rail onModels={() => setShowModels(true)} />
        <main className="page">
          <Header addToast={addToast} />
          {page === 'editor' && <EditorPage addToast={addToast} isDragging={isDragging} />}
          {Object.entries(TOOL_PAGES).map(([id, Page]) => (visited.has(id) || page === id) && (
            <div key={id} className="tool-page" hidden={page !== id}>
              <Page addToast={addToast} active={page === id} />
            </div>
          ))}
          <StatusBar />
        </main>
      </div>
      {showModels && <ModelsDialog addToast={addToast} onClose={() => setShowModels(false)} />}
      <UpdateNotice />
      <Toast toasts={toasts} />
    </div>
  );
}


// ─── Custom Titlebar ──────────────────────────────────────────────────────────

function TitleBar() {
  const language = useStore((s) => s.language);
  const videoPath = useStore((s) => s.videoPath);
  const projectPath = useStore((s) => s.projectPath);
  const dirty = useStore((s) => selectIsDirty(s));
  const covered = useStore((s) => s.covered);
  const name = projectPath ? projectName(projectPath) : t('untitledProject', language);

  // The taskbar shows the window title; frameless windows have no other place for it
  useEffect(() => {
    document.title = videoPath && !covered ? `${dirty ? '• ' : ''}${name} — KathSub` : 'KathSub';
  }, [videoPath, dirty, name, covered]);

  return (
    <div className="titlebar">
      <div className="titlebar-logo">
        <img src="./icon.png" alt="KathSub Logo" className="titlebar-app-icon" />
        <span className="logo-text">{t('appName', language)}</span>
        {videoPath ? (
          <span className="titlebar-project private" title={projectPath || ''}>
            — {name}
            {dirty && <span className="titlebar-dirty" title={t('unsavedChanges', language)}>•</span>}
          </span>
        ) : (
          <span className="logo-tagline">
            — {t('tagline', language)}
          </span>
        )}
      </div>
      <div className="titlebar-controls">
        <button className="titlebar-btn" id="btn-minimize" onClick={() => window.electron?.minimize()} title={t('minimize', language)} aria-label={t('minimize', language)}>
          <IconMinimize size={12} />
        </button>
        <button className="titlebar-btn" id="btn-maximize" onClick={() => window.electron?.maximize()} title={t('maximize', language)} aria-label={t('maximize', language)}>
          <IconMaximize size={11} />
        </button>
        <button className="titlebar-btn close" id="btn-close" onClick={() => window.electron?.close()} title={t('close', language)} aria-label={t('close', language)}>
          <IconClose size={12} />
        </button>
      </div>
    </div>
  );
}

// ─── Downloaded models ────────────────────────────────────────────────────────

function ModelsDialog({ addToast, onClose }) {
  const { language, job, setupBusy, setSetupBusy } = useFields('language', 'job', 'setupBusy', 'setSetupBusy');
  const { refresh } = useOllama();
  const [deleting, setDeleting] = useState(false);
  const boxRef = useRef(null);
  const onBusyChange = useCallback((busy) => { setDeleting(busy); setSetupBusy(busy); }, [setSetupBusy]);
  const close = () => { if (!deleting) onClose(); };
  useModalKeys(boxRef, close);
  return (
    <div className="modal-overlay" onClick={close}>
      <div ref={boxRef} className="modal modal-wide" id="models-modal" role="dialog" aria-modal="true" aria-labelledby="models-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="models-title">{t('cacheTitle', language)}</h2>
        <ModelCache
          uiLang={language}
          disabled={Boolean(job) || (setupBusy && !deleting)}
          addToast={addToast}
          onBusyChange={onBusyChange}
          onOllamaChanged={refresh}
        />
        <div className="modal-actions">
          <button className="btn btn-secondary" id="btn-models-close" data-default onClick={close} disabled={deleting}>{t('close', language)}</button>
        </div>
      </div>
    </div>
  );
}

// ─── "Save changes before …?" prompt ──────────────────────────────────────────
// Opened by utils/projectActions.js (confirmReplace) before a new video / project / restore replaces unsaved work.

// Keyboard for an in-app modal: focuses its safe default ([data-default]) on open, keeps Tab / Shift+Tab
// cycling inside it, pulls focus back if it escaped (a click on the backdrop, DevTools), and runs onEscape for
// Esc wherever the focus is. Listens on window in the capture phase so it sees keys before anything else.
// Only the topmost modal handles keys and focus (the "save changes?" prompt can open over the recovery prompt)
const modalStack = [];

// Closed with the keyboard, the focus goes back to what had it before; after a mouse click the keys are the editor's.
function useModalKeys(ref, onEscape) {
  const escRef = useRef(onEscape);
  escRef.current = onEscape;
  useEffect(() => {
    const before = document.activeElement;
    let byMouse = false;
    const onMouse = () => { byMouse = true; };
    modalStack.push(ref);
    const isTop = () => modalStack[modalStack.length - 1] === ref;
    ref.current?.querySelector('[data-default]')?.focus();
    const focusables = () => [...(ref.current?.querySelectorAll('button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])') || [])]
      .filter((el) => el.checkVisibility({ visibilityProperty: true })); // what cannot take the focus would stop Tab there
    const onKey = (e) => {
      const box = ref.current;
      byMouse = false;
      if (!box || !isTop()) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        escRef.current?.();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      e.preventDefault();
      if (!items.length) return;
      const i = items.indexOf(document.activeElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i < 0 || i === items.length - 1 ? 0 : i + 1);
      items[next].focus();
    };
    const onFocusIn = (e) => {
      const box = ref.current;
      if (box && isTop() && !box.contains(e.target)) (box.querySelector('[data-default]') || focusables()[0])?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onMouse, true);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onMouse, true);
      document.removeEventListener('focusin', onFocusIn);
      modalStack.splice(modalStack.indexOf(ref), 1);
      const under = modalStack[modalStack.length - 1]?.current;
      if (under) under.querySelector('[data-default]')?.focus();
      else if (!byMouse && before?.isConnected) before.focus();
    };
  }, [ref]);
}

// While the screen is covered a question still says what it is about, but by number and not by name
function CoveredNote() {
  const { covered, language } = useFields('covered', 'language');
  return covered && <p className="hint">{t('coveredNote', language)}</p>;
}

function UnsavedPrompt({ action, itemId }) {
  const { language, covered } = useFields('language', 'covered');
  const name = useStore((s) => {
    if (covered) return s.queue.length > 1 ? `Video ${s.queue.findIndex((it) => it.id === itemId) + 1}` : t('thisVideo', language);
    const doc = itemDoc(s, itemId);
    return `"${doc?.projectPath ? projectName(doc.projectPath) : doc?.videoName ?? ''}"`;
  });
  const boxRef = useRef(null);
  useModalKeys(boxRef, () => answerUnsaved('cancel'));
  return (
    <div className="modal-overlay" onClick={() => answerUnsaved('cancel')}>
      <div
        ref={boxRef}
        className="modal"
        id="unsaved-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="unsaved-title">
          {t('unsavedTitle', language).replace('{action}', () => t(action, language))}
        </h2>
        <p>{t('unsavedText', language).replace('{name}', () => name)}</p>
        <CoveredNote />
        <div className="modal-actions">
          {/* Cancel is the safe default: Enter / Space right after the prompt appears changes nothing */}
          <button className="btn btn-ghost" id="btn-unsaved-cancel" data-default onClick={() => answerUnsaved('cancel')}>
            {t('cancel', language)}
          </button>
          <button className="btn btn-secondary" id="btn-unsaved-discard" onClick={() => answerUnsaved('discard')}>
            {t('unsavedDiscard', language)}
          </button>
          <button className="btn btn-primary" id="btn-unsaved-save" onClick={() => answerUnsaved('save')}>
            {t('unsavedSave', language)}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── "The timeline already has subtitles" ─────────────────────────────────────
// Opened by utils/subtitleImport.js. The lines go to the video they were picked for, whichever is on screen.

function ImportPrompt({ prompt, addToast }) {
  const { language, covered } = useFields('language', 'covered');
  const lines = useStore((s) => itemDoc(s, prompt.itemId)?.subtitles.length ?? 0);
  const boxRef = useRef(null);
  const close = () => useStore.getState().setImportPrompt(null);
  const apply = (mode) => { close(); applyImport(prompt, mode, addToast); };
  useModalKeys(boxRef, close);
  return (
    <div className="modal-overlay" onClick={close}>
      <div ref={boxRef} className="modal" id="import-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="import-confirm-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="import-confirm-title">{t('importConfirmTitle', language)}</h2>
        <p>
          {t('importConfirmText', language)
            // Replacer functions: a file name with "$&" or "$'" must be shown literally (REV-06)
            .replace('{current}', () => lines)
            .replace('{count}', () => prompt.parsed.subs.length)
            .replace('{file}', () => (covered ? t('thisFile', language) : `"${prompt.parsed.fileName}"`))}
        </p>
        <CoveredNote />
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" id="btn-import-cancel" onClick={close}>{t('cancel', language)}</button>
          <button type="button" className="btn btn-secondary" id="btn-import-merge" onClick={() => apply('merge')}>{t('importMerge', language)}</button>
          <button type="button" className="btn btn-primary" id="btn-import-replace" data-default onClick={() => apply('replace')}>{t('importReplace', language)}</button>
        </div>
      </div>
    </div>
  );
}

// ─── "Translate this video again?" ────────────────────────────────────────────
// Opened by translateNow (utils/pipeline.js) when the translation has lines the user wrote or corrected.

function TranslatePrompt({ itemId, addToast }) {
  const language = useStore((s) => s.language);
  const boxRef = useRef(null);
  const close = () => useStore.getState().setTranslatePrompt(null);
  useModalKeys(boxRef, close);
  return (
    <div className="modal-overlay" onClick={close}>
      <div ref={boxRef} className="modal" id="translate-modal" role="dialog" aria-modal="true" aria-labelledby="translate-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="translate-title">{t('translateAgainTitle', language)}</h2>
        <p>{t('translateAgainText', language)}</p>
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" id="btn-translate-cancel" data-default onClick={close}>{t('cancel', language)}</button>
          <button type="button" className="btn btn-primary" id="btn-translate-again" onClick={() => { close(); translateNow(itemId, addToast, { sure: true }); }}>{t('translateAgain', language)}</button>
        </div>
      </div>
    </div>
  );
}

// ─── Autosave recovery prompt ─────────────────────────────────────────────────

// dd/MM/yyyy HH:mm in local time (toLocaleString puts the time first in vi-VN)
function savedAtText({ savedAt }) {
  const at = new Date(savedAt ?? NaN);
  const pad = (n) => String(n).padStart(2, '0');
  return isNaN(at) ? '—' : `${pad(at.getDate())}/${pad(at.getMonth() + 1)}/${at.getFullYear()} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

const DAMAGED_PREF = 'damagedRecoveries'; // ids of recovery files that cannot be opened and that the user wants to keep

// Work of an earlier session in a file with a value of the wrong kind. Asked once: the file stays, or it goes for good
function DamagedPrompt({ files, onDone }) {
  const language = useStore((s) => s.language);
  const boxRef = useRef(null);
  const keep = () => {
    savePref(DAMAGED_PREF, [...loadPref(DAMAGED_PREF, []), ...files.map((r) => r.id)]);
    onDone();
  };
  const discard = () => discardRecoveries(files).then(onDone);
  useModalKeys(boxRef, keep);
  return (
    <div className="modal-overlay">
      <div ref={boxRef} className="modal" id="damaged-modal" role="dialog" aria-modal="true" aria-labelledby="damaged-title">
        <h2 id="damaged-title">{t('damagedTitle', language)}</h2>
        <p>{t('damagedText', language)}</p>
        {files.map((r) => <p key={r.id} className="mc-path">{r.path} ({r.detail})</p>)}
        <div className="modal-actions">
          <button type="button" className="btn btn-danger" id="btn-damaged-discard" onClick={discard}>{t('damagedDiscard', language)}</button>
          <button type="button" className="btn btn-primary" id="btn-damaged-keep" data-default onClick={keep}>{t('damagedKeep', language)}</button>
        </div>
      </div>
    </div>
  );
}

const OLDER_PREF = 'olderRecoveries'; // ids of recovery files a newer version of the same video was chosen over
const sameVideo = (a, b) => Boolean(a.project.videoPath && b.project.videoPath) && samePath(a.project.videoPath, b.project.videoPath);

// recoveries: oldest first. One question for all of them; the newest work is at the top of the list.
function RecoveryPrompt({ recoveries, onResolve, onLater }) {
  const { language, covered } = useFields('language', 'covered');
  const tr = (key, n) => t(key, language).replaceAll('{n}', () => n);
  const list = [...recoveries].reverse();
  // Only one version of a video fits in the queue: of several the newest is ticked, an older one never by itself
  const hasNewer = (r) => list.slice(0, list.indexOf(r)).some((x) => sameVideo(x, r));
  const older = (r) => r.older || hasNewer(r);
  const [picked, setPicked] = useState(() => new Set(list.filter((r) => !older(r))));
  const videos = list.filter((r) => !hasNewer(r)).length;
  const [confirming, setConfirming] = useState(false); // "Discard" was pressed
  const [working, setWorking] = useState(false);
  const boxRef = useRef(null);
  // Esc: back, or later. The files stay until they are restored or discarded
  useModalKeys(boxRef, () => { if (confirming) setConfirming(false); else if (!working) onLater(); });
  useEffect(() => { boxRef.current?.querySelector('[data-default]')?.focus(); }, [confirming]);

  // Restore may open the video picker; a second click meanwhile would open another
  const resolve = async (chosen, restore) => {
    if (working) return;
    setWorking(true);
    try {
      await onResolve(chosen, restore);
    } finally {
      setWorking(false);
    }
  };
  const nameOf = (r) => (covered ? `Video ${list.indexOf(r) + 1}` : r.project.videoPath?.split(/[\\/]/).pop() ?? '—');
  const pathOf = (r) => (covered ? undefined : r.project.videoPath ?? undefined);
  const countsOf = ({ project }) => t('recoverCounts', language)
    .replace('{subs}', () => project.subtitles.length)
    .replace('{ovs}', () => project.overlays.length);
  const toggle = (r, on) => setPicked((now) => {
    const others = [...now].filter((x) => x !== r && !sameVideo(x, r));
    return new Set(on ? [...others, r] : others);
  });
  const single = list.length === 1;
  const onlyOlder = list.every(older); // then "Later" is the answer Enter gives

  const modal = (titleText, body, buttons) => (
    <div className="modal-overlay">
      <div ref={boxRef} className="modal" id="recover-modal" role="dialog" aria-modal="true" aria-labelledby="recover-title">
        <h2 id="recover-title">{titleText}</h2>
        {body}
        <CoveredNote />
        <div className="modal-actions">{buttons}</div>
      </div>
    </div>
  );

  if (confirming) {
    return modal(tr('recoverConfirmTitle', videos), <p>{tr('recoverConfirmText', videos)}</p>, (
      <>
        <button className="btn btn-secondary" id="btn-recover-back" data-default onClick={() => setConfirming(false)} disabled={working}>{tr('recoverBack')}</button>
        <button className="btn btn-danger" id="btn-recover-confirm" onClick={() => resolve(list, false)} disabled={working}>{tr('recoverConfirm', videos)}</button>
      </>
    ));
  }
  return modal(single ? tr('recoverTitle') : tr('recoverTitleMany', videos), single ? (
    <>
      <p>{tr(onlyOlder ? 'recoverTextOlder' : 'recoverText')}</p>
      <dl className="recover-details">
        <dt>{tr('recoverVideo')}</dt>
        <dd title={pathOf(list[0])}>{nameOf(list[0])}</dd>
        <dt>{tr('subtitles')}</dt>
        <dd>{countsOf(list[0])}</dd>
        <dt>{tr('recoverSavedAt')}</dt>
        <dd>{savedAtText(list[0].project)}{onlyOlder && ` · ${tr('recoverOlder')}`}</dd>
      </dl>
    </>
  ) : (
    <>
      <p>{tr('recoverTextMany')}</p>
      <div className="recover-list" id="recover-list">
        {list.map((r) => (
          <Check key={r.id} title={pathOf(r)} checked={picked.has(r)} onChange={(on) => toggle(r, on)} disabled={working}
            label={<>{nameOf(r)}<small>{countsOf(r)} · {savedAtText(r.project)}{older(r) && ` · ${tr('recoverOlder')}`}</small></>} />
        ))}
      </div>
    </>
  ), (
    <>
      <button className="btn btn-ghost" id="btn-recover-discard" onClick={() => setConfirming(true)} disabled={working}>
        {tr(single ? 'recoverDiscard' : 'recoverDiscardAll')}
      </button>
      <button className={`btn ${onlyOlder ? 'btn-primary' : 'btn-secondary'}`} id="btn-recover-later" data-default={onlyOlder || undefined} onClick={onLater} disabled={working}>
        {tr('recoverLater')}
      </button>
      <button className={`btn ${onlyOlder ? 'btn-secondary' : 'btn-primary'}`} id="btn-recover-restore" data-default={!onlyOlder || undefined} onClick={() => resolve(recoveries.filter((r) => single || picked.has(r)), true)} disabled={working || (!single && !picked.size)}>
        {single ? tr('recoverRestore') : picked.size === videos ? tr('recoverAll') : tr('recoverSome', picked.size)}
      </button>
    </>
  ));
}
