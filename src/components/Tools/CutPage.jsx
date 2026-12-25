import React, { useEffect, useState } from 'react';
import useStore, { useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { Card, Check, Field, FooterActions, Segmented } from '../common/ui';
import { IconFolder, IconScissors, IconSliders } from '../Icons/StudioIcons';
import { loadPref, savePref } from '../../utils/prefs';
import { runJob, checked, showOutputDir } from '../../utils/jobs';
import useSource from './useSource';
import { SourceCard, EmptyTool, megabytes } from './SourceCard';
import RangePlayer from './RangePlayer';

const DEFAULTS = { mode: 'trim', precise: false, codec: 'h264', quality: 'balanced' };
const LOW_BITS_PER_PIXEL = 0.1; // below this a video was already compressed for the web

// Cut out a passage, cut in two, or make the file smaller
export default function CutPage({ addToast, active }) {
  const { language, job } = useFields('language', 'job');
  const { source, ...buttons } = useSource('cut', addToast);
  const [options, setOptions] = useState(() => loadPref('cutOptions', DEFAULTS));
  const [range, setRange] = useState(null);
  const [point, setPoint] = useState(null);
  const [name, setName] = useState('');
  const [result, setResult] = useState(null); // { files, before?, after?, warning? }
  const tr = (k) => t(k, language);
  const locked = Boolean(job);
  const { mode, precise, codec, quality } = options;

  const set = (patch) => setOptions((o) => {
    const next = { ...o, ...patch };
    savePref('cutOptions', next);
    return next;
  });

  useEffect(() => {
    if (!source) return;
    setRange({ start: 0, end: source.duration });
    setPoint({ point: source.duration / 2 });
    setName('');
    setResult(null);
  }, [source]);

  const marks = mode === 'trim' ? range : mode === 'split' ? point : null;
  const base = source?.name.replace(/\.[^.]+$/, '') ?? '';
  const suggested = `${base}${{ trim: '_cat', split: '', compress: '_nen' }[mode]}`;
  const squeezed = source && (source.compressed || (source.size * 8) / source.duration / (source.width * source.height * (source.fps || 25)) < LOW_BITS_PER_PIXEL);

  const start = async () => {
    setResult(null);
    const file = name.trim() || suggested;
    await runJob({ kind: 'cut', title: tr(`cutMode_${mode}`) }, async () => {
      let done;
      if (mode === 'compress') {
        const res = checked(await window.electron.compressVideo({ videoPath: source.path, name: file, codec, quality }));
        done = { ...res, files: [res.outputPath] };
      } else {
        const parts = mode === 'trim'
          ? [{ ...range, name: file }]
          : [{ start: 0, end: point.point, name: `${file}_p1` }, { start: point.point, end: source.duration, name: `${file}_p2` }];
        done = checked(await window.electron.cutVideo({ videoPath: source.path, parts, precise }));
      }
      const warning = done.warning && tr(done.warning).replace('{name}', () => source.name);
      setResult({ ...done, warning });
      await showOutputDir(done.files[0], addToast);
      if (useStore.getState().page === 'cut') return; // the result line says it
      addToast(tr('cutDone'), 'success');
      if (warning) addToast(warning, 'warning');
    }, addToast);
  };
  // "The whole video" is not a cut
  const nothing = mode === 'trim' && range && range.start === 0 && range.end >= source.duration - 0.05;

  return (
    <div className="tool-layout">
      <aside className="side-panel">
        <div className="side-scroll">
          <SourceCard source={source} language={language} locked={locked} {...buttons} />
          <Card id="cut-mode" icon={<IconScissors size={16} />} title={tr('cutWhat')}>
            <Segmented label={tr('cutWhat')} idPrefix="cut-mode" value={mode} onChange={(v) => { set({ mode: v }); setResult(null); }} disabled={locked}
              options={['trim', 'split', 'compress'].map((v) => ({ value: v, label: tr(`cutMode_${v}`) }))} />
            <div className="hint">{tr(`cutModeHint_${mode}`)}</div>
            {mode === 'compress' ? (
              <>
                <Field label={tr('codec')}>
                  <Segmented label={tr('codec')} idPrefix="codec" value={codec} onChange={(v) => set({ codec: v })} disabled={locked}
                    options={[{ value: 'h264', label: 'H.264' }, { value: 'h265', label: 'H.265' }]} />
                </Field>
                <div className="hint">{tr(`codecHint_${codec}`)}</div>
                <Field label={tr('compressLevel')}>
                  <Segmented label={tr('compressLevel')} idPrefix="quality" value={quality} onChange={(v) => set({ quality: v })} disabled={locked}
                    options={['light', 'balanced', 'strong'].map((v) => ({ value: v, label: tr(`quality_${v}`) }))} />
                </Field>
                {squeezed && <div className="notice">{tr('alreadyCompressed')}</div>}
              </>
            ) : (
              <>
                <Check id="cut-precise" label={tr('cutPrecise')} checked={precise} onChange={(v) => set({ precise: v })} disabled={locked} />
                <div className="hint">{tr(precise ? 'cutPreciseHint' : 'cutCopyHint')}</div>
              </>
            )}
          </Card>
          <Card id="cut-output" icon={<IconSliders size={16} />} title={tr('outputFile')}>
            <Field label={tr('fileName')}>
              <input className="input private" id="cut-name" value={name} placeholder={suggested} maxLength={120} onChange={(e) => setName(e.target.value)} disabled={locked} />
            </Field>
          </Card>
        </div>
      </aside>

      <section className="tool-center">
        {!source ? (
          <EmptyTool icon={<IconScissors size={34} />} title={tr('cutEmptyTitle')} text={tr('cutEmptyText')} language={language} locked={locked} {...buttons} />
        ) : (
          <RangePlayer source={source} marks={marks} onMarks={mode === 'trim' ? setRange : setPoint} locked={locked} active={active} />
        )}
        {result && (
          <div className="notice success" id="cut-result">
            <span className="private">
              {tr('exportedTo')} {result.files.map((f) => f.split(/[\\/]/).pop()).join(', ')}
              {result.after && ` · ${megabytes(result.before)} → ${megabytes(result.after)}`}
              {result.after >= result.before && ` · ${tr('notSmaller')}`}
              {result.warning && ` · ${result.warning}`}
            </span>
            <button type="button" className="btn btn-secondary" onClick={() => window.electron.showInFolder(result.files[0])}><IconFolder size={13} /> {tr('showOutput')}</button>
          </div>
        )}
      </section>

      {active && (
        <FooterActions>
          <button type="button" className="btn btn-primary btn-start" id="btn-cut-start" onClick={start} disabled={locked || !source || nothing} title={nothing ? tr('chooseRange') : undefined}>
            {tr(`cutStart_${mode}`)}
          </button>
        </FooterActions>
      )}
    </div>
  );
}
