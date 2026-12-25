// Subtitle files → timeline lines: picked on the import card, the .srt beside a video, or dropped on the window.

import useStore, { itemDoc, trimOverlaps } from '../store/subtitleStore';
import { t, errorMessage } from '../locales';
import { parseSubtitles } from './subtitleParser';
import { exclusive, openVideos } from './projectActions';

const makeSubId = () => `sub_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

// res: what main's import-subtitle / sidecar-subtitle / read-subtitle return.
// → { subs, fileName, encoding, stats }; throws with a message in the UI language
function linesFromFile(res) {
  const { language, subtitleStyle } = useStore.getState();
  if (!res.success) throw new Error(errorMessage(res, language));
  const { cues, stats } = parseSubtitles(res.content, res.fileName);
  if (!cues.length) throw new Error(t('importNoCues', language));
  return {
    subs: cues.map((c) => ({ id: makeSubId(), startTime: c.start, endTime: c.end, text: c.text, ...subtitleStyle })),
    fileName: res.fileName,
    encoding: res.encoding,
    stats,
  };
}

function reportImport({ subs, fileName, encoding, stats }, duration, addToast) {
  const { language } = useStore.getState();
  let msg = `${t('importDone', language)} ${subs.length} — ${fileName}`;
  if (encoding && encoding !== 'utf-8') msg += ` (${t('importEncoding', language)} ${encoding})`;
  addToast(msg, 'success');
  const dropped = stats.dropped.empty + stats.dropped.badTime;
  if (dropped || stats.fixedTimes) {
    addToast(`${t('importSkipped', language)} ${dropped} · ${t('importFixed', language)} ${stats.fixedTimes}`, 'info');
  }
  const outside = duration > 0 ? subs.filter((s) => s.startTime >= duration).length : 0;
  if (outside) addToast(`${outside} ${t('importBeyondVideo', language)}`, 'warning');
}

// The lines go to the queue item that was open when the file was asked for, wherever it is by now; one undo step there.
// mode: 'replace' | 'merge'
export function applyImport({ itemId, parsed }, mode, addToast) {
  const { editItemSubtitles, patchItem } = useStore.getState();
  const added = new Set(parsed.subs); // lines the user let overlap stay as they are
  editItemSubtitles(itemId, (now) => trimOverlaps(mode === 'merge' ? [...now, ...parsed.subs] : parsed.subs, (s) => added.has(s)));
  patchItem(itemId, { lang: null, reviewed: false }); // no longer the lines recognition named a language for
  reportImport(parsed, itemDoc(useStore.getState(), itemId)?.videoDuration, addToast);
}

// getFile: () → what main returned for a subtitle file. A video that has lines already asks first (ImportPrompt in App.jsx).
export async function importInto(itemId, getFile, addToast) {
  const { language, job } = useStore.getState();
  if (job?.itemId === itemId) return addToast(t('jobBusy', language), 'warning');
  try {
    const res = await exclusive(getFile);
    if (!res || res.canceled) return undefined;
    const parsed = linesFromFile(res);
    const doc = itemDoc(useStore.getState(), itemId);
    if (doc?.subtitles.length) return useStore.getState().setImportPrompt({ itemId, parsed });
    return applyImport({ itemId, parsed }, 'replace', addToast);
  } catch (err) {
    return addToast(`${t('importFailed', language)} ${err.message}`, 'error');
  }
}

const VIDEO_RE = /\.(mp4|mkv|avi|mov|webm|flv|m4v|wmv|ts|mts|mpg|mpeg)$/i;
const SUBTITLE_RE = /\.(srt|vtt|ass|ssa)$/i;

// Files dropped on the editor: videos join the queue, a subtitle file goes to the open video (or the one dropped with it)
export async function openDropped(paths, addToast) {
  const say = (key) => addToast(t(key, useStore.getState().language), 'warning');
  const videos = paths.filter((p) => VIDEO_RE.test(p));
  const subtitles = paths.filter((p) => SUBTITLE_RE.test(p));
  if (videos.length + subtitles.length < paths.length) say('onlyVideos');
  if (videos.length) await openVideos(addToast, videos);
  if (!subtitles.length) return;
  const { activeItemId } = useStore.getState();
  if (!activeItemId) say('dropSubtitleNoVideo');
  else if (subtitles.length > 1 || videos.length > 1) say('dropSubtitleOne');
  else await importInto(activeItemId, () => window.electron.readSubtitle(subtitles[0]), addToast);
}
