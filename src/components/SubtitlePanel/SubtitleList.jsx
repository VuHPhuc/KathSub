import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import useStore from '../../store/subtitleStore';

// gap and top padding of .panel-body in index.css
const GAP = 6;
const PAD = 8;
const MARGIN = 800; // px of cards kept above and below what is on screen, so scrolling meets no empty space
const CARD_ID = 'sub-item-';

// The line before translation is shown above the text, unless the text already holds it (bilingual output)
export const hasSourceLine = (sub) => Boolean(sub.sourceText?.trim()) && sub.text !== sub.sourceText && !sub.text?.startsWith(`${sub.sourceText}\n`);

let drawOnScreen = null; // of the list that is mounted

// Select a subtitle like a click on its card (seeks the video) and bring its card into view
export function revealSubtitle(id) {
  useStore.getState().selectSubtitle(id);
  // The open card is always in the page, however far away it is
  requestAnimationFrame(() => {
    document.getElementById(CARD_ID + id)?.scrollIntoView({ block: 'nearest' });
    drawOnScreen?.();
  });
}

// Index of the card at height y; tops: top of every card, ascending, and one more entry for the end
function cardAt(tops, y) {
  let lo = 0;
  let hi = tops.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return Math.max(0, lo);
}

// The scrolling list of cards. Only those near the screen are in the page, with empty blocks holding the place of the
// others: 1,500 cards are 120,000 elements, too many to open, to type in or to paint beside a playing video.
// The open card and the one being typed in stay in the page wherever the list is scrolled, so nothing typed is lost;
// so do the neighbours of the latter, for Tab. renderCard(sub, index) → an element keyed by sub.id whose root has the
// id "sub-item-<id>".
export default function SubtitleList({ subtitles, openId, renderCard, children }) {
  const boxRef = useRef(null);
  const heights = useRef(new Map()); // id → { h, open } as last measured
  const guess = useRef({ plain: 0, source: 0 }); // height of a card not measured yet: that of the first one like it
  const [measured, onMeasured] = useReducer((n) => n + 1, 0);
  const [range, setRange] = useState({ first: 0, last: 11 });
  const [focusId, setFocusId] = useState(null);

  const tops = useMemo(() => {
    const out = new Float64Array(subtitles.length + 1);
    out[0] = PAD;
    subtitles.forEach((sub, i) => {
      const known = heights.current.get(sub.id);
      const h = known && known.open === (sub.id === openId) ? known.h
        : guess.current[hasSourceLine(sub) ? 'source' : 'plain'] || guess.current.plain || 100;
      out[i + 1] = out[i] + h + GAP;
    });
    return out;
  }, [subtitles, openId, measured]); // eslint-disable-line react-hooks/exhaustive-deps -- measured stands for the two refs

  const live = useRef({});
  live.current = { tops, subtitles };
  const findRange = useCallback(() => {
    const box = boxRef.current;
    if (!box || live.current.tops.length < 2) return;
    const first = cardAt(live.current.tops, box.scrollTop - MARGIN);
    const last = cardAt(live.current.tops, box.scrollTop + box.clientHeight + MARGIN);
    setRange((r) => (r.first === first && r.last === last ? r : { first, last }));
  }, []);
  // In the same frame as the scroll: React would otherwise draw one frame later, blank after a jump of the scrollbar
  const onScroll = useCallback(() => flushSync(findRange), [findRange]);
  useLayoutEffect(findRange, [tops, findRange]);
  useEffect(() => {
    drawOnScreen = onScroll;
    return () => { drawOnScreen = null; };
  }, [onScroll]);

  const sizes = useRef(null);
  const watched = useRef(new WeakSet());
  useEffect(() => () => {
    sizes.current?.disconnect();
    sizes.current = null;
    watched.current = new WeakSet(); // StrictMode mounts twice: the second time everything is observed again
  }, []);
  useLayoutEffect(() => {
    sizes.current ??= new ResizeObserver((entries) => {
      let changed = false;
      for (const { target, borderBoxSize } of entries) {
        if (target === boxRef.current) findRange();
        else if (target.isConnected) {
          const id = target.id.slice(CARD_ID.length);
          const h = borderBoxSize[0].blockSize;
          const open = target.classList.contains('selected');
          const known = heights.current.get(id);
          if (known && known.h === h && known.open === open) continue;
          heights.current.set(id, { h, open });
          changed = true;
          if (!open) {
            const sub = live.current.subtitles.find((s) => s.id === id);
            if (sub) guess.current[hasSourceLine(sub) ? 'source' : 'plain'] ||= h;
          }
        }
      }
      if (changed) onMeasured();
    });
    for (const el of [boxRef.current, ...boxRef.current.children]) {
      if (watched.current.has(el) || (el !== boxRef.current && !el.id.startsWith(CARD_ID))) continue;
      watched.current.add(el);
      sizes.current.observe(el);
    }
  });

  const cardOf = (el) => el?.closest(`[id^="${CARD_ID}"]`)?.id.slice(CARD_ID.length) ?? null;
  const onFocus = (e) => setFocusId(cardOf(e.target));
  // Tab on to another card: that one has to stay in the page now, or it would be gone before the focus gets there.
  // The window losing the focus also blurs the field, which has it again when the user comes back.
  const onBlur = (e) => { if (document.activeElement !== e.target) setFocusId(cardOf(e.relatedTarget)); };

  const count = subtitles.length;
  const shown = new Set();
  for (let i = range.first; i <= Math.min(range.last, count - 1); i++) shown.add(i);
  const openAt = openId ? subtitles.findIndex((s) => s.id === openId) : -1;
  if (openAt >= 0) shown.add(openAt);
  const focusAt = focusId ? subtitles.findIndex((s) => s.id === focusId) : -1;
  if (focusAt >= 0) for (const i of [focusAt - 1, focusAt, focusAt + 1]) if (i >= 0 && i < count) shown.add(i);

  const rows = [];
  let next = 0;
  const space = (key, from, to) => <div key={key} aria-hidden="true" style={{ flex: 'none', height: tops[to] - tops[from] - GAP }} />;
  for (const i of [...shown].sort((a, b) => a - b)) {
    // Keyed by the card after it: React must never move the card that has the focus, that would take the focus away
    if (i > next) rows.push(space(`before-${subtitles[i].id}`, next, i));
    rows.push(renderCard(subtitles[i], i));
    next = i + 1;
  }
  if (next < count) rows.push(space('after', next, count));

  return (
    <div className="panel-body" id="subtitle-list" role={count ? 'list' : undefined} ref={boxRef} onScroll={onScroll} onFocus={onFocus} onBlur={onBlur}>
      {count ? rows : children}
    </div>
  );
}
