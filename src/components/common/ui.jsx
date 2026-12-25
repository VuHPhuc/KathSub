import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconChevronDown } from '../Icons/StudioIcons';
import { loadPref, savePref } from '../../utils/prefs';

// Section of a side panel that folds to its title; folded state is remembered per id. `status`: short text kept
// visible while folded, so the choice inside can be read without opening it.
export function Card({ id, title, icon, status, defaultOpen = true, children }) {
  const [open, setOpen] = useState(() => loadPref('cards', {})[id] ?? defaultOpen);
  const toggle = () => {
    savePref('cards', { ...loadPref('cards', {}), [id]: !open });
    setOpen(!open);
  };
  return (
    <section className={`card${open ? ' open' : ''}`} id={`card-${id}`}>
      <button type="button" className="card-head" onClick={toggle} aria-expanded={open}>
        <span className="card-icon">{icon}</span>
        <span className="card-title">{title}</span>
        {status && <span className="card-status">{status}</span>}
        <IconChevronDown size={14} className="card-chevron" />
      </button>
      {open && <div className="card-body">{children}</div>}
    </section>
  );
}

export function Field({ label, hint, children }) {
  return (
    <div className="field">
      <label className="field-main">
        <span className="field-label">{label}</span>
        {children}
      </label>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

// options: [{ value, label, disabled?, title? }]
export function Select({ options, value, onChange, ...props }) {
  return (
    <select className="select" value={value} onChange={(e) => onChange(e.target.value)} {...props}>
      {options.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
    </select>
  );
}

export function Segmented({ options, value, onChange, disabled, idPrefix, label }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          id={idPrefix ? `${idPrefix}-${o.value}` : undefined}
          className={value === o.value ? 'active' : ''}
          onClick={() => onChange(o.value)}
          disabled={disabled || o.disabled}
          title={o.title}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ label, checked, onChange, disabled, id, title }) {
  return (
    <label className="switch-line" title={title}>
      <span>{label}</span>
      <span className="studio-switch">
        <input type="checkbox" id={id} checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
        <span className="switch-slider" />
      </span>
    </label>
  );
}

export function Check({ label, checked, onChange, disabled, id, title }) {
  return (
    <label className="check" title={title}>
      <input type="checkbox" id={id} checked={checked} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
      <span>{label}</span>
    </label>
  );
}

export function Slider({ label, value, onChange, min, max, step = 1, format = (v) => v, id, disabled, title }) {
  return (
    <label className="slider" title={title}>
      <span className="slider-label">{label}</span>
      <input type="range" id={id} min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} disabled={disabled} />
      <output>{format(value)}</output>
    </label>
  );
}

// Button with something small under (or, `up`, over) it, closed by Esc and by a click elsewhere.
// children: (close) => content ; close(event) gives the focus back to the button unless the mouse was used
export function Popover({ id, label, title, className = 'btn btn-secondary', disabled, up = false, role = 'dialog', children }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef(null);
  const buttonRef = useRef(null);
  const closeByKey = () => { setOpen(false); buttonRef.current?.focus(); };
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!boxRef.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeByKey(); } };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return (
    <div className="menu" ref={boxRef}>
      <button type="button" ref={buttonRef} className={className} id={id} title={title} aria-label={title} onClick={() => setOpen((v) => !v)} aria-haspopup={role} aria-expanded={open} disabled={disabled}>
        {label}
      </button>
      {open && <div className={`menu-list${up ? ' up' : ''}`} role={role}>{children((e) => (e?.detail > 0 ? setOpen(false) : closeByKey()))}</div>}
    </div>
  );
}

// items: [{ id, label, hint, onClick, disabled }]
export function Menu({ id, label, icon, items, disabled }) {
  return (
    <Popover id={id} role="menu" disabled={disabled} label={<>{icon}<span>{label}</span><IconChevronDown size={13} /></>}>
      {(close) => items.map((it) => (
        <button key={it.id} type="button" role="menuitem" id={it.id} disabled={it.disabled} onClick={(e) => { close(e); it.onClick(); }}>
          <span>{it.label}</span>
          {it.hint && <small>{it.hint}</small>}
        </button>
      ))}
    </Popover>
  );
}

// The page on screen puts its main buttons in the status bar at the bottom of the window
export function FooterActions({ children }) {
  const [slot, setSlot] = useState(null);
  useEffect(() => setSlot(document.getElementById('footer-actions')), []);
  return slot ? createPortal(children, slot) : null;
}

export const mediaUrl = (filePath) => `media://local/${encodeURIComponent(filePath)}`;

// 83.4 → "1:23" · 3723 → "1:02:03"
export function clock(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export const RATIOS = ['source', '16:9', '9:16', '4:5', '1:1'];
export const SIZES = ['source', '1080', '720', '480'];
export const FPS = ['source', '24', '30', '60'];
