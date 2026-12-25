import React, { useEffect, useState } from 'react';
import useStore, { samePath, useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { Card, Check, Field, FooterActions, Segmented, Select } from '../common/ui';
import { IconFolder, IconScissors, IconSliders } from '../Icons/StudioIcons';
import { loadPref, savePref } from '../../utils/prefs';
import { runJob, checked, jobStep, showOutputDir } from '../../utils/jobs';
import useSource from './useSource';
import { SourceCard, EmptyTool, megabytes } from './SourceCard';
import RangePlayer from './RangePlayer';

const DEFAULTS = { mode: 'trim', precise: false, codec: 'h264', quality: 'balanced', method: 'smart', target: 'auto', customMB: '1024' };
const TARGETS = { 500: '500 MB', 1024: '1 GB', 2048: '2 GB' }; // by megabytes
const SHARP = 95; // see electron/services/smartCompress.js
const LOW_BITS_PER_PIXEL = 0.1; // below this a video was already compressed for the web

// Cut out a passage, cut in two, or make the file smaller
export default function CutPage({ addToast, active }) {
  const { language, job } = useFields('language', 'job');
  const { source, ...buttons } = useSource('cut', addToast);
  const [options, setOptions] = useState(() => loadPref('cutOptions', DEFAULTS));
  const [range, setRange] = useState(null);
  const [point, setPoint] = useState(null);
  const [name, setName] = useState('');
  const [result, setResult] = useState(null); // { files, before?, after?, score?, warning? }
  const [doubt, setDoubt] = useState(null); // the answer of compressPlan when the user has to decide
  const tr = (k) => t(k, language);
  const locked = Boolean(job);
  const { mode, precise, codec, quality, method, target, customMB } = options;
  const smart = method === 'smart';
  const targetMB = target === 'auto' ? 0 : Number(target === 'custom' ? customMB : target);
  const targetBytes = Math.round(targetMB * 1048576);

  const set = (patch) => {
    setDoubt(null);
    setOptions((o) => {
      const next = { ...o, ...patch };
      savePref('cutOptions', next);
      return next;
    });
  };

  useEffect(() => {
    if (!source) return;
    setRange({ start: 0, end: source.duration });
    setPoint({ point: source.duration / 2 });
    setName('');
    setResult(null);
    setDoubt(null);
  }, [source]);

  const marks = mode === 'trim' ? range : mode === 'split' ? point : null;
  const base = source?.name.replace(/\.[^.]+$/, '') ?? '';
  const suggested = `${base}${{ trim: '_cat', split: '', compress: '_nen' }[mode]}`;
  const squeezed = source && (source.compressed || (source.size * 8) / source.duration / (source.width * source.height * (source.fps || 25)) < LOW_BITS_PER_PIXEL);

  // → what compressVideo needs to know, or null when the user has to decide first
  const chooseStrength = async () => {
    if (!smart) return { quality };
    jobStep(tr('compressMeasuring'));
    const plan = checked(await window.electron.compressPlan({ videoPath: source.path, codec, targetBytes }));
    if (plan.verdict !== 'ok') {
      setDoubt(plan);
      return null;
    }
    jobStep(tr('cutMode_compress'));
    return { crf: plan.crf, targetBytes, score: plan.score };
  };

  // decided: the strength the user took after a warning
  const start = async (decided = null) => {
    setResult(null);
    setDoubt(null);
    const file = name.trim() || suggested;
    await runJob({ kind: 'cut', title: tr(`cutMode_${mode}`) }, async () => {
      let done;
      if (mode === 'compress') {
        const strength = decided ?? await chooseStrength();
        if (!strength) {
          if (useStore.getState().page !== 'cut') addToast(tr('compressWaiting'), 'warning');
          return;
        }
        const { score, ...how } = strength;
        const res = checked(await window.electron.compressVideo({ videoPath: source.path, name: file, codec, ...how }));
        done = { ...res, score, files: [res.outputPath] };
      } else {
        const parts = mode === 'trim'
          ? [{ ...range, name: file }]
          : [{ start: 0, end: point.point, name: `${file}_p1` }, { start: point.point, end: source.duration, name: `${file}_p2` }];
        done = checked(await window.electron.cutVideo({ videoPath: source.path, parts, precise }));
      }
      const warning = done.warning && tr(done.warning).replace('{name}', () => source.name);
      setResult({ ...done, warning });
      // A compressed file goes beside its video, and only to the output folder when that cannot be written to
      const [used, wanted] = [done.files[0], source.path].map((file) => file.replace(/[\\/][^\\/]*$/, ''));
      if (mode !== 'compress') await showOutputDir(done.files[0], addToast);
      else if (!samePath(used, wanted)) addToast(tr('outputFellBack').replace('{wanted}', () => wanted).replace('{used}', () => used), 'warning');
      if (useStore.getState().page === 'cut') return; // the result line says it
      addToast(tr('cutDone'), 'success');
      if (warning) addToast(warning, 'warning');
    }, addToast);
  };
  const tenBit = /p0?1[02]/.test(source?.pixFmt ?? '');
  const keepsSubs = source?.subtitleTracks.some((s) => s.codec !== 'mov_text');
  const fill = (key, values) => Object.entries(values).reduce((text, [k, v]) => text.replace(`{${k}}`, () => v), tr(key));
  const badTarget = mode === 'compress' && smart && target !== 'auto' && !(targetMB >= 1);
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
                <div className="hint">{tr(`codecHint_${codec}`)}{smart && codec === 'h264' && ` ${tr('codecSharper')}`}</div>
                {tenBit && codec === 'h264' && <div className="notice">{tr('codecTenBit')}</div>}
                <Field label={tr('compressMethod')}>
                  <Segmented label={tr('compressMethod')} idPrefix="compress-method" value={method} onChange={(v) => set({ method: v })} disabled={locked}
                    options={['smart', 'level'].map((v) => ({ value: v, label: tr(`compressMethod_${v}`) }))} />
                </Field>
                {smart ? (
                  <>
                    <Field label={tr('compressTarget')}>
                      <Select id="compress-target" value={target} onChange={(v) => set({ target: v })} disabled={locked}
                        options={['auto', ...Object.keys(TARGETS), 'custom'].map((v) => ({ value: v, label: TARGETS[v] ?? tr(`compressTarget_${v}`) }))} />
                    </Field>
                    {target === 'custom' && (
                      <Field label={tr('compressTargetMB')}>
                        <input className="input" id="compress-target-mb" type="number" min="1" step="1" value={customMB} onChange={(e) => set({ customMB: e.target.value })} disabled={locked} />
                      </Field>
                    )}
                    <div className="hint">{tr(target === 'auto' ? 'compressAutoHint' : source && targetBytes >= source.size ? 'compressTargetOver' : 'compressTargetHint')}</div>
                  </>
                ) : (
                  <>
                    <Field label={tr('compressLevel')}>
                      <Segmented label={tr('compressLevel')} idPrefix="quality" value={quality} onChange={(v) => set({ quality: v })} disabled={locked}
                        options={['light', 'balanced', 'strong'].map((v) => ({ value: v, label: tr(`quality_${v}`) }))} />
                    </Field>
                    {squeezed && <div className="notice">{tr('alreadyCompressed')}</div>}
                  </>
                )}
                {keepsSubs && <div className="hint">{tr('compressKeepsSubs')}</div>}
              </>
            ) : (
              <>
                <Check id="cut-precise" label={tr('cutPrecise')} checked={precise} onChange={(v) => set({ precise: v })} disabled={locked} />
                <div className="hint">{tr(precise ? 'cutPreciseHint' : 'cutCopyHint')}</div>
              </>
            )}
          </Card>
          <Card id="cut-output" icon={<IconSliders size={16} />} title={tr('outputFile')}>
            {mode === 'compress' && <div className="hint">{tr('compressBeside')}</div>}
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
        {doubt && (
          <div className="notice" id="compress-doubt">
            <span>
              {doubt.verdict === 'tooSmall' && (doubt.possible
                ? fill('compressTooSmall', { target: megabytes(targetBytes), score: Math.round(doubt.score), sharp: SHARP })
                : tr('compressImpossible'))}
              {' '}
              {doubt.verdict === 'tooSmall' && doubt.sharpBytes ? fill('compressSharpNeeds', { size: megabytes(doubt.sharpBytes) }) : tr('compressNoSharp')}
            </span>
            {doubt.sharpBytes && (
              <button type="button" className="btn btn-primary" id="btn-compress-sharp" disabled={locked} onClick={() => start({ crf: doubt.sharpCrf })}>
                {fill('compressSharpBtn', { size: megabytes(doubt.sharpBytes) })}
              </button>
            )}
            {doubt.verdict === 'tooSmall' && doubt.possible && (
              <button type="button" className="btn btn-secondary" id="btn-compress-anyway" disabled={locked} onClick={() => start({ targetBytes, score: doubt.score })}>
                {fill('compressAnyway', { target: megabytes(targetBytes) })}
              </button>
            )}
          </div>
        )}
        {result && (
          <div className="notice success" id="cut-result">
            <span className="private">
              {tr('exportedTo')} {result.files.map((f) => f.split(/[\\/]/).pop()).join(', ')}
              {result.after && ` · ${megabytes(result.before)} → ${megabytes(result.after)}`}
              {result.score > 0 && ` · ${fill('sharpness', { score: Math.round(result.score) })}`}
              {result.after >= result.before && ` · ${tr('notSmaller')}`}
              {result.warning && ` · ${result.warning}`}
            </span>
            <button type="button" className="btn btn-secondary" onClick={() => window.electron.showInFolder(result.files[0])}><IconFolder size={13} /> {tr('showOutput')}</button>
          </div>
        )}
      </section>

      {active && (
        <FooterActions>
          <button type="button" className="btn btn-primary btn-start" id="btn-cut-start" onClick={() => start()} disabled={locked || !source || nothing || badTarget} title={nothing ? tr('chooseRange') : undefined}>
            {tr(`cutStart_${mode}`)}
          </button>
        </FooterActions>
      )}
    </div>
  );
}
