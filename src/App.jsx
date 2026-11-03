import React, { useState, useEffect, useCallback, useRef } from 'react';
import useStore, { selectIsDirty } from './store/subtitleStore';
import { t } from './locales';
import {
  saveProject, openProject, openVideo, restoreAutosave, discardRecovery, answerUnsaved, autosaveDecision,
  projectName,
} from './utils/projectActions';
import Toolbar from './components/Toolbar/Toolbar';
import VideoPlayer from './components/VideoPlayer/VideoPlayer';
import SubtitlePanel from './components/SubtitlePanel/SubtitlePanel';
import Timeline from './components/Timeline/Timeline';
import AutoTranscribe from './components/AutoTranscribe/AutoTranscribe';
import Toast from './components/Toast/Toast';
import UpdateNotice from './components/UpdateNotice/UpdateNotice';
import {
  IconFilm,
  IconFolder,
  IconMinimize,
  IconMaximize,
  IconClose,
} from './components/Icons/StudioIcons';

export default function App() {
  const { videoPath, showAutoPanel } = useStore();
  const [toasts, setToasts]     = useState([]);
  const [isDragging, setIsDragging] = useState(false);

  const addToast = useCallback((message, type = 'info') => {
    // Unique even for several toasts in the same millisecond (used as the React key)
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  // ── Global drag & drop for video files ───────────────────────────────────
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

      const file = e.dataTransfer.files[0];
      if (!file) return;

      // Accept by extension (MIME type unreliable for drag from Windows Explorer)
      const name = file.name || '';
      const isVideo = /\.(mp4|mkv|avi|mov|webm|flv|m4v|wmv|ts|mts|mpg|mpeg)$/i.test(name)
                   || (file.type && file.type.startsWith('video/'));

      if (isVideo) {
        let filePath = '';
        if (window.electron && typeof window.electron.getPathForFile === 'function') {
          try {
            filePath = window.electron.getPathForFile(file);
          } catch (err) {
            console.error('getPathForFile error:', err);
          }
        }
        if (!filePath) {
          filePath = file.path || '';
        }

        if (filePath) {
          openVideo(addToast, filePath); // asks to save unsaved changes first
        } else {
          addToast('Không đọc được đường dẫn file. Hãy dùng nút "Mở video".', 'error');
        }
      } else {
        addToast('Chỉ hỗ trợ file video (MP4, MKV, AVI, MOV...)', 'error');
      }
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

  // Recovery files of earlier sessions, each waiting for "restore / discard", oldest first (autosave section)
  const [recoveries, setRecoveries] = useState([]);
  const recovery = recoveries[0] || null;
  const unsavedPrompt = useStore((s) => s.unsavedPrompt);
  const modalOpen = useRef(false);
  modalOpen.current = Boolean(recovery) || Boolean(unsavedPrompt);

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
        if (isTextEditing(e.target)) return;
        e.preventDefault();
        const { undo, redo } = useStore.getState();
        if (key === 'y' || e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [addToast]);

  // ── Autosave for crash recovery ──────────────────────────────────────────
  // At start-up main moves what the last session left in autosave.kathsub to a recovery file and lists every
  // recovery file. This session autosaves into autosave.kathsub from its first edit; recovery files are only
  // deleted by "Discard" or a successful restore, so an unanswered or cancelled one is offered again next start.
  useEffect(() => {
    if (!window.electron?.recoveryList) return;
    let alive = true;
    window.electron.recoveryList().then((list) => {
      if (alive && Array.isArray(list) && list.length) setRecoveries(list);
    }).catch((err) => console.error('recoveryList error:', err));
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!window.electron?.autosaveWrite) return;
    let timer = null;
    const flush = () => {
      clearTimeout(timer);
      timer = null;
      const s = useStore.getState();
      const action = autosaveDecision(s);
      if (action === 'clear') return window.electron.autosaveClear().catch(() => {});
      if (action !== 'write') return Promise.resolve();
      return window.electron.autosaveWrite({ videoPath: s.videoPath, subtitles: s.subtitles, overlays: s.overlays })
        .then((res) => { if (!res?.success) console.warn('autosave failed:', res?.error || res?.code); })
        .catch((err) => console.warn('autosave failed:', err));
    };
    // Debounced: a drag or typing run writes once, ~3 s after it stops
    const unsub = useStore.subscribe((s, prev) => {
      if (s.subtitles === prev.subtitles && s.overlays === prev.overlays && s.videoPath === prev.videoPath
        && s.savedDoc === prev.savedDoc && s.autosaveNudge === prev.autosaveNudge) return;
      clearTimeout(timer);
      timer = setTimeout(flush, 3000);
    });
    // Window closing: main waits (up to a timeout) for this, so the last seconds of work are not lost
    const unsubClose = window.electron.on('app-closing', () => {
      Promise.resolve(flush()).finally(() => window.electron.closeFlushDone());
    });
    return () => { unsub(); unsubClose(); clearTimeout(timer); };
  }, []);

  const resolveRecovery = async (restore) => {
    const res = recovery;
    if (restore) {
      // Cancelled (video picker or "save changes?" prompt): the recovery file stays as it is and is offered
      // again at the next start; the next recovery, if any, is offered now
      await restoreAutosave(res, addToast);
    } else {
      await discardRecovery(res);
    }
    setRecoveries((list) => list.filter((r) => r.id !== res.id));
  };

  return (
    <div className="app">
      <TitleBar />
      {recovery && (
        <RecoveryPrompt
          key={recovery.id}
          recovery={recovery}
          position={recoveries.length > 1 ? `1/${recoveries.length}` : ''}
          onResolve={resolveRecovery}
        />
      )}
      {unsavedPrompt && <UnsavedPrompt action={unsavedPrompt.action} />}
      <Toolbar addToast={addToast} />
      <div className="main-content">
        <div className="video-section">
          {videoPath ? (
            <>
              <VideoPlayer addToast={addToast} />
              <Timeline />
            </>
          ) : (
            <DropZone isDragging={isDragging} addToast={addToast} />
          )}
        </div>
        <SubtitlePanel addToast={addToast} />
      </div>
      {showAutoPanel && <AutoTranscribe addToast={addToast} />}
      <UpdateNotice />
      <Toast toasts={toasts} />
    </div>
  );
}

// ─── Keyboard helpers ─────────────────────────────────────────────────────────

// Ctrl+Z inside these goes to the field's own text undo. Sliders, checkboxes and colour pickers keep focus
// after use but have no text undo, so there the app's undo applies.
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number']);
function isTextEditing(el) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_INPUT_TYPES.has((el.getAttribute('type') || 'text').toLowerCase());
}

// ─── Custom Titlebar ──────────────────────────────────────────────────────────

function TitleBar() {
  const language = useStore((s) => s.language);
  const videoPath = useStore((s) => s.videoPath);
  const projectPath = useStore((s) => s.projectPath);
  const dirty = useStore(selectIsDirty);
  const name = projectPath ? projectName(projectPath) : t('untitledProject', language);

  // The taskbar shows the window title; frameless windows have no other place for it
  useEffect(() => {
    document.title = videoPath ? `${dirty ? '• ' : ''}${name} — KathSub` : 'KathSub';
  }, [videoPath, dirty, name]);

  return (
    <div className="titlebar">
      <div className="titlebar-logo">
        <img src="./icon.png" alt="KathSub Logo" className="titlebar-app-icon" />
        <span className="logo-text">{t('appName', language)}</span>
        {videoPath ? (
          <span className="titlebar-project" title={projectPath || ''}>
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
        <button className="titlebar-btn" id="btn-minimize" onClick={() => window.electron?.minimize()} title="Thu nhỏ">
          <IconMinimize size={12} />
        </button>
        <button className="titlebar-btn" id="btn-maximize" onClick={() => window.electron?.maximize()} title="Phóng to">
          <IconMaximize size={11} />
        </button>
        <button className="titlebar-btn close" id="btn-close" onClick={() => window.electron?.close()} title="Đóng">
          <IconClose size={12} />
        </button>
      </div>
    </div>
  );
}

// ─── Drop Zone ────────────────────────────────────────────────────────────────

function DropZone({ isDragging, addToast }) {
  const { language } = useStore();

  const handleOpenClick = async (e) => {
    e.stopPropagation();

    // Safety check — only available inside Electron
    if (!window.electron) {
      addToast('Electron API không khả dụng. Bạn đang chạy trong browser?', 'error');
      return;
    }

    await openVideo(addToast);
  };

  return (
    <div
      className={`dropzone${isDragging ? ' dragging' : ''}`}
      id="dropzone"
      onClick={handleOpenClick}
    >
      <div className="dropzone-icon">
        <IconFilm size={44} color="#3b82f6" />
      </div>
      <h2>{t('dragDropVideo', language)}</h2>
      <p>{t('supportedFormats', language)}</p>
      <button
        className="btn btn-primary"
        id="open-video-btn"
        style={{ marginTop: 8 }}
        onClick={handleOpenClick}
      >
        <IconFolder size={14} />
        <span>{t('openVideo', language)}</span>
      </button>

      {/* Debug indicator — visible only if window.electron is missing */}
      {!window.electron && (
        <p style={{ color: 'var(--danger)', fontSize: 12, marginTop: 8 }}>
          ⚠ window.electron không tồn tại — preload chưa load?
        </p>
      )}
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

function useModalKeys(ref, onEscape) {
  const escRef = useRef(onEscape);
  escRef.current = onEscape;
  useEffect(() => {
    modalStack.push(ref);
    const isTop = () => modalStack[modalStack.length - 1] === ref;
    ref.current?.querySelector('[data-default]')?.focus();
    const focusables = () => [...(ref.current?.querySelectorAll('button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])') || [])];
    const onKey = (e) => {
      const box = ref.current;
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
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocusIn);
      modalStack.splice(modalStack.indexOf(ref), 1);
      // Back to the modal underneath, if any
      modalStack[modalStack.length - 1]?.current?.querySelector('[data-default]')?.focus();
    };
  }, [ref]);
}

function UnsavedPrompt({ action }) {
  const language = useStore((s) => s.language);
  const projectPath = useStore((s) => s.projectPath);
  const name = projectPath ? projectName(projectPath) : t('untitledProject', language);
  const boxRef = useRef(null);
  useModalKeys(boxRef, () => answerUnsaved('cancel'));
  return (
    <div className="modal-overlay" onClick={() => answerUnsaved('cancel')}>
      <div
        ref={boxRef}
        className="modal recover-modal"
        id="unsaved-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="at-title" id="unsaved-title">
          {t('unsavedTitle', language).replace('{action}', () => t(action, language))}
        </div>
        <div className="import-confirm-text">
          {t('unsavedText', language).replace('{name}', () => name)}
        </div>
        <div className="at-footer">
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

// ─── Autosave recovery prompt ─────────────────────────────────────────────────

function RecoveryPrompt({ recovery, position, onResolve }) {
  const language = useStore((s) => s.language);
  const [working, setWorking] = useState(false);
  const boxRef = useRef(null);
  // No Esc action: "Discard" deletes the file, and closing without an answer would leave nothing to click
  useModalKeys(boxRef, null);
  const { project } = recovery;
  const videoName = project.videoPath ? project.videoPath.split(/[\\/]/).pop() : '—';
  const savedAt = project.savedAt ? new Date(project.savedAt) : null;
  // dd/MM/yyyy HH:mm in local time (toLocaleString puts the time first in vi-VN)
  const pad = (n) => String(n).padStart(2, '0');
  const savedAtText = savedAt && !isNaN(savedAt)
    ? `${pad(savedAt.getDate())}/${pad(savedAt.getMonth() + 1)}/${savedAt.getFullYear()} ${pad(savedAt.getHours())}:${pad(savedAt.getMinutes())}`
    : '—';

  // Restore may open the video picker; a second click meanwhile would open another
  const resolve = async (restore) => {
    if (working) return;
    setWorking(true);
    try {
      await onResolve(restore);
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div
        ref={boxRef}
        className="modal recover-modal"
        id="recover-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="recover-title"
      >
        <div className="at-title" id="recover-title">
          {t('recoverTitle', language)}{position ? ` (${position})` : ''}
        </div>
        <div className="import-confirm-text">{t('recoverText', language)}</div>
        <dl className="recover-details">
          <dt>{t('recoverVideo', language)}</dt>
          <dd title={project.videoPath || ''}>{videoName}</dd>
          <dt>{t('subtitles', language)}</dt>
          <dd>
            {t('recoverCounts', language)
              .replace('{subs}', () => project.subtitles.length)
              .replace('{ovs}', () => project.overlays.length)}
          </dd>
          <dt>{t('recoverSavedAt', language)}</dt>
          <dd>{savedAtText}</dd>
        </dl>
        <div className="at-footer">
          <button className="btn btn-ghost" id="btn-recover-discard" onClick={() => resolve(false)} disabled={working}>
            {t('recoverDiscard', language)}
          </button>
          <button className="btn btn-primary" id="btn-recover-restore" data-default onClick={() => resolve(true)} disabled={working}>
            {t('recoverRestore', language)}
          </button>
        </div>
      </div>
    </div>
  );
}
