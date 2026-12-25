import React from 'react';
import useStore, { activeItem, useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { FooterActions, Check } from '../common/ui';
import { IconPlus } from '../Icons/StudioIcons';
import VideoPlayer from '../VideoPlayer/VideoPlayer';
import Timeline from '../Timeline/Timeline';
import SubtitlePanel from '../SubtitlePanel/SubtitlePanel';
import RecogniseCard from './RecogniseCard';
import ImportCard from './ImportCard';
import DubCard from './DubCard';
import QueuePanel from './QueuePanel';
import ExportRow from './ExportRow';
import { openVideos } from '../../utils/projectActions';
import { processQueue, setupProblem } from '../../utils/pipeline';

// Subtitles and voice for a queue of videos: settings on the left, the open video in the middle, its lines on the
// right, and one Start for the whole queue at the bottom.
export default function EditorPage({ addToast, isDragging }) {
  const { videoPath, showInspector } = useFields('videoPath', 'showInspector');
  const unreadable = useStore((s) => activeItem(s)?.info?.success === false); // nothing to put on a timeline
  return (
    <div className="editor">
      <aside className="side-panel">
        <div className="side-scroll">
          <RecogniseCard addToast={addToast} />
          <ImportCard addToast={addToast} />
          <DubCard addToast={addToast} />
        </div>
        <QueuePanel addToast={addToast} />
      </aside>
      <div className="editor-center">
        {videoPath ? (
          <>
            <VideoPlayer />
            {!unreadable && <Timeline addToast={addToast} />}
            <ExportRow addToast={addToast} />
          </>
        ) : <DropZone isDragging={isDragging} addToast={addToast} />}
      </div>
      {showInspector && <SubtitlePanel addToast={addToast} />}
      <StartButtons addToast={addToast} />
    </div>
  );
}

function StartButtons({ addToast }) {
  const { queue, job, activeItemId, flow, setFlow, language, setupBusy } = useFields(
    'queue', 'job', 'activeItemId', 'flow', 'setFlow', 'language', 'setupBusy'
  );
  const tr = (k) => t(k, language);
  const readable = queue.filter((it) => it.info?.success !== false);
  const canRunOne = readable.some((it) => it.id === activeItemId);
  const waiting = readable.filter((it) => it.status === 'review');

  const start = (ids) => {
    const s = useStore.getState();
    const problem = setupProblem(s, ids, s.ollama);
    if (problem) return addToast(tr(problem), 'error');
    return processQueue(ids, addToast);
  };
  const locked = Boolean(job) || setupBusy;
  // While something waits for a check, "Continue" takes those on and leaves the untouched ones for the next start.
  // With everything done: all of it once more, for files that were deleted or a folder that was changed
  const todo = waiting.length ? waiting : readable.filter((it) => it.status !== 'done');
  const again = !todo.length && readable.length > 0;
  const main = (again ? readable : todo).map((it) => it.id);
  const label = again ? tr(main.length > 1 ? 'exportAllAgain' : 'exportAgain') : tr(waiting.length ? 'continueQueue' : 'startQueue');

  return (
    <FooterActions>
      <Check id="toggle-pause" label={tr('pauseToCheck')} title={tr('pauseToCheckHint')} checked={flow.pause} onChange={(pause) => setFlow({ pause })} disabled={locked} />
      {queue.length > 1 && (
        <button type="button" className="btn btn-secondary" id="btn-start-one" onClick={() => start([activeItemId])} disabled={locked || !canRunOne}>
          {tr('startOne')}
        </button>
      )}
      <button type="button" className="btn btn-primary btn-start" id="btn-start" onClick={() => start(main)} disabled={locked || !main.length}>
        {label}{main.length > 1 || (main.length && !again) ? ` (${main.length})` : ''}
      </button>
    </FooterActions>
  );
}

function DropZone({ isDragging, addToast }) {
  const language = useStore((s) => s.language);
  return (
    <div className={`dropzone${isDragging ? ' dragging' : ''}`} id="dropzone" onClick={() => openVideos(addToast)}>
      <img src="./icon.png" alt="" className="dropzone-mascot" />
      <h2>{t('dropTitle', language)}</h2>
      <p>{t('supportedFormats', language)}</p>
      <button type="button" className="btn btn-primary" id="open-video-btn" onClick={(e) => { e.stopPropagation(); openVideos(addToast); }}>
        <IconPlus size={14} /> {t('addVideo', language)}
      </button>
      <ol className="dropzone-steps">
        {['dropStep1', 'dropStep2', 'dropStep3'].map((k) => <li key={k}>{t(k, language)}</li>)}
      </ol>

    </div>
  );
}
