import React, { useEffect, useState } from 'react';
import useStore, { useFields } from '../../store/subtitleStore';
import { t } from '../../locales';
import { Card, Field, FooterActions, Segmented, Select } from '../common/ui';
import {
  IconFilm, IconFolder, IconGif, IconPause, IconPlay, IconSliders, IconStepBack, IconStepForward, IconTrash,
} from '../Icons/StudioIcons';
import { loadPref, savePref } from '../../utils/prefs';
import { runJob, checked, showOutputDir } from '../../utils/jobs';
import useSource from './useSource';
import { SourceCard, EmptyTool, megabytes } from './SourceCard';
import RangePlayer from './RangePlayer';

const DEFAULTS = { fps: 10, mode: 'simple', speed: 1, size: 480, width: 480, height: 0, delay: 100, loop: 0 };
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3];
const SIZES = [320, 480, 720, 0]; // 0 = as the video
const MAX_FRAMES = 600; // services/gif.js
const FIRST_RANGE_S = 5;

// A passage of a video → its frames, some of which may be dropped → an animated GIF
export default function GifPage({ addToast, active }) {
  const { language, job, covered } = useFields('language', 'job', 'covered');
  const { source, ...buttons } = useSource('gif', addToast);
  const [options, setOptions] = useState(() => loadPref('gifOptions', DEFAULTS));
  const [range, setRange] = useState(null);
  const [taken, setTaken] = useState(null); // { start, end, fps, frames: [{ n, url, on }] } as read from the video
  const [at, setAt] = useState(0); // index in taken.frames
  const [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState('video'); // 'video' | 'gif'
  const [name, setName] = useState('');
  const [result, setResult] = useState(null);
  const tr = (k) => t(k, language);
  const locked = Boolean(job);

  const set = (patch) => setOptions((o) => {
    const next = { ...o, ...patch };
    savePref('gifOptions', next);
    return next;
  });

  useEffect(() => {
    if (!source) return;
    setRange({ start: 0, end: Math.min(FIRST_RANGE_S, source.duration) });
    setTaken(null);
    setTab('video');
    setName('');
    setResult(null);
  }, [source]);

  const wanted = range ? Math.ceil((range.end - range.start) * options.fps) : 0;
  const frames = taken?.frames ?? [];
  const kept = frames.filter((f) => f.on);
  const outdated = Boolean(taken) && (taken.start !== range.start || taken.end !== range.end || taken.fps !== options.fps);
  const delay = options.mode === 'simple' ? Math.max(20, Math.round(1000 / (taken?.fps ?? options.fps) / options.speed)) : options.delay;

  const take = () => runJob({ kind: 'gif', title: tr('takingFrames') }, async () => {
    const { fps } = options;
    const res = checked(await window.electron.gifFrames({ videoPath: source.path, ...range, fps }));
    setTaken({ ...range, fps, frames: res.frames.map((url, n) => ({ n, url, on: true })) });
    setAt(0);
    setTab('gif');
    setPlaying(true);
    setResult(null);
    if (options.mode === 'advanced') set({ delay: Math.round(1000 / fps) });
  }, addToast);

  const patchFrames = (change) => setTaken((v) => ({ ...v, frames: change(v.frames) }));
  const remove = (n) => {
    patchFrames((list) => list.filter((f) => f.n !== n));
    setAt((i) => Math.max(0, Math.min(i, frames.length - 2)));
  };

  // Preview at the GIF's own pace, over the frames that stay in
  useEffect(() => {
    if (!playing || !active || tab !== 'gif' || kept.length < 2) return undefined;
    const timer = setInterval(() => setAt((i) => {
      for (let k = 1; k <= frames.length; k++) if (frames[(i + k) % frames.length].on) return (i + k) % frames.length;
      return i;
    }), delay);
    return () => clearInterval(timer);
  }, [playing, active, tab, delay, taken]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (covered) setPlaying(false); }, [covered]);

  const step = (by) => { setPlaying(false); setAt((i) => (i + by + frames.length) % frames.length); };

  const start = async () => {
    setResult(null);
    const size = options.mode === 'simple' ? { width: options.size, height: 0 } : { width: options.width, height: options.height };
    await runJob({ kind: 'gif', title: tr('makingGif') }, async () => {
      const res = checked(await window.electron.makeGif({
        videoPath: source.path, start: taken.start, end: taken.end, fps: taken.fps, frames: kept.map((f) => f.n),
        delay, ...size, loop: options.mode === 'simple' ? 0 : options.loop,
        name: name.trim() || source.name.replace(/\.[^.]+$/, ''),
      }));
      setResult(res);
      await showOutputDir(res.outputPath, addToast);
      if (useStore.getState().page !== 'gif') addToast(tr('gifDone'), 'success'); // here the result line says it
    }, addToast);
  };

  const number = (key, label, { min, max, hint }) => (
    <Field label={label} hint={hint}>
      <input
        type="number" className="input" id={`gif-${key}`} min={min} max={max} value={options[key]} disabled={locked}
        onChange={(e) => set({ [key]: e.target.value === '' ? '' : Number(e.target.value) })}
        onBlur={(e) => set({ [key]: Math.max(min, Math.min(max, Math.round(Number(e.target.value) || 0))) })}
      />
    </Field>
  );
  const shown = frames[at];

  return (
    <div className="tool-layout">
      <aside className="side-panel">
        <div className="side-scroll">
          <SourceCard source={source} language={language} locked={locked} {...buttons} />
          <Card id="gif-frames" icon={<IconFilm size={16} />} title={tr('takeFrames')} status={taken ? `${kept.length}/${frames.length}` : ''}>
            {number('fps', tr('gifFps'), { min: 1, max: 60 })}
            <div className={`hint${wanted > MAX_FRAMES ? ' at-error' : ''}`}>
              {tr(wanted > MAX_FRAMES ? 'tooManyFrames' : 'framesInRange').replace('{n}', () => wanted).replace('{max}', () => MAX_FRAMES)}
            </div>
            <button type="button" className={`btn ${taken && !outdated ? 'btn-secondary' : 'btn-primary'}`} id="btn-gif-take" onClick={take} disabled={locked || !source || !options.fps || wanted > MAX_FRAMES || wanted < 1}>
              {tr(taken ? 'takeFramesAgain' : 'takeFrames')}
            </button>
            {outdated && <div className="hint">{tr('framesOutdated')}</div>}
          </Card>
          <Card id="gif-options" icon={<IconSliders size={16} />} title={tr('gifSettings')}>
            <Segmented label={tr('gifSettings')} idPrefix="gif-mode" value={options.mode} onChange={(mode) => set({ mode, ...(mode === 'advanced' ? { delay, width: options.size } : {}) })} disabled={locked}
              options={[{ value: 'simple', label: tr('simple') }, { value: 'advanced', label: tr('advanced') }]} />
            {options.mode === 'simple' ? (
              <div className="field-grid">
                <Field label={tr('speed')}><Select id="gif-speed" value={options.speed} onChange={(v) => set({ speed: Number(v) })} disabled={locked} options={SPEEDS.map((v) => ({ value: v, label: `${v}×` }))} /></Field>
                <Field label={tr('gifWidth')}><Select id="gif-size" value={options.size} onChange={(v) => set({ size: Number(v) })} disabled={locked} options={SIZES.map((v) => ({ value: v, label: v ? `${v} px` : tr('asSource') }))} /></Field>
              </div>
            ) : (
              <>
                <div className="field-grid">
                  {number('width', tr('gifWidthPx'), { min: 0, max: 3840 })}
                  {number('height', tr('gifHeightPx'), { min: 0, max: 2160 })}
                  {number('delay', tr('gifDelay'), { min: 20, max: 5000 })}
                  {number('loop', tr('gifLoop'), { min: 0, max: 999 })}
                </div>
                <div className="hint">{tr('gifZeroHint')}</div>
              </>
            )}
            <Field label={tr('fileName')}>
              <input className="input private" id="gif-name" value={name} placeholder={source?.name.replace(/\.[^.]+$/, '') ?? ''} maxLength={120} onChange={(e) => setName(e.target.value)} disabled={locked} />
            </Field>
          </Card>
        </div>
      </aside>

      <section className="tool-center">
        {!source ? (
          <EmptyTool icon={<IconGif size={38} />} title={tr('gifEmptyTitle')} text={tr('gifEmptyText')} language={language} locked={locked} {...buttons} />
        ) : (
          <>
            <div className="tool-tabs">
              <Segmented label={tr('preview')} idPrefix="gif-tab" value={tab} onChange={setTab}
                options={[{ value: 'video', label: tr('tabRange') }, { value: 'gif', label: tr('tabGif'), disabled: !taken }]} />
            </div>
            <div className="tool-tab" hidden={tab !== 'video'}>
              <RangePlayer source={source} marks={range} onMarks={setRange} locked={locked} active={active && tab === 'video'} />
            </div>
            {tab === 'gif' && taken && (
              <div className="range-player">
                <div className="stage">{shown && <img src={shown.url} alt="" className="tool-video" id="gif-preview" />}</div>
                <div className="transport">
                  <div className="transport-row">
                    <span className="video-time">{frames.length ? at + 1 : 0} <i>/ {frames.length} {tr('frames')}</i></span>
                    <div className="transport-main">
                      <button type="button" className="icon-btn" title={tr('prevFrame')} aria-label={tr('prevFrame')} onClick={() => step(-1)} disabled={!frames.length}><IconStepBack size={18} /></button>
                      <button type="button" className="play-btn" id="gif-play" title={tr('playPause')} aria-label={tr('playPause')} onClick={() => setPlaying((v) => !v)}>{playing ? <IconPause size={17} /> : <IconPlay size={17} />}</button>
                      <button type="button" className="icon-btn" title={tr('nextFrame')} aria-label={tr('nextFrame')} onClick={() => step(1)} disabled={!frames.length}><IconStepForward size={18} /></button>
                    </div>
                    <span className="video-time transport-end">{((kept.length * delay) / 1000).toFixed(1)}s</span>
                  </div>
                </div>
                <div className="tl-toolbar">
                  <span className="hint">{tr('framesKept').replace('{n}', () => kept.length).replace('{total}', () => frames.length)}</span>
                  <span className="grow" />
                  <button type="button" className="link-btn" id="gif-all" onClick={() => patchFrames((l) => l.map((f) => ({ ...f, on: true })))} disabled={locked}>{tr('selectAll')}</button>
                  <button type="button" className="link-btn" id="gif-none" onClick={() => patchFrames((l) => l.map((f) => ({ ...f, on: false })))} disabled={locked}>{tr('selectNone')}</button>
                </div>
                <ol className="frame-list" id="frame-list">
                  {frames.map((f, i) => (
                    <li key={f.n} className={`frame${i === at ? ' active' : ''}${f.on ? '' : ' off'}`} onClick={() => { setPlaying(false); setAt(i); }}>
                      <img src={f.url} alt="" draggable={false} />
                      <input type="checkbox" checked={f.on} disabled={locked} aria-label={`${tr('frame')} ${f.n + 1}`} onClick={(e) => e.stopPropagation()}
                        onChange={(e) => patchFrames((l) => l.map((x) => (x.n === f.n ? { ...x, on: e.target.checked } : x)))} />
                      <button type="button" className="icon-btn tiny" title={tr('removeFrame')} aria-label={tr('removeFrame')} disabled={locked} onClick={(e) => { e.stopPropagation(); remove(f.n); }}><IconTrash size={12} /></button>
                      <span>{(taken.start + f.n / taken.fps).toFixed(2)}s</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
        {result && (
          <div className="notice success" id="gif-result">
            <span className="private">{tr('exportedTo')} {result.outputPath.split(/[\\/]/).pop()} · {megabytes(result.size)}</span>
            <button type="button" className="btn btn-secondary" onClick={() => window.electron.showInFolder(result.outputPath)}><IconFolder size={13} /> {tr('showOutput')}</button>
          </div>
        )}
      </section>

      {active && (
        <FooterActions>
          <button type="button" className="btn btn-primary btn-start" id="btn-gif-start" onClick={start} disabled={locked || !kept.length}>
            {tr('makeGif')}{kept.length ? ` (${kept.length})` : ''}
          </button>
        </FooterActions>
      )}
    </div>
  );
}
