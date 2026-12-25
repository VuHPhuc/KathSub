import React from 'react';
import useStore from '../../store/subtitleStore';
import { t } from '../../locales';
import { IconSubtitles, IconScissors, IconGif, IconDatabase } from '../Icons/StudioIcons';

export const PAGES = [
  { id: 'editor', icon: IconSubtitles },
  { id: 'cut', icon: IconScissors },
  { id: 'gif', icon: IconGif },
];

// Pages down the left edge; the tooltip says what each one is for
export default function Rail({ onModels }) {
  const { page, setPage, language } = useStore();
  const tr = (k) => t(k, language);
  return (
    <nav className="rail" aria-label={tr('pages')}>
      {PAGES.map(({ id, icon: Icon }) => (
        <button
          key={id}
          type="button"
          id={`nav-${id}`}
          className={`rail-btn${page === id ? ' active' : ''}`}
          aria-current={page === id ? 'page' : undefined}
          onClick={() => setPage(id)}
        >
          <Icon size={20} />
          <span className="rail-name">{tr(`page_${id}_short`)}</span>
          <span className="rail-tip" role="tooltip"><b>{tr(`page_${id}`)}</b>{tr(`page_${id}_desc`)}</span>
        </button>
      ))}
      <div className="rail-space" />
      <button type="button" className="rail-btn" id="nav-models" onClick={onModels}>
        <IconDatabase size={20} />
        <span className="rail-name">{tr('modelsShort')}</span>
        <span className="rail-tip" role="tooltip"><b>{tr('cacheTitle')}</b>{tr('modelsDesc')}</span>
      </button>
    </nav>
  );
}
