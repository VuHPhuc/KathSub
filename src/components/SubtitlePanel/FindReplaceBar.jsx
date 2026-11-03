import React, { useEffect, useMemo, useRef, useState } from 'react';
import useStore from '../../store/subtitleStore';
import { t } from '../../locales';
import { findMatches, replaceOne, replaceAllPatches } from '../../utils/findReplace';
import { IconChevronUp, IconChevronDown, IconClose } from '../Icons/StudioIcons';

// Select a subtitle like a click on its card (seeks the video) and bring its card into view
export function revealSubtitle(id) {
  useStore.getState().selectSubtitle(id);
  requestAnimationFrame(() => {
    document.getElementById(`sub-item-${id}`)?.scrollIntoView({ block: 'nearest' });
  });
}

// Position of a match in reading order: subtitle index, then field, then offset
function orderKey(match, indexById, fields) {
  return [indexById.get(match.id) ?? -1, fields.indexOf(match.field), match.start];
}
const before = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// Find / replace in the subtitle list. opts and the open state live in SubtitlePanel so Ctrl+F / Ctrl+H can
// open it from anywhere; focusTick changes every time a shortcut asks for the focus.
export default function FindReplaceBar({
  opts, setOpts, showReplace, onToggleReplace, focusTick, onClose, addToast, onMatchesChange,
}) {
  const subtitles = useStore((s) => s.subtitles);
  const selectedId = useStore((s) => s.selectedId);
  const language = useStore((s) => s.language);
  const tr = (k) => t(k, language);
  const findRef = useRef(null);
  const replaceRef = useRef(null);
  const [current, setCurrent] = useState(-1); // index into matches; -1 = none chosen yet

  const fields = useMemo(
    () => [opts.inText && 'text', opts.inSource && 'sourceText'].filter(Boolean),
    [opts.inText, opts.inSource],
  );
  const searchOpts = useMemo(
    () => ({ matchCase: opts.matchCase, wholeWord: opts.wholeWord, fields }),
    [opts.matchCase, opts.wholeWord, fields],
  );
  const matches = useMemo(() => findMatches(subtitles, opts.query, searchOpts), [subtitles, opts.query, searchOpts]);

  useEffect(() => { onMatchesChange?.(matches); }, [matches, onMatchesChange]);
  // A new search starts over; edits elsewhere keep the position but never point past the end
  useEffect(() => { setCurrent(-1); }, [opts.query, searchOpts]);
  useEffect(() => { setCurrent((c) => (c >= matches.length ? matches.length - 1 : c)); }, [matches.length]);

  // Only a new shortcut press moves the focus, not typing (which changes query) or toggling replace
  const focusReplace = useRef(false);
  focusReplace.current = showReplace && Boolean(opts.query);
  useEffect(() => {
    if (!focusTick) return;
    const el = focusReplace.current ? replaceRef.current : findRef.current;
    el?.focus();
    el?.select();
  }, [focusTick]);

  const goTo = (i) => {
    if (!matches.length) return;
    const idx = ((i % matches.length) + matches.length) % matches.length;
    setCurrent(idx);
    revealSubtitle(matches[idx].id);
  };

  // The first step goes to the first match at / after the selected line, not always to the top of the list
  const step = (dir) => {
    if (!matches.length) return;
    if (current >= 0) return goTo(current + dir);
    const selIdx = subtitles.findIndex((s) => s.id === selectedId);
    if (selIdx < 0) return goTo(dir > 0 ? 0 : matches.length - 1);
    const indexById = new Map(subtitles.map((s, i) => [s.id, i]));
    if (dir > 0) {
      const i = matches.findIndex((m) => indexById.get(m.id) >= selIdx);
      return goTo(i < 0 ? 0 : i);
    }
    let i = matches.length - 1;
    while (i >= 0 && indexById.get(matches[i].id) > selIdx) i--;
    return goTo(i < 0 ? matches.length - 1 : i);
  };

  const replaceCurrent = () => {
    if (!matches.length) return;
    if (current < 0) return step(1); // first press shows which match would be replaced
    const m = matches[current];
    const sub = useStore.getState().subtitles.find((s) => s.id === m.id);
    if (!sub) return;
    const next = replaceOne(sub[m.field], m, opts.replacement, { ...searchOpts, query: opts.query });
    if (next == null) return; // the line changed since the search; the list is already refreshed
    useStore.getState().updateSubtitle(m.id, { [m.field]: next }); // one undo step
    // Continue with the first match after the replaced text (the replacement itself is never matched again)
    const subs = useStore.getState().subtitles;
    const after = findMatches(subs, opts.query, searchOpts);
    if (!after.length) return setCurrent(-1);
    const indexById = new Map(subs.map((s, i) => [s.id, i]));
    const pos = orderKey({ ...m, start: m.start + String(opts.replacement ?? '').normalize('NFC').length }, indexById, fields);
    const i = after.findIndex((x) => before(orderKey(x, indexById, fields), pos) >= 0);
    const idx = i < 0 ? 0 : i;
    setCurrent(idx);
    revealSubtitle(after[idx].id);
  };

  const replaceAll = () => {
    const patches = replaceAllPatches(useStore.getState().subtitles, opts.query, opts.replacement, searchOpts);
    if (!patches.size) return;
    const count = matches.length;
    useStore.getState().patchSubtitles(patches); // exactly one undo step; lines without a match are untouched
    setCurrent(-1);
    addToast?.(tr('findReplacedAll').replace('{n}', String(count)).replace('{lines}', String(patches.size)), 'success');
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  const toggle = (key) => setOpts((o) => {
    const next = { ...o, [key]: !o[key] };
    if (!next.inText && !next.inSource) next[key === 'inText' ? 'inSource' : 'inText'] = true; // never search nothing
    return next;
  });

  const hasQuery = Boolean(opts.query);
  const counter = !hasQuery ? '' : matches.length ? `${current + 1 > 0 ? current + 1 : 0}/${matches.length}` : tr('findNoResults');

  return (
    <div className="find-bar" onKeyDown={onKeyDown} role="search">
      <div className="find-row">
        <button
          type="button"
          className={`find-icon-btn find-toggle-replace${showReplace ? ' active' : ''}`}
          onClick={onToggleReplace}
          aria-expanded={showReplace}
          title={tr('findToggleReplace')}
        >
          A→B
        </button>
        <input
          ref={findRef}
          className={`find-input${hasQuery && !matches.length ? ' find-input-miss' : ''}`}
          type="text"
          value={opts.query}
          placeholder={tr('findPlaceholder')}
          spellCheck={false}
          onChange={(e) => setOpts((o) => ({ ...o, query: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }
          }}
        />
        <span className="find-count" aria-live="polite">{counter}</span>
        <button type="button" className="find-icon-btn" onClick={() => step(-1)} disabled={!matches.length} title={tr('findPrev')}>
          <IconChevronUp size={14} />
        </button>
        <button type="button" className="find-icon-btn" onClick={() => step(1)} disabled={!matches.length} title={tr('findNext')}>
          <IconChevronDown size={14} />
        </button>
        <button type="button" className="find-icon-btn" onClick={onClose} title={tr('findClose')}>
          <IconClose size={13} />
        </button>
      </div>

      {showReplace && (
        <div className="find-row">
          <input
            ref={replaceRef}
            className="find-input"
            type="text"
            value={opts.replacement}
            placeholder={tr('replacePlaceholder')}
            spellCheck={false}
            onChange={(e) => setOpts((o) => ({ ...o, replacement: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                replaceCurrent();
              }
            }}
          />
          <button type="button" className="find-text-btn" onClick={replaceCurrent} disabled={!matches.length} title={tr('findReplaceTitle')}>
            {tr('findReplace')}
          </button>
          <button type="button" className="find-text-btn" onClick={replaceAll} disabled={!matches.length} title={tr('findReplaceAllTitle')}>
            {tr('findReplaceAll')}
          </button>
        </div>
      )}

      <div className="find-row find-options">
        <button type="button" className={`find-chip${opts.matchCase ? ' active' : ''}`} aria-pressed={opts.matchCase} onClick={() => toggle('matchCase')} title={tr('findMatchCase')}>
          Aa
        </button>
        <button type="button" className={`find-chip${opts.wholeWord ? ' active' : ''}`} aria-pressed={opts.wholeWord} onClick={() => toggle('wholeWord')} title={tr('findWholeWord')}>
          {tr('findWholeWord')}
        </button>
        <span className="find-sep" />
        <button type="button" className={`find-chip${opts.inText ? ' active' : ''}`} aria-pressed={opts.inText} onClick={() => toggle('inText')} title={tr('findFieldsHint')}>
          {tr('findInText')}
        </button>
        <button type="button" className={`find-chip${opts.inSource ? ' active' : ''}`} aria-pressed={opts.inSource} onClick={() => toggle('inSource')} title={tr('findFieldsHint')}>
          {tr('findInSource')}
        </button>
      </div>
    </div>
  );
}
