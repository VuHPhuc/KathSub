// Save / open .kathsub projects and restore the autosave. Shared by the buttons in Header.jsx and the Ctrl+S / Ctrl+O
// shortcuts in App.jsx. Dialogs, file I/O and validation happen in main (electron/services/projectFile.js).

import { isPlain } from './picture';
import useStore, { selectIsDirty, itemDoc, projectDoc, samePath } from '../store/subtitleStore';
import { isTextField } from '../components/common/keys';
import { t, errorMessage } from '../locales';

export const PROJECT_EXT = 'kathsub';

// One dialog at a time: a held Ctrl+S or a double click must not stack save dialogs. → what fn returns, false when busy
let busy = false;

export async function exclusive(fn) {
  if (busy) return false;
  busy = true;
  try {
    return await fn();
  } finally {
    busy = false;
  }
}

// A dialog of the app or of Windows, or a menu, is open, or the user is typing or dragging a line: the video on screen
// must stay the same
export const userBusy = () => busy || Boolean(useStore.getState().history.gesture) || isTextField(document.activeElement)
  || Boolean(document.querySelector('[aria-modal="true"], .menu-list'));

const baseName = (p) => (p ? p.split(/[\\/]/).pop() : '');

export const projectName = (projectPath) => baseName(projectPath).replace(new RegExp(`\\.${PROJECT_EXT}$`, 'i'), '');

// Saves the document of queue item `id`, on screen or not. saveAs, or no project file yet → main shows the save dialog;
// otherwise writes straight to its project file. Returns true only when that document is now saved.
async function doSave(id, saveAs, addToast) {
  const s = useStore.getState();
  const { language } = s;
  if (!window.electron?.saveProject) return false;
  const target = itemDoc(s, id);
  if (!target?.videoPath) {
    addToast(t('projectNeedVideo', language), 'warning');
    return false;
  }
  try {
    const doc = projectDoc(s, id);
    const res = await window.electron.saveProject({ doc, filePath: target.projectPath, saveAs });
    if (!res || res.canceled) return false;
    if (!res.success) {
      addToast(`${t('projectSaveFailed', language)} ${errorMessage(res, language)}`, 'error');
      return false;
    }
    addToast(`${t('projectSaved', language)} ${baseName(res.filePath)}`, 'success');
    // The user may have opened another queue item while the file was written: the document that was sent is
    // marked as saved, wherever it is now
    return useStore.getState().markSaved(res.filePath, doc, target.docGeneration);
  } catch (err) {
    console.error('saveProject error:', err);
    addToast(`${t('projectSaveFailed', language)} ${err.message}`, 'error');
    return false;
  }
}

export const saveProject = ({ saveAs = false } = {}, addToast) =>
  exclusive(() => doSave(useStore.getState().activeItemId, saveAs, addToast));

// What the debounced / on-close autosave should do with the file of queue item `id` (autosave.kathsub for the open one):
// 'skip' (leave the file as it is), 'clear' (delete it), or 'write' (replace it with the document).
// autosave.kathsub only holds this session's work: earlier sessions' work was moved to recovery files at
// start-up (main.js recovery-list), which nothing here can overwrite or delete.
export function autosaveDecision(s, id = s.activeItemId) {
  const doc = itemDoc(s, id);
  if (!doc?.videoPath) return 'skip';
  if (!selectIsDirty(s, id)) return 'clear'; // saved, or undone back to the saved state: nothing to recover
  if (doc.subtitles.length === 0 && doc.overlays.length === 0 && isPlain(doc.picture) && doc.picture.speed === 1) return 'clear'; // an older, fuller autosave would mislead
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

// Before the document of queue item `id` is replaced or removed. action: locale key naming what is about to happen.
// → true to go on (saved, or the user chose not to save), false to stop (cancelled, or the save did not happen).
async function confirmReplace(id, action, addToast) {
  if (!selectIsDirty(useStore.getState(), id)) return true;
  const choice = await new Promise((resolve) => {
    unsavedResolve = resolve;
    useStore.getState().setUnsavedPrompt({ action, itemId: id });
  });
  if (choice === 'save') return doSave(id, false, addToast);
  return choice === 'discard';
}

// Add videos to the queue: picked here, or dropped (utils/subtitleImport.js). Nothing is replaced, so nothing is asked.
export const openVideos = (addToast, paths = null) => exclusive(async () => {
  const { language } = useStore.getState();
  try {
    const videos = paths || await window.electron.pickVideos() || [];
    if (!videos.length) return false;
    useStore.getState().addToQueue(videos);
    return true;
  } catch (err) {
    console.error('openVideos error:', err);
    addToast(`${t('openVideoFailed', language)} ${err.message}`, 'error');
    return false;
  }
});


// Take items out of the queue. Each one with unsaved work is opened first, so the user sees what is being asked.
export const removeFromQueue = (ids, addToast) => exclusive(async () => {
  // Asked again after the questions: the queue may have reached one of the videos meanwhile
  const removable = (list) => {
    const { job, language } = useStore.getState();
    const free = list.filter((id) => id !== job?.itemId);
    if (free.length < list.length) addToast(t('queueItemBusy', language), 'warning');
    return free;
  };
  const asked = removable(ids);
  for (const id of asked) {
    if (!selectIsDirty(useStore.getState(), id)) continue;
    useStore.getState().activateItem(id);
    if (!(await confirmReplace(id, 'unsavedActionRemove', addToast))) return false;
  }
  const gone = removable(asked);
  if (gone.length) useStore.getState().removeItems(gone);
  return gone.length > 0;
});

// res: { project, videoExists } from main. A video that was moved or deleted is picked again with the
// normal open-video dialog; cancelling it, or cancelling the "save changes?" prompt, leaves the current
// work untouched. The project gets its own place in the queue, or replaces the item of the same video.
// → id of its queue item, or false
export async function loadProjectData(res, { projectPath, clean, action }, addToast) {
  const { language } = useStore.getState();
  const { project } = res;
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
  const same = useStore.getState().queue.find((it) => samePath(it.videoPath, videoPath));
  if (same) {
    // A running job would write its result into the newly opened project; it may also start while the question is open
    const running = () => {
      const busyNow = useStore.getState().job?.itemId === same.id;
      if (busyNow) addToast(t('projectBusyJob', language), 'warning');
      return busyNow;
    };
    if (running()) return false;
    useStore.getState().activateItem(same.id);
    if (!(await confirmReplace(same.id, action, addToast)) || running()) return false;
  }
  const id = useStore.getState().loadDocument({
    videoPath,
    subtitles: project.subtitles,
    overlays: project.overlays,
    picture: project.picture,
    config: project.config,
    projectPath,
    clean,
    savedVideoPath: project.videoPath, // a re-picked video counts as an unsaved change
  });
  useStore.getState().setPage('editor');
  return id;
}

export const openProject = (addToast) => exclusive(async () => {
  const { language } = useStore.getState();
  if (!window.electron?.openProject) return false;
  try {
    const res = await window.electron.openProject();
    if (!res || res.canceled) return false;
    if (!res.success) {
      addToast(`${t('projectOpenFailed', language)} ${errorMessage(res, language)}`, 'error');
      return false;
    }
    const ok = await loadProjectData(res, { projectPath: res.filePath, clean: true, action: 'unsavedActionOpenProject' }, addToast);
    if (ok) addToast(`${t('projectOpened', language)} ${baseName(res.filePath)}`, 'success');
    return Boolean(ok);
  } catch (err) {
    console.error('openProject error:', err);
    addToast(`${t('projectOpenFailed', language)} ${err.message}`, 'error');
    return false;
  }
});
