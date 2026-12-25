import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import useStore, { activeItem, DEFAULT_EXPORT } from '../../store/subtitleStore';
import { t } from '../../locales';
import { DEFAULT_PICTURE, isPlain } from '../../utils/picture';
import {
  IconUndo, IconRedo, IconLandscape, IconPortrait, IconCover, IconFlipH, IconFlipV, IconRotate, IconCrop, IconCenterX,
  IconGauge, IconReset, IconMinus, IconPlus, IconFit, IconTrash,
} from '../Icons/StudioIcons';

const SPEED = { min: 0.5, max: 2, step: 0.05 };

// Row above the timeline: undo, the shape of the picture, its speed, and the zoom of the timeline
export default function TimelineTools({ timeline }) {
  const {
    language, history, undo, redo, activeItemId, setItemConfig, picture, setPicture, cropping, setCropping, job,
    selectedTrackType, selectedId, selectedOverlayId, updateSubtitle, updateOverlay,
  } = useStore(useShallow((s) => ({
    language: s.language, history: s.history, undo: s.undo, redo: s.redo, activeItemId: s.activeItemId, setItemConfig: s.setItemConfig,
    picture: s.picture, setPicture: s.setPicture, cropping: s.cropping, setCropping: s.setCropping, job: s.job,
    selectedTrackType: s.selectedTrackType, selectedId: s.selectedId, selectedOverlayId: s.selectedOverlayId,
    updateSubtitle: s.updateSubtitle, updateOverlay: s.updateOverlay,
  })));
  const config = useStore(activeItem)?.config ?? DEFAULT_EXPORT;
  const tr = (k) => t(k, language);
  const locked = job?.itemId === activeItemId;

  const tool = (id, title, Icon, onClick, { active, disabled } = {}) => (
    <button type="button" id={`tool-${id}`} className={`icon-btn${active ? ' active' : ''}`} title={title} aria-label={title} aria-pressed={active} onClick={onClick} disabled={disabled}>
      <Icon size={17} />
    </button>
  );
  const setRatio = (ratio) => setItemConfig(activeItemId, { ratio: config.ratio === ratio ? 'source' : ratio });
  const setSpeed = (speed) => setPicture({ speed: Math.round(Math.max(SPEED.min, Math.min(SPEED.max, speed)) * 100) / 100 });
  const centre = () => {
    if (selectedTrackType === 'subtitle' && selectedId) updateSubtitle(selectedId, { x: 50 });
    else if (selectedTrackType === 'overlay' && selectedOverlayId) updateOverlay(selectedOverlayId, { x: 50 });
  };

  return (
    <div className="tl-toolbar">
      <div className="tool-group">
        {tool('undo', `${tr('undo')} (Ctrl+Z)`, IconUndo, undo, { disabled: !history.past.length })}
        {tool('redo', `${tr('redo')} (Ctrl+Y)`, IconRedo, redo, { disabled: !history.future.length })}
      </div>
      <div className="tool-group">
        {tool('landscape', tr('toolLandscape'), IconLandscape, () => setRatio('16:9'), { active: config.ratio === '16:9', disabled: locked })}
        {tool('portrait', tr('toolPortrait'), IconPortrait, () => setRatio('9:16'), { active: config.ratio === '9:16', disabled: locked })}
        {tool('cover', tr('toolCover'), IconCover, () => setItemConfig(activeItemId, { fit: config.fit === 'cover' ? 'contain' : 'cover' }), {
          active: config.fit === 'cover' && config.ratio !== 'source', disabled: locked || config.ratio === 'source',
        })}
      </div>
      <div className="tool-group">
        {tool('centre', tr('toolCentre'), IconCenterX, centre, { disabled: !selectedTrackType })}
        {tool('flip-h', tr('toolFlipH'), IconFlipH, () => setPicture({ flipH: !picture.flipH }), { active: picture.flipH, disabled: locked })}
        {tool('flip-v', tr('toolFlipV'), IconFlipV, () => setPicture({ flipV: !picture.flipV }), { active: picture.flipV, disabled: locked })}
        {tool('rotate', tr('toolRotate'), IconRotate, () => setPicture({ rotate: (picture.rotate + 90) % 360 }), { active: picture.rotate !== 0, disabled: locked })}
        {tool('crop', tr('toolCrop'), IconCrop, () => setCropping(!cropping), { active: cropping || Boolean(picture.crop), disabled: locked })}
        {!isPlain(picture) && tool('reset', tr('toolReset'), IconTrash, () => { setCropping(false); setPicture({ ...DEFAULT_PICTURE, speed: picture.speed }); }, { disabled: locked })}
      </div>
      <span className="grow" />
      <div className="tool-group tool-speed">
        <span className="tool-label" title={tr('videoSpeedHint')}><IconGauge size={15} /> <span>{tr('videoSpeed')}</span></span>
        <button type="button" className="icon-btn small" aria-label={tr('slower')} title={tr('slower')} onClick={() => setSpeed(picture.speed - 0.05)} disabled={locked}><IconMinus size={13} /></button>
        <input type="range" id="tool-speed" {...SPEED} value={picture.speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label={tr('videoSpeed')} title={tr('videoSpeedHint')} disabled={locked} />
        <button type="button" className="icon-btn small" aria-label={tr('faster')} title={tr('faster')} onClick={() => setSpeed(picture.speed + 0.05)} disabled={locked}><IconPlus size={13} /></button>
        <output>{picture.speed.toFixed(2)}×</output>
        <button type="button" className="icon-btn small" id="tool-speed-reset" aria-label={tr('speedReset')} title={tr('speedReset')} onClick={() => setSpeed(1)} disabled={locked || picture.speed === 1}><IconReset size={14} /></button>
      </div>
      <ZoomControl timeline={timeline} language={language} />
    </div>
  );
}

export function ZoomControl({ timeline, language }) {
  const tr = (k) => t(k, language);
  return (
    <div className="tool-group tool-zoom">
      <button type="button" className="icon-btn small" aria-label={tr('zoomOut')} title={tr('zoomOut')} onClick={() => timeline.zoomBy(1 / 1.4)}><IconMinus size={13} /></button>
      <input type="range" id="tool-zoom" min="0" max="1" step="0.01" value={timeline.slider || 0} onChange={(e) => timeline.setSlider(Number(e.target.value))} aria-label={tr('zoomHint')} title={tr('zoomHint')} />
      <button type="button" className="icon-btn small" aria-label={tr('zoomIn')} title={tr('zoomIn')} onClick={() => timeline.zoomBy(1.4)}><IconPlus size={13} /></button>
      <button type="button" className="icon-btn small" id="tool-zoom-fit" aria-label={tr('fitWidth')} title={tr('fitWidth')} onClick={() => timeline.setSlider(0)}><IconFit size={13} /></button>
    </div>
  );
}
