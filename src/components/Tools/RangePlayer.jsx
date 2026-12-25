import React, { useCallback, useEffect, useRef, useState } from 'react';
import useStore from '../../store/subtitleStore';
import { t } from '../../locales';
import { mediaUrl } from '../common/ui';
import { isControl, takesSpace } from '../common/keys';
import { parseClock, formatClock } from '../../utils/clock';
import Filmstrip from '../Timeline/Filmstrip';
import AudioWaveform, { useWaveform } from '../Timeline/AudioWaveform';
import { ZoomControl } from '../Timeline/TimelineTools';
import useTimelineView, { END_ROOM, rulerTicks, tickLabel } from '../Timeline/useTimelineView';
import { IconPlay, IconPause, IconBack5, IconForward5, IconStepBack, IconStepForward } from '../Icons/StudioIcons';

const STRIP_H = 58; // --strip-h in index.css
const MIN_RANGE_S = 0.2;

// Video with its filmstrip and markers on it. marks: { start, end } or { point }, in seconds; onMarks(marks) moves
// them; null = no markers. Space plays, ← → move 5 s, , and . one frame, I / O set start and end here.
export default function RangePlayer({ source, marks, onMarks, locked, active }) {
  const language = useStore((s) => s.language);
  const videoRef = useRef(null);
  const stopAt = useRef(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(0);
  const { duration } = source;
  const timeline = useTimelineView(duration, zoom, setZoom, time);
  const { scrollRef, scroller, view, pps, totalW } = timeline;
  const wave = useWaveform(active ? source.path : null);
  const tr = (k) => t(k, language);
  const isRange = marks?.start != null;
  const isPoint = marks?.point != null;

  useEffect(() => { setTime(0); setZoom(0); }, [source.path]);
  useEffect(() => { if (!active) videoRef.current?.pause(); }, [active]);

  // Playhead at the screen's rate while playing; stops at the end of the chosen passage when that was asked for
  useEffect(() => {
    if (!playing) return undefined;
    let raf = 0;
    const tick = () => {
      const vid = videoRef.current;
      if (stopAt.current != null && vid.currentTime >= stopAt.current) {
        vid.pause();
        vid.currentTime = stopAt.current;
      }
      setTime(vid.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const seek = useCallback((to) => {
    const at = Math.max(0, Math.min(duration, to));
    videoRef.current.currentTime = at;
    stopAt.current = null;
    setTime(at);
  }, [duration]);
  const toggle = useCallback(() => {
    const vid = videoRef.current;
    stopAt.current = null;
    if (vid.paused) vid.play().catch(() => {});
    else vid.pause();
  }, []);
  const playRange = () => {
    seek(marks.start);
    stopAt.current = marks.end;
    videoRef.current.play().catch(() => {});
  };

  // Moves one marker; the start stays before the end
  const setMark = useCallback((name, at) => {
    const v = Math.round(Math.max(0, Math.min(duration, at)) * 100) / 100;
    if (name === 'start') onMarks({ ...marks, start: Math.min(v, marks.end - MIN_RANGE_S) });
    else if (name === 'end') onMarks({ ...marks, end: Math.max(v, marks.start + MIN_RANGE_S) });
    else onMarks({ point: Math.max(MIN_RANGE_S, Math.min(duration - MIN_RANGE_S, v)) });
  }, [marks, onMarks, duration]);

  const keys = useRef(null);
  keys.current = (e) => {
    if (!active || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space' ? takesSpace(e.target) : isControl(e.target) && !e.target.closest('button')) return;
    if (document.querySelector('[aria-modal="true"]')) return;
    const frame = 1 / (source.fps || 25);
    const actions = {
      Space: toggle,
      ArrowLeft: () => seek(time - 5),
      ArrowRight: () => seek(time + 5),
      Comma: () => seek(time - frame),
      Period: () => seek(time + frame),
      ...(isRange && !locked ? { KeyI: () => setMark('start', time), KeyO: () => setMark('end', time) } : {}),
    };
    if (!actions[e.code]) return;
    e.preventDefault();
    actions[e.code]();
  };
  useEffect(() => {
    const onKey = (e) => keys.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Drag on the strip: a marker, or the playhead anywhere else. The picture follows whatever is dragged.
  const canvasRef = useRef(null);
  const live = useRef({});
  live.current = { setMark, pps };
  const startDrag = (what) => (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    videoRef.current.pause();
    const move = (m) => {
      const at = (m.clientX - canvasRef.current.getBoundingClientRect().left) / live.current.pps;
      if (what !== 'head') live.current.setMark(what, at);
      seek(at);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    if (what === 'head') move(e);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const ruler = rulerTicks(duration, pps, view);
  const timeField = (name, label) => (
    <div className="mark-field">
      <button type="button" className={`btn btn-secondary mark-btn ${name}`} id={`btn-mark-${name}`} onClick={() => setMark(name, time)} disabled={locked} title={tr(`markHint_${name}`)}>{label}</button>
      <input
        key={marks[name]} className="time-input" id={`mark-${name}`} defaultValue={formatClock(marks[name])} aria-label={label} disabled={locked}
        onBlur={(e) => {
          const v = parseClock(e.target.value);
          if (v != null) { setMark(name, v); seek(v); }
          e.target.value = formatClock(marks[name]);
        }}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </div>
  );
  const button = (label, Icon, onClick, id) => (
    <button type="button" className="icon-btn" id={id} title={label} aria-label={label} onClick={onClick}><Icon size={18} /></button>
  );

  return (
    <div className="range-player">
      <div className="stage" onClick={toggle}>
        <video
          ref={videoRef} src={mediaUrl(source.path)} className="tool-video" id="tool-video"
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        />
      </div>
      <div className="transport">
        <div className="transport-row">
          <span className="video-time">{formatClock(time)} <i>/ {formatClock(duration)}</i></span>
          <div className="transport-main">
            {button('-5s (←)', IconBack5, () => seek(time - 5))}
            {button(`${tr('prevFrame')} (,)`, IconStepBack, () => seek(time - 1 / (source.fps || 25)))}
            <button type="button" className="play-btn" id="tool-play" onClick={toggle} title={`${tr('playPause')} (Space)`} aria-label={tr('playPause')}>
              {playing ? <IconPause size={17} /> : <IconPlay size={17} />}
            </button>
            {button(`${tr('nextFrame')} (.)`, IconStepForward, () => seek(time + 1 / (source.fps || 25)))}
            {button('+5s (→)', IconForward5, () => seek(time + 5))}
          </div>
          <span />
        </div>
      </div>
      <div className="tl-toolbar">
        {isRange && (
          <>
            {timeField('start', tr('markStart'))}
            {timeField('end', tr('markEnd'))}
            <span className="hint">{tr('passageLength')} {formatClock(marks.end - marks.start)}</span>
            <button type="button" className="link-btn" id="btn-play-range" onClick={playRange}>{tr('playRange')}</button>
          </>
        )}
        {isPoint && timeField('point', tr('markPoint'))}
        <span className="grow" />
        <ZoomControl timeline={timeline} language={language} />
      </div>
      <div className="tl-scroll-area range-strip" ref={scrollRef}>
        <div className="tl-content-canvas" ref={canvasRef} style={{ width: totalW + END_ROOM }} onPointerDown={startDrag('head')}>
          <div className="tl-ruler-bar" style={{ '--minor': `${(ruler.step * pps) / 4}px` }}>
            {ruler.times.map((at) => <div key={at} className="tl-ruler-tick" style={{ left: at * pps }}><span className="tl-tick-label">{tickLabel(at)}</span></div>)}
          </div>
          <div className="tl-video-strip" style={{ width: totalW }}>
            <Filmstrip videoPath={source.path} duration={duration} pps={pps} view={view} height={STRIP_H} aspect={source.width / source.height} />
            <div className="tl-strip-wave"><AudioWaveform scroller={scroller} totalW={totalW} duration={duration} wave={wave} language={language} /></div>
            {isRange && (
              <>
                <div className="range-off" style={{ left: 0, width: marks.start * pps }} />
                <div className="range-off" style={{ left: marks.end * pps, right: 0 }} />
              </>
            )}
          </div>
          {marks && !locked && Object.entries(marks).map(([name, at]) => (
            <div key={name} className={`mark ${name}`} id={`handle-${name}`} style={{ left: at * pps }} onPointerDown={startDrag(name)} title={tr(`markDrag_${name}`)} />
          ))}
          <div className="tl-playhead" style={{ left: time * pps }}>
            <div className="tl-playhead-handle"><div className="tl-playhead-grip" /></div>
            <div className="tl-playhead-line" />
          </div>
        </div>
      </div>
    </div>
  );
}
