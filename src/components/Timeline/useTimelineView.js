import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const INSET = 12; // room before 0:00 for the playhead's grip and the first handle; margin of .tl-content-canvas in index.css
export const END_ROOM = 42; // kept free after the end of the video (the "+" button, the last handle)
const MAX_PPS = 400;

// Zoom and scroll of a timeline. zoom: px per second, 0 = the whole video in view, which is also the smallest.
// scrollRef goes on the scrolling box. playheadTime: seconds, or a function giving them, for a caller that does not
// render as the playhead moves. → pps (the real scale), totalW, view { left, width } of what is on screen,
// zoomBy(factor, clientX?), and slider position 0…1 / setSlider for a zoom slider that feels even.
export default function useTimelineView(duration, zoom, setZoom, playheadTime) {
  const [scroller, scrollRef] = useState(null);
  const [view, setView] = useState({ left: 0, width: 0 });

  useEffect(() => {
    if (!scroller) return undefined;
    let raf = 0;
    const read = () => {
      raf = 0;
      // In steps, so that scrolling does not re-render on every pixel; readers draw a little beyond the edges
      const left = Math.max(0, Math.floor((scroller.scrollLeft - INSET) / 64) * 64);
      setView((v) => (v.left === left && v.width === scroller.clientWidth ? v : { left, width: scroller.clientWidth }));
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(read); };
    read();
    scroller.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(scroller);
    return () => {
      cancelAnimationFrame(raf);
      scroller.removeEventListener('scroll', schedule);
      ro.disconnect();
    };
  }, [scroller]);

  const fit = duration > 0 ? Math.max(1, view.width - INSET - END_ROOM) / duration : 1;
  const max = Math.max(MAX_PPS, fit * 4);
  const pps = zoom ? Math.max(fit, Math.min(max, zoom)) : fit;
  const totalW = duration * pps;

  // What stays in place while zooming: the point under the mouse, else the playhead when visible, else the middle
  const anchor = useRef(null);
  const live = useRef({});
  live.current = { pps, fit, max, playheadTime };
  const zoomTo = useCallback((next, clientX = null) => {
    if (!scroller) return;
    const { pps: from, fit: lo, max: hi, playheadTime: head } = live.current;
    const at = typeof head === 'function' ? head() : head;
    const width = scroller.clientWidth;
    const headX = INSET + at * from - scroller.scrollLeft;
    const x = clientX != null ? clientX - scroller.getBoundingClientRect().left : headX >= 0 && headX <= width ? headX : width / 2;
    anchor.current = { x, time: (scroller.scrollLeft + x - INSET) / from };
    setZoom(next <= lo * 1.001 ? 0 : Math.min(hi, next));
  }, [scroller, setZoom]);
  const zoomBy = useCallback((factor, clientX) => zoomTo(live.current.pps * factor, clientX), [zoomTo]);
  useLayoutEffect(() => {
    if (!scroller || !anchor.current) return;
    scroller.scrollLeft = INSET + anchor.current.time * pps - anchor.current.x;
    anchor.current = null;
  }, [scroller, pps]);

  // Mouse wheel scrolls sideways, Ctrl + wheel zooms at the mouse
  useEffect(() => {
    if (!scroller) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      if (e.ctrlKey) zoomBy(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX);
      else scroller.scrollLeft += e.deltaY + e.deltaX;
    };
    scroller.addEventListener('wheel', onWheel, { passive: false });
    return () => scroller.removeEventListener('wheel', onWheel);
  }, [scroller, zoomBy]);

  return {
    scrollRef, scroller, view, pps, totalW, zoomBy,
    slider: Math.log(pps / fit) / Math.log(max / fit),
    setSlider: (v) => zoomTo(fit * (max / fit) ** v),
  };
}

const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

// Times to label on the ruler for the part on screen, at least 44 px apart. → { step, times }
export function rulerTicks(duration, pps, view) {
  const step = STEPS.find((s) => s * pps >= 44) ?? STEPS[STEPS.length - 1];
  const from = Math.max(0, Math.floor(view.left / pps / step) - 1);
  const to = Math.min(Math.floor(duration / step), Math.ceil((view.left + view.width + 64) / pps / step));
  const times = [];
  for (let i = from; i <= to; i++) times.push(i * step);
  return { step, times };
}

export function tickLabel(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0');
  const s = String(Math.floor(seconds % 60)).padStart(2, '0');
  return `${h ? `${h}:` : ''}${m}:${s}${seconds % 1 ? '.5' : ''}`;
}
