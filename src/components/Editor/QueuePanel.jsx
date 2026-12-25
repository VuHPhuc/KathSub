import React, { useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import useStore, { itemDoc, selectIsDirty, useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { clock } from '../common/ui';
import { IconFilm, IconPlus, IconTrash, IconFolder } from '../Icons/StudioIcons';
import { openVideos, removeFromQueue } from '../../utils/projectActions';

// Duration and a still picture of each video, once per item. A few at a time: every one of them starts ffmpeg.
const READERS = 3;
const asked = new Set();
let reading = 0;

async function readInfo({ id, videoPath }) {
  const { patchItem, language } = useStore.getState();
  const info = await window.electron.mediaInfo(videoPath);
  patchItem(id, { info });
  if (!info.success) return patchItem(id, { status: 'error', error: t('videoUnreadable', language) });
  const [thumb] = await window.electron.mediaThumbs({ filePath: videoPath, times: [Math.min(3, info.duration / 3)], width: 120 });
  return patchItem(id, { thumb });
}

function readWaiting() {
  while (reading < READERS) {
    const next = useStore.getState().queue.find((it) => !it.info && !asked.has(it.id));
    if (!next) return;
    asked.add(next.id);
    reading++;
    readInfo(next).catch((err) => console.warn('media-info:', err)).finally(() => { reading--; readWaiting(); });
  }
}

// Videos waiting, being processed and done. A click opens one in the editor; each keeps its own subtitles and undo.
export default function QueuePanel({ addToast }) {
  const { queue, activeItemId, activateItem, job, language, covered } = useFields('queue', 'activeItemId', 'activateItem', 'job', 'language', 'covered');
  const lineCounts = useStore(useShallow((s) => s.queue.map((it) => itemDoc(s, it.id).subtitles.length)));
  const unsaved = useStore(useShallow((s) => s.queue.map((it) => selectIsDirty(s, it.id))));
  const tr = (k) => t(k, language);

  useEffect(readWaiting, [queue]);

  return (
    <section className="queue" id="queue">
      <div className="queue-head">
        <span className="card-title">{tr('cardQueue')}{queue.length > 0 && ` (${queue.length})`}</span>
        {queue.length > 1 && (
          <button type="button" className="link-btn" id="btn-clear-queue" onClick={() => removeFromQueue(queue.map((it) => it.id), addToast)} disabled={Boolean(job)}>
            {tr('clearAll')}
          </button>
        )}
        <button type="button" className="btn btn-secondary" id="tb-open-video" onClick={() => openVideos(addToast)}>
          <IconPlus size={13} /> {tr('addVideo')}
        </button>
      </div>
      <div className="queue-list">
        {queue.length === 0 && <div className="hint queue-empty">{tr('queueEmpty')}</div>}
        {queue.map((it, i) => {
          const lines = lineCounts[i];
          const output = it.outputs[0];
          const open = (e) => {
            if (e.target !== e.currentTarget || (e.code !== 'Enter' && e.code !== 'Space')) return;
            e.preventDefault(); // Space would scroll the list
            activateItem(it.id);
          };
          return (
            <div
              key={it.id}
              className={`queue-item${it.id === activeItemId ? ' active' : ''}`}
              role="button"
              tabIndex={0}
              aria-current={it.id === activeItemId}
              onClick={() => activateItem(it.id)}
              onKeyDown={open}
              title={covered ? undefined : it.error || it.videoPath}
            >
              <span className="queue-thumb">{it.thumb ? <img src={it.thumb} alt="" /> : <IconFilm size={16} />}</span>
              <span className="queue-info">
                <span className="queue-name private">{it.name}{unsaved[i] && <i className="queue-dirty" title={tr('unsavedChanges')}>•</i>}</span>
                <span className="queue-meta">
                  <span className={`chip chip-${it.status}`}>{tr(`status_${it.status}`)}</span>
                  {it.info?.success && clock(it.info.duration)}
                  {lines > 0 && ` · ${tr('lineCount').replace('{n}', () => lines)}`}
                </span>
              </span>
              {output && (
                <button type="button" className="icon-btn small" title={tr('showOutput')} aria-label={tr('showOutput')} onClick={(e) => { e.stopPropagation(); window.electron.showInFolder(output); }}>
                  <IconFolder size={14} />
                </button>
              )}
              <button
                type="button" className="icon-btn small danger" title={tr('removeFromQueue')} aria-label={tr('removeFromQueue')}
                onClick={(e) => { e.stopPropagation(); removeFromQueue([it.id], addToast); }} disabled={job?.itemId === it.id}
              >
                <IconTrash size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
