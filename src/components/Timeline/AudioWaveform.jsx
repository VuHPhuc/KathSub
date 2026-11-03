import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../locales';

// Peaks of the video's audio (electron/services/waveform.js): one Uint16 (largest |sample|) per 1/peaksPerSecond s.
// Only the last result is kept; it survives the Timeline remounting for the same video.
let lastResult = { videoPath: null, wave: null };

// Loudest level drawn at full height: the 99.9th percentile, so one click does not flatten the rest, but at most
// 20 dB of gain, so a near-silent track does not look loud
function displayPeak(peaks) {
  const hist = new Uint32Array(65536);
  for (let i = 0; i < peaks.length; i++) hist[peaks[i]]++;
  let left = Math.floor(peaks.length * 0.001);
  let v = 65535;
  for (; v > 0; v--) {
    left -= hist[v];
    if (left < 0) break;
  }
  return Math.max(v, 3277);
}

function toWave(res) {
  if (res?.noAudio) return { status: 'noAudio' };
  if (!res?.success || !res.data) return { status: 'error' };
  // IPC delivers a Uint8Array view that may start at an odd offset: copy into an aligned buffer
  const bytes = res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data);
  const peaks = new Uint16Array(bytes.slice().buffer, 0, bytes.byteLength >> 1);
  return { status: 'ready', peaks, peaksPerSecond: res.peaksPerSecond, norm: displayPeak(peaks) };
}

// → { status: 'idle' | 'loading' | 'ready' | 'noAudio' | 'error', peaks?, peaksPerSecond?, norm? }
export function useWaveform(videoPath) {
  const [wave, setWave] = useState(() =>
    (lastResult.videoPath === videoPath && lastResult.wave) || { status: videoPath ? 'loading' : 'idle' });

  useEffect(() => {
    if (!videoPath || !window.electron?.waveformPeaks) {
      setWave({ status: 'idle' });
      return undefined;
    }
    if (lastResult.videoPath === videoPath && lastResult.wave) {
      setWave(lastResult.wave);
      return undefined;
    }
    let alive = true;
    setWave({ status: 'loading' });
    // Main stops the previous video's job when this one starts; its answer comes back { cancelled }
    window.electron.waveformPeaks(videoPath).then((res) => {
      if (res?.cancelled) return;
      const next = toWave(res);
      if (next.status === 'error') console.warn('[Waveform]', res?.error || res?.code);
      lastResult = { videoPath, wave: next };
      if (alive) setWave(next);
    }).catch((err) => {
      console.warn('[Waveform]', err);
      if (alive) setWave({ status: 'error' });
    });
    return () => { alive = false; };
  }, [videoPath]);

  return wave;
}

const WAVE_COLOR = 'rgba(16, 185, 129, 0.8)'; // the strip's former bars: #10b981 at 80 %
const CENTER_COLOR = 'rgba(16, 185, 129, 0.35)';

// Draws only the part of the strip that is on screen, one device pixel column at a time, into a canvas that
// stays pinned to the visible area (sticky) while the timeline scrolls. totalW / duration give the same
// seconds ↔ pixels mapping as the clips and the playhead.
function AudioWaveform({ scrollRef, totalW, duration, wave, language }) {
  const boxRef = useRef(null);
  const canvasRef = useRef(null);

  useEffect(() => {
    const scroller = scrollRef.current;
    const box = boxRef.current;
    const canvas = canvasRef.current;
    if (!scroller || !box || !canvas) return undefined;
    let raf = 0;

    const draw = () => {
      raf = 0;
      const cssW = scroller.clientWidth;
      const cssH = box.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      box.style.width = `${cssW}px`;
      const W = Math.max(1, Math.round(cssW * dpr));
      const H = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== W) canvas.width = W;
      if (canvas.height !== H) canvas.height = H;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, W, H);

      const mid = Math.floor(H / 2);
      const lineH = Math.max(1, Math.round(dpr));
      ctx.fillStyle = CENTER_COLOR;
      ctx.fillRect(0, mid, W, lineH);
      if (wave.status !== 'ready' || !(duration > 0) || !(totalW > 0)) return;

      const { peaks, peaksPerSecond: pps, norm } = wave;
      const n = peaks.length;
      const pxPerSec = totalW / duration;
      // Where the canvas sits in timeline coordinates (x = 0 is time 0, as for clips and the playhead).
      // Sticky: the visible left edge once scrolled, just inside the strip's border at the start.
      const left = canvas.getBoundingClientRect().left - scroller.getBoundingClientRect().left
        - scroller.clientLeft + scroller.scrollLeft;
      const peaksPerCol = pps / (pxPerSec * dpr);
      const firstPeak = (left / pxPerSec) * pps;
      const half = mid - lineH; // a little room at the top and bottom

      ctx.fillStyle = WAVE_COLOR;
      for (let x = 0; x < W; x++) {
        const a = firstPeak + x * peaksPerCol;
        if (a >= n) break;
        if (a + peaksPerCol <= 0) continue;
        let v;
        if (peaksPerCol >= 1) {
          // Zoomed out: the loudest peak under this pixel column
          const i1 = Math.min(n, Math.ceil(a + peaksPerCol));
          v = 0;
          for (let i = Math.max(0, Math.floor(a)); i < i1; i++) if (peaks[i] > v) v = peaks[i];
        } else {
          // Zoomed in: a peak spans several columns; blend neighbours so the outline is not a staircase
          const c = a - 0.5;
          const i = Math.floor(c);
          const f = c - i;
          const p0 = i >= 0 && i < n ? peaks[i] : 0;
          const p1 = i + 1 < n ? peaks[i + 1] : p0;
          v = p0 + (p1 - p0) * f;
        }
        const h = Math.min(1, v / norm) * half;
        if (h < 0.5) continue;
        ctx.fillRect(x, mid - h, 1, h * 2 + lineH);
      }
    };

    const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
    schedule();
    scroller.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule); // also fires when the window moves to a screen with another DPI
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    ro?.observe(scroller);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      scroller.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      ro?.disconnect();
    };
  }, [scrollRef, totalW, duration, wave]);

  const label = wave.status === 'loading' ? t('waveLoading', language)
    : wave.status === 'noAudio' ? t('waveNoAudio', language)
      : wave.status === 'error' ? t('waveError', language) : '';

  return (
    <div className="tl-wave-view" ref={boxRef}>
      <canvas className="tl-wave-canvas" ref={canvasRef} />
      {label && <span className={`tl-wave-status${wave.status === 'loading' ? ' tl-wave-loading' : ''}`}>{label}</span>}
    </div>
  );
}

export default React.memo(AudioWaveform);
