import React from 'react';
import useStore, { activeItem, useFields, DEFAULT_EXPORT } from '../../store/subtitleStore';
import { t } from '../../locales';
import { Check, Popover, Select, RATIOS, SIZES, FPS } from '../common/ui';
import { IconCheck, IconGear, IconMinus, IconPlus } from '../Icons/StudioIcons';

// What the exported file of the open video looks and sounds like; the preview above follows it
export default function ExportRow({ addToast }) {
  const { language, setItemConfig, queue, job, activeItemId, flow } = useFields('language', 'setItemConfig', 'queue', 'job', 'activeItemId', 'flow');
  const item = useStore(activeItem);
  const config = item?.config ?? DEFAULT_EXPORT;
  const tr = (k) => t(k, language);
  const locked = !item || job?.itemId === activeItemId;
  const set = (patch) => setItemConfig(activeItemId, patch);
  const applyToAll = () => {
    setItemConfig(activeItemId, {}, { all: true });
    addToast(tr('configApplied').replace('{n}', () => queue.length), 'success');
  };

  const volume = (id, key, label, max) => {
    const to = (v) => set({ [key]: Math.max(0, Math.min(max, v)) });
    return (
      <div className="volume">
        <span>{label}</span>
        <button type="button" className="icon-btn tiny" aria-label={`${label} −`} onClick={() => to(config[key] - 5)} disabled={locked}><IconMinus size={12} /></button>
        <input type="range" id={id} min="0" max={max} step="5" value={config[key]} onChange={(e) => to(Number(e.target.value))} aria-label={label} disabled={locked} />
        <button type="button" className="icon-btn tiny" aria-label={`${label} +`} onClick={() => to(config[key] + 5)} disabled={locked}><IconPlus size={12} /></button>
        <output>{config[key]}%</output>
      </div>
    );
  };
  const pick = (key, options, format) => (
    <Select id={`export-${key}`} aria-label={tr(`${key}Title`)} title={tr(`${key}Title`)} value={config[key]} onChange={(v) => set({ [key]: v })} disabled={locked}
      options={options.map((value) => ({ value, label: format(value) }))} />
  );

  return (
    <div className="export-row" id="export-row">
      {volume('vol-original', 'origVolume', tr('origVolume'), 150)}
      {(flow.dub || item?.dub) && volume('vol-dub', 'dubVolume', tr('dubVolume'), 200)}
      <span className="grow" />
      <Popover id="export-more" className="icon-btn" title={tr('exportOptions')} label={<IconGear size={17} />} up>
        {() => (
          <div className="popover-body">
            <Check id="export-burn" label={tr('burnIn')} checked={config.burn} onChange={(burn) => set({ burn })} disabled={locked} />
            <Check id="export-with-srt" label={tr('alsoSrt')} checked={config.srt} onChange={(srt) => set({ srt })} disabled={locked} />
          </div>
        )}
      </Popover>
      {pick('ratio', RATIOS, (v) => `${tr('ratioTitle')}: ${v === 'source' ? tr('original') : v}`)}
      {pick('size', SIZES, (v) => (v === 'source' ? tr('sizeOriginal') : `${v}p`))}
      {pick('fps', FPS, (v) => (v === 'source' ? tr('fpsOriginal') : `${v} FPS`))}
      {queue.length > 1 && (
        <button type="button" className="btn btn-secondary" id="btn-config-all" onClick={applyToAll} disabled={Boolean(job)} title={tr('applyToAllHint')}>
          <IconCheck size={14} /> {tr('applyToAll')}
        </button>
      )}
    </div>
  );
}
