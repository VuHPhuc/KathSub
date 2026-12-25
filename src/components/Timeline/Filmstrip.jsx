import React, { useEffect, useReducer, useRef } from 'react';

// Pictures already read, per video: time → data URL, or null when that frame could not be read
const cache = new Map();
const MAX_VIDEOS = 8;
function picturesOf(videoPath) {
  if (!cache.has(videoPath)) {
    if (cache.size >= MAX_VIDEOS) cache.delete(cache.keys().next().value);
    cache.set(videoPath, new Map());
  }
  return cache.get(videoPath);
}

// The nearest picture there is, so a tile is never empty while its own frame is being read
function nearest(pictures, time) {
  let best = null;
  let distance = Infinity;
  for (const [t, url] of pictures) {
    if (url && Math.abs(t - time) < distance) {
      best = url;
      distance = Math.abs(t - time);
    }
  }
  return best;
}

// Frames of the video side by side, for the visible part only. Times are rounded to a grid that depends on the
// zoom, so zooming a little or scrolling back shows frames that were already read.
function Filmstrip({ videoPath, duration, pps, view, height, aspect = 16 / 9 }) {
  const [, redraw] = useReducer((n) => n + 1, 0);
  const tileW = height * Math.max(0.5, Math.min(2.4, aspect));
  const seconds = tileW / pps;
  const step = Math.max(0.25, 2 ** Math.floor(Math.log2(seconds)));
  const first = Math.max(0, Math.floor(view.left / tileW));
  const last = Math.min(Math.ceil((duration * pps) / tileW), Math.ceil((view.left + view.width + 64) / tileW)) - 1;
  const tiles = [];
  for (let i = first; i <= last; i++) {
    const time = Math.round(((i + 0.5) * seconds) / step) * step;
    tiles.push({ i, time: Math.max(0, Math.min(duration - 0.2, time)) });
  }

  const wanted = useRef(null);
  wanted.current = { videoPath, times: tiles.map((tile) => tile.time), fast: step >= 16 };
  const reading = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // A few frames at a time, always for what is on screen now: scrolling on drops the frames not asked for yet
  useEffect(() => {
    const read = async () => {
      if (reading.current) return;
      reading.current = true;
      while (mounted.current) {
        const { videoPath: filePath, times, fast } = wanted.current;
        const pictures = picturesOf(filePath);
        const next = [...new Set(times)].filter((time) => !pictures.has(time)).slice(0, 6);
        if (!next.length) break;
        const got = await window.electron.mediaThumbs({ filePath, times: next, width: 200, fast }).catch(() => null);
        next.forEach((time, n) => pictures.set(time, got?.[n] ?? null));
        if (mounted.current) redraw();
      }
      reading.current = false;
    };
    const timer = setTimeout(read, 100);
    return () => clearTimeout(timer);
  }, [videoPath, step, first, last]);

  const pictures = picturesOf(videoPath);
  return (
    <div className="filmstrip" aria-hidden="true">
      {tiles.map(({ i, time }) => {
        const url = pictures.get(time) || nearest(pictures, time);
        return url && <img key={i} src={url} alt="" draggable={false} style={{ left: i * tileW, width: Math.ceil(tileW) }} />;
      })}
    </div>
  );
}

export default React.memo(Filmstrip);
