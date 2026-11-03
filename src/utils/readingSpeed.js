// Reading speed of a subtitle line in characters per second (CPS), the usual check in subtitle editors.
//
// Counting rule (as Netflix's timed-text guide and Subtitle Edit's default): every visible character counts,
// spaces and punctuation included; line breaks do not; formatting tags (<i>, {\an8}) do not; a run of spaces
// counts once; a Vietnamese letter counts once whether it is typed precomposed (NFC) or as letter + combining
// marks (NFD), because characters are counted as user-perceived graphemes.

export const DEFAULT_READING_SPEED = Object.freeze({
  warnCps: 17, // comfortable limit for adult viewers
  maxCps: 25,  // too fast for most viewers
  minDuration: 0.7, // seconds; shorter lines flash by
});

// Valid limits from user input; anything unusable falls back to the default
export function sanitizeReadingSpeed(v = {}) {
  const num = (x, lo, hi, def) => {
    const n = Number(x);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def;
  };
  const warnCps = num(v.warnCps, 1, 100, DEFAULT_READING_SPEED.warnCps);
  const maxCps = Math.max(warnCps, num(v.maxCps, 1, 100, DEFAULT_READING_SPEED.maxCps));
  const minDuration = num(v.minDuration, 0, 10, DEFAULT_READING_SPEED.minDuration);
  return { warnCps, maxCps, minDuration };
}

const TAGS_RE = /<\/?[a-z][^>]*>|\{\\[^}]*\}/gi;
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

export function visibleCharCount(text) {
  if (!text) return 0;
  const plain = String(text)
    .replace(TAGS_RE, '')
    .replace(/\\N/gi, '\n')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('') // a line break is not a character read
    .replace(/\s+/g, ' ')
    .normalize('NFC');
  if (!plain) return 0;
  if (segmenter) {
    let n = 0;
    for (const _ of segmenter.segment(plain)) n++;
    return n;
  }
  return [...plain.replace(/\p{M}/gu, '')].length;
}

// → { chars, duration, cps, level: 'ok' | 'warn' | 'fast', short, flagged }
export function readingSpeedOf(sub, limits = DEFAULT_READING_SPEED) {
  const chars = visibleCharCount(sub?.text);
  const duration = Math.max(0, (Number(sub?.endTime) || 0) - (Number(sub?.startTime) || 0));
  const cps = chars === 0 ? 0 : duration > 0 ? chars / duration : Infinity;
  const level = cps > limits.maxCps ? 'fast' : cps > limits.warnCps ? 'warn' : 'ok';
  const short = duration < limits.minDuration;
  return { chars, duration, cps, level, short, flagged: level !== 'ok' || short };
}

// id → readingSpeedOf(sub) for the whole list (memoise on the list + limits: the timeline renders every frame)
export function readingSpeedMap(subtitles, limits) {
  const map = new Map();
  for (const sub of subtitles) map.set(sub.id, readingSpeedOf(sub, limits));
  return map;
}

export const formatCps = (cps) => (Number.isFinite(cps) ? cps.toFixed(1) : '∞');

// Tooltip text; tr(key) looks up the UI string (kept out of this file so it stays import-free for tests)
export function describeReadingSpeed(info, limits, tr) {
  const dur = info.duration.toFixed(2);
  let s = tr('cpsTooltip')
    .replace('{cps}', formatCps(info.cps))
    .replace('{chars}', String(info.chars))
    .replace('{dur}', dur)
    .replace('{warn}', String(limits.warnCps))
    .replace('{max}', String(limits.maxCps));
  if (info.short) s += ` ${tr('cpsShortTooltip').replace('{dur}', dur).replace('{min}', String(limits.minDuration))}`;
  return s;
}
