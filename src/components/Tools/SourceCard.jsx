import React from 'react';
import { t } from '../../locales';
import { Card, clock } from '../common/ui';
import { IconFilm } from '../Icons/StudioIcons';

export const megabytes = (bytes) => `${(bytes / 1048576).toLocaleString('vi-VN', { maximumFractionDigits: bytes < 10485760 ? 1 : 0 })} MB`;

function Buttons({ pick, useOpen, locked, language, primary = false }) {
  return (
    <div className="card-actions">
      <button type="button" className={`btn ${primary ? 'btn-primary' : 'btn-secondary'}`} id={primary ? undefined : 'btn-tool-pick'} onClick={pick} disabled={locked}>{t('pickVideo', language)}</button>
      {useOpen && <button type="button" className="btn btn-secondary" id={primary ? undefined : 'btn-tool-open'} onClick={useOpen} disabled={locked}>{t('useOpenVideo', language)}</button>}
    </div>
  );
}

export function SourceCard({ source, language, ...buttons }) {
  return (
    <Card id="tool-source" icon={<IconFilm size={16} />} title={t('sourceVideo', language)}>
      {source && (
        <div className="source-line">
          <b className="private" title={source.path}>{source.name}</b>
          <span>{clock(source.duration)} · {source.width}×{source.height} · {Math.round(source.fps)} fps</span>
          <span>{megabytes(source.size)} · {source.vcodec.toUpperCase()}</span>
        </div>
      )}
      <Buttons language={language} {...buttons} />
    </Card>
  );
}

export function EmptyTool({ icon, title, text, language, ...buttons }) {
  return (
    <div className="tool-empty">
      {icon}
      <h2>{title}</h2>
      <p>{text}</p>
      <Buttons language={language} {...buttons} primary />
    </div>
  );
}
