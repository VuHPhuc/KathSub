// Crash recovery for the whole queue. The open document goes to autosave.kathsub, unsaved work of the other items to
// one parked file each (electron/main.js). Debounced: a drag or a typing run writes once, about 3 s after it stops.

import useStore, { projectDoc, sameConfig } from '../store/subtitleStore';
import { autosaveDecision, exclusive, loadProjectData } from './projectActions';
import { t } from '../locales';

let timer = null;
const parked = new Map(); // item id → the document last written to its parked file

// Writes all unsaved work now. → whether everything is on the disk
async function flush() {
  clearTimeout(timer);
  timer = null;
  const s = useStore.getState();
  let safe = true;
  const written = (res) => {
    if (res?.success) return true;
    console.warn('autosave failed:', res?.error || res?.code);
    safe = false;
    return false;
  };
  try {
    // Parked work first: the open document's write below replaces the file that may still hold it
    const keep = new Set();
    for (const it of s.queue) {
      if (!it.parked || autosaveDecision(s, it.id) !== 'write') continue;
      keep.add(it.id);
      const last = parked.get(it.id);
      const doc = projectDoc(s, it.id);
      if (last?.subtitles === doc.subtitles && last.overlays === doc.overlays && last.picture === doc.picture && sameConfig(last.config, doc.config)) continue;
      if (written(await window.electron.autosavePark(it.id, doc))) parked.set(it.id, doc);
    }
    const action = autosaveDecision(s);
    if (action === 'write') written(await window.electron.autosaveWrite(projectDoc(s, s.activeItemId)));
    else if (action === 'clear' || !s.videoPath) await window.electron.autosaveClear();
    // Opened again (now in autosave.kathsub), saved, or removed from the queue
    for (const id of [...parked.keys()]) {
      if (keep.has(id)) continue;
      parked.delete(id);
      await window.electron.autosaveUnpark(id);
    }
    return safe;
  } catch (err) {
    console.warn('autosave failed:', err);
    return false;
  }
}

// Recovery files (from recoveryList) → the queue, one item each. Restored work is in no project file yet; from now on it
// is autosaved like any other work, and only once that is written are its recovery files deleted.
// → the ones restored. One left out (cancelled video pick or "save changes?" prompt) keeps its file for the next start.
export const restoreRecoveries = (list, addToast) => exclusive(async () => {
  const restored = [];
  let first = null;
  for (const res of list) {
    const id = await loadProjectData(res, { projectPath: null, clean: false, action: 'unsavedActionRestore' }, addToast);
    if (!id) continue;
    restored.push(res);
    first ??= id;
  }
  if (!restored.length) return restored;
  const { activateItem, language } = useStore.getState();
  activateItem(first);
  if (await flush()) await discardRecoveries(restored);
  addToast(t('recoverDone', language).replace('{n}', () => restored.length), 'success');
  return restored;
});

// "Discard" on the recovery prompt: the only other way a recovery file is deleted
export const discardRecoveries = (list) => Promise.all(list.map((res) => window.electron.recoveryDelete(res.id).catch(() => {})));

export function startAutosave() {
  const unsub = useStore.subscribe((s, prev) => {
    if (s.subtitles === prev.subtitles && s.overlays === prev.overlays && s.picture === prev.picture && s.videoPath === prev.videoPath
      && s.savedDoc === prev.savedDoc && s.autosaveNudge === prev.autosaveNudge && s.queue === prev.queue) return;
    // Other queue changes (status, thumbnails, progress) are not work to save and must not keep pushing the timer back
    if (s.subtitles === prev.subtitles && s.savedDoc === prev.savedDoc && s.overlays === prev.overlays && s.picture === prev.picture
      && s.autosaveNudge === prev.autosaveNudge && s.videoPath === prev.videoPath
      && s.queue.length === prev.queue.length
      && s.queue.every((it, i) => it.parked === prev.queue[i].parked && it.config === prev.queue[i].config)) return;
    clearTimeout(timer);
    timer = setTimeout(flush, 3000);
  });
  // Window closing: main waits (up to a timeout) for this, so the last seconds of work are not lost
  const unsubClose = window.electron.on('app-closing', () => {
    flush().finally(() => window.electron.closeFlushDone());
  });
  return () => { unsub(); unsubClose(); clearTimeout(timer); };
}
