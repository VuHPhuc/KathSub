// Save / open .kathsub projects and restore the autosave. Shared by the toolbar buttons and the Ctrl+S / Ctrl+O
// shortcuts in App.jsx. Dialogs, file I/O and validation happen in main (electron/services/projectFile.js).

import useStore, { selectIsDirty } from '../store/subtitleStore';
import { t, errorMessage } from '../locales';

export const PROJECT_EXT = 'kathsub';

// One dialog at a time: a held Ctrl+S or a double click must not stack save dialogs
let busy = false;

async function exclusive(fn) {
  if (busy) return false;
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}

const baseName = (p) => (p ? p.split(/[\\/]/).pop() : '');

export const projectName = (projectPath) => baseName(projectPath).replace(new RegExp(`\\.${PROJECT_EXT}$`, 'i'), '');

const currentDoc = () => {
  const { videoPath, subtitles, overlays } = useStore.getState();
  return { videoPath, subtitles, overlays };
};

// saveAs, or no project file yet → main shows the save dialog; otherwise writes straight to projectPath.
// Returns true only when the current document is now saved.
async function doSave(saveAs, addToast) {
  const { videoPath, projectPath, language, docGeneration } = useStore.getState();
  if (!window.electron?.saveProject) return false;
  if (!videoPath) {
    addToast(t('projectNeedVideo', language), 'warning');
    return false;
  }
  try {
    const doc = currentDoc();
    const res = await window.electron.saveProject({ doc, filePath: projectPath, saveAs, lang: language });
    if (!res || res.canceled) return false;
    if (!res.success) {
      addToast(`${t('projectSaveFailed', language)} ${errorMessage(res, language)}`, 'error');
      return false;
    }
    addToast(`${t('projectSaved', language)} ${baseName(res.filePath)}`, 'success');
    // Another video / project was loaded while the file was written: the file holds the old document,
    // the one on screen stays unsaved and keeps its own (empty) project path
    return useStore.getState().markSaved(res.filePath, doc, docGeneration);
  } catch (err) {
    console.error('saveProject error:', err);
    addToast(`${t('projectSaveFailed', language)} ${err.message}`, 'error');
    return false;
  }
}

export const saveProject = ({ saveAs = false } = {}, addToast) => exclusive(() => doSave(saveAs, addToast));

// What the debounced / on-close autosave should do with autosave.kathsub for state s:
// 'skip' (leave the file as it is), 'clear' (delete it), or 'write' (replace it with the current document).
// autosave.kathsub only holds this session's work: earlier sessions' work was moved to recovery files at
// start-up (main.js recovery-list), which nothing here can overwrite or delete.
export function autosaveDecision(s) {
  if (!s.videoPath) return 'skip';
  if (!selectIsDirty(s)) return 'clear'; // saved, or undone back to the saved state: nothing to recover
  if (s.subtitles.length === 0 && s.overlays.length === 0) return 'clear'; // an older, fuller autosave would mislead
  return 'write';
}

// ── "Save changes before …?" ─────────────────────────────────────────────────
// Rendered by UnsavedPrompt in App.jsx from store.unsavedPrompt; the answer comes back through answerUnsaved.
let unsavedResolve = null;

export function answerUnsaved(choice) {
  const resolve = unsavedResolve;
  unsavedResolve = null;
  useStore.getState().setUnsavedPrompt(null);
  resolve?.(choice);
}

// Before anything replaces the document. action: locale key naming what is about to happen.
// → true to go on (saved, or the user chose not to save), false to stop (cancelled, or the save did not happen).
async function confirmReplace(action, addToast) {
  if (!selectIsDirty(useStore.getState())) return true;
  const choice = await new Promise((resolve) => {
    unsavedResolve = resolve;
    useStore.getState().setUnsavedPrompt({ action });
  });
  if (choice === 'save') return doSave(false, addToast);
  return choice === 'discard';
}

// Open video button, drop zone, drag & drop. filePath given (drop) or picked here with the open-video dialog.
export const openVideo = (addToast, filePath = null) => exclusive(async () => {
  const { language } = useStore.getState();
  try {
    const picked = filePath || await window.electron.openVideo();
    if (!picked) return false;
    if (!(await confirmReplace('unsavedActionOpenVideo', addToast))) return false;
    useStore.getState().setVideo(picked);
    return true;
  } catch (err) {
    console.error('openVideo error:', err);
    addToast(`${t('openVideoFailed', language)} ${err.message}`, 'error');
    return false;
  }
});

// res: { project, videoExists } from main. A video that was moved or deleted is picked again with the
// normal open-video dialog; cancelling it, or cancelling the "save changes?" prompt, leaves the current
// work untouched.
async function loadProjectData(res, { projectPath, clean, action }, addToast) {
  const { language } = useStore.getState();
  const { project } = res;
  if (!(await confirmReplace(action, addToast))) return false;
  let videoPath = project.videoPath;
  if (!res.videoExists) {
    addToast(
      project.videoPath ? `${t('projectVideoMissing', language)} ${project.videoPath}` : t('projectNoVideo', language),
      'warning'
    );
    videoPath = await window.electron.openVideo();
    if (!videoPath) {
      addToast(t('projectOpenCanceled', language), 'info');
      return false;
    }
  }
  useStore.getState().loadDocument({
    videoPath,
    subtitles: project.subtitles,
    overlays: project.overlays,
    projectPath,
    clean,
    savedVideoPath: project.videoPath, // a re-picked video counts as an unsaved change
  });
  return true;
}

export const openProject = (addToast) => exclusive(async () => {
  const { language, isProcessing } = useStore.getState();
  if (!window.electron?.openProject) return false;
  // A running transcription / translation would write its result into the newly opened project
  if (isProcessing) {
    addToast(t('projectBusyJob', language), 'warning');
    return false;
  }
  try {
    const res = await window.electron.openProject();
    if (!res || res.canceled) return false;
    if (!res.success) {
      addToast(`${t('projectOpenFailed', language)} ${errorMessage(res, language)}`, 'error');
      return false;
    }
    const ok = await loadProjectData(res, { projectPath: res.filePath, clean: true, action: 'unsavedActionOpenProject' }, addToast);
    if (ok) addToast(`${t('projectOpened', language)} ${baseName(res.filePath)}`, 'success');
    return ok;
  } catch (err) {
    console.error('openProject error:', err);
    addToast(`${t('projectOpenFailed', language)} ${err.message}`, 'error');
    return false;
  }
});

// Restore a recovery file (res from recoveryList). Restored work is in no project file yet; from now on it is
// autosaved like any other work, so its recovery file is deleted. → true when it was loaded; false (cancelled
// video pick / "save changes?" prompt) leaves the recovery file as it is, offered again at the next start.
export const restoreAutosave = (res, addToast) => exclusive(async () => {
  const ok = await loadProjectData(res, { projectPath: null, clean: false, action: 'unsavedActionRestore' }, addToast);
  if (ok) {
    // Into this session's autosave first, so a crash right now still has a copy
    const w = await window.electron.autosaveWrite(currentDoc()).catch(() => null);
    if (w?.success) await window.electron.recoveryDelete(res.id).catch(() => {});
    addToast(t('recoverDone', useStore.getState().language), 'success');
  }
  return ok;
});

// "Discard" on a recovery prompt: the only other way a recovery file is deleted
export const discardRecovery = (res) => window.electron.recoveryDelete(res.id).catch(() => {});
