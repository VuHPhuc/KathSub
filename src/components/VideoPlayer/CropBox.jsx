import React, { useEffect, useRef, useState } from 'react';
import useStore from '../../store/subtitleStore';
import { t } from '../../locales';

const WHOLE = { x: 0, y: 0, w: 1, h: 1 };
const MIN = 0.05;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Frame drawn over the uncropped video: drag it or its handles, Enter / Done keeps it, Esc / Cancel does not
export default function CropBox() {
  const { picture, setPicture, setCropping, language } = useStore();
  const [box, setBox] = useState(picture.crop ?? WHOLE);
  const areaRef = useRef(null);
  const tr = (k) => t(k, language);

  const done = () => {
    const whole = box.w > 0.995 && box.h > 0.995;
    if (!whole || picture.crop) setPicture({ crop: whole ? null : box });
    setCropping(false);
  };
  const doneRef = useRef(done);
  doneRef.current = done;
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Enter') doneRef.current();
      else if (e.key === 'Escape') setCropping(false);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setCropping]);

  const drag = (part) => (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const area = areaRef.current.getBoundingClientRect();
    const from = { x: e.clientX, y: e.clientY, box };
    const onMove = (m) => {
      const dx = (m.clientX - from.x) / area.width;
      const dy = (m.clientY - from.y) / area.height;
      const b = from.box;
      if (part === 'move') return setBox({ ...b, x: clamp(b.x + dx, 0, 1 - b.w), y: clamp(b.y + dy, 0, 1 - b.h) });
      let [left, top, right, bottom] = [b.x, b.y, b.x + b.w, b.y + b.h];
      if (part.includes('w')) left = clamp(left + dx, 0, right - MIN);
      if (part.includes('e')) right = clamp(right + dx, left + MIN, 1);
      if (part.includes('n')) top = clamp(top + dy, 0, bottom - MIN);
      if (part.includes('s')) bottom = clamp(bottom + dy, top + MIN, 1);
      return setBox({ x: left, y: top, w: right - left, h: bottom - top });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const pct = (v) => `${v * 100}%`;
  return (
    <div className="crop-area" ref={areaRef}>
      <div className="crop-box" id="crop-box" style={{ left: pct(box.x), top: pct(box.y), width: pct(box.w), height: pct(box.h) }} onPointerDown={drag('move')}>
        {HANDLES.map((h) => <span key={h} className={`crop-handle ${h}`} data-handle={h} onPointerDown={drag(h)} />)}
      </div>
      <div className="crop-actions">
        <button type="button" className="btn btn-secondary" id="crop-whole" onClick={() => setBox(WHOLE)}>{tr('cropWhole')}</button>
        <button type="button" className="btn btn-secondary" id="crop-cancel" onClick={() => setCropping(false)}>{tr('cancel')}</button>
        <button type="button" className="btn btn-primary" id="crop-done" onClick={done}>{tr('cropDone')}</button>
      </div>
    </div>
  );
}
