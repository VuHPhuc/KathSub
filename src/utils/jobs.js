// The one job running in the app (main refuses a second), shared by every page: progress shows in the status bar
// whichever page is open, and Cancel stops it from there.

import useStore, { samePath } from '../store/subtitleStore';
import { t, errorMessage } from '../locales';

let cancelled = false; // read between steps: a cancel that lands between two IPC calls must stop the next one

const cancelError = () => Object.assign(new Error('cancelled'), { cancelled: true });

// Throws when the user cancelled or the step failed; otherwise returns the step's result
export function checked(res) {
  if (cancelled || res?.cancelled) throw cancelError();
  if (!res?.success) throw new Error(errorMessage(res, useStore.getState().language) || 'unknown error');
  return res;
}

export const throwIfCancelled = () => { if (cancelled) throw cancelError(); };

// work() runs with store.job set. → { success, value } | { success: false, cancelled } | { success: false, error }
export async function runJob({ kind, title, itemId = null }, work, addToast) {
  const { job, setJob, language } = useStore.getState();
  if (job) {
    addToast?.(t('jobBusy', language), 'warning');
    return { success: false, error: 'busy' };
  }
  cancelled = false;
  setJob({ kind, title, itemId, message: '', percent: 0, cancelling: false });
  try {
    return { success: true, value: await work() };
  } catch (err) {
    if (err.cancelled) {
      addToast?.(t('jobCancelled', language), 'info');
      return { success: false, cancelled: true };
    }
    console.error(`[job ${kind}]`, err);
    addToast?.(`${t('error', language)}: ${err.message}`, 'error');
    return { success: false, error: err.message };
  } finally {
    useStore.getState().setJob(null);
  }
}

// After a file was written to the output folder: main takes another folder when the chosen one cannot be written to, and
// the header shows the one really used. Told once, not for every video of the queue.
export async function showOutputDir(file, addToast) {
  const { outputDir: shown, setOutputDir, language } = useStore.getState();
  const wanted = await window.electron.outputDir();
  const used = file.replace(/[\\/][^\\/]*$/, '');
  setOutputDir(used);
  if (samePath(used, wanted) || samePath(used, shown)) return;
  addToast(t('outputFellBack', language).replace('{wanted}', () => wanted).replace('{used}', () => used), 'warning');
}

export const jobStep = (title, message = '') => useStore.getState().patchJob({ title, message, percent: 0, device: null });

export function cancelJob() {
  const { job, patchJob } = useStore.getState();
  if (!job || job.cancelling) return;
  cancelled = true;
  patchJob({ cancelling: true });
  window.electron.cancelJob().catch((err) => console.warn('cancelJob failed:', err));
}

// Progress of whatever main is running → store.job. Called once by App.
export function listenForProgress() {
  const onProgress = (p) => useStore.getState().patchJob({
    percent: Math.max(0, Math.min(100, Math.round(p.percent ?? 0))),
    ...(p.message ? { message: p.message } : {}),
    ...(p.device ? { device: p.device } : {}),
    ...(p.part != null ? { part: p.part } : {}),
  });
  const offs = ['transcribe-progress', 'job-progress'].map((channel) => window.electron.on(channel, onProgress));
  return () => offs.forEach((off) => off());
}
