import React from 'react';
import { useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { cancelJob } from '../../utils/jobs';

// Bottom of the window on every page: what is running and how far it is, and the page's main buttons
// (FooterActions in common/ui.jsx puts them into #footer-actions).
export default function StatusBar() {
  const { job, queue, page, language } = useFields('job', 'queue', 'page', 'language');
  const tr = (k) => t(k, language);
  const waiting = queue.filter((it) => it.status === 'review').length;
  const item = job && queue.find((it) => it.id === job.itemId);

  return (
    <footer className="status-bar">
      <span className={`status-dot${job ? ' busy' : waiting ? ' waiting' : ''}`} />
      <div className="status-text" role="status">
        {job ? (
          <>
            <span className="status-title">
              {job.total > 1 && <b>{job.index}/{job.total} </b>}
              {job.title}
              {item && <span className="status-item private"> · {item.name}</span>}
              {job.device && <span className="status-item"> · {tr(`accel_${job.device}`)}</span>}
            </span>
            <span className="status-message">{job.cancelling ? tr('cancelling') : job.message}</span>
          </>
        ) : (
          <span className="status-title">{waiting && page === 'editor' ? tr('statusReview') : tr('statusReady')}</span>
        )}
      </div>
      {job && (
        <>
          <div className="progress" role="progressbar" aria-valuenow={job.percent} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${job.percent}%` }} />
          </div>
          <span className="status-percent">{job.percent}%</span>
          <button type="button" className="btn btn-secondary" id="btn-cancel-job" onClick={cancelJob} disabled={job.cancelling}>
            {tr('stop')}
          </button>
        </>
      )}
      <div id="footer-actions" />
    </footer>
  );
}
