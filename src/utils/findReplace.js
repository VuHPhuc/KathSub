// Find & replace over subtitle lines. Pure functions (no store), so the matching rules can be tested in Node.
//
// - The query is literal text: regex characters in it (. * ? ( [ \ $ …) mean themselves.
// - Text and query are compared in Unicode NFC, so "ệ" typed precomposed matches "ệ" stored as e + combining
//   marks (NFD) and the other way round. A line that gets a replacement is stored in NFC.
// - Ignoring case uses Unicode case folding ("Ệ" = "ệ", "Đ" = "đ"), not just A–Z.
// - Whole word: the match may not touch a letter, combining mark, digit or "_" of any script on either side,
//   so Vietnamese words work ("ăn" does not match inside "khăn").

export const SEARCH_FIELDS = ['text', 'sourceText'];

// Only the syntax characters: in a /u regex, escaping anything else ("\-", "\:") is a syntax error
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}_]';

// → RegExp (global) or null for an empty query
export function buildMatcher(query, { matchCase = false, wholeWord = false } = {}) {
  const q = String(query ?? '').normalize('NFC');
  if (!q) return null;
  let src = escapeRegExp(q);
  if (wholeWord) src = `(?<!${WORD_CHAR})${src}(?!${WORD_CHAR})`;
  return new RegExp(src, `gu${matchCase ? '' : 'i'}`);
}

// All matches in one string: [{ start, end }] as indexes into value.normalize('NFC')
export function findInText(value, matcher) {
  if (!matcher || !value) return [];
  const text = String(value).normalize('NFC');
  const out = [];
  matcher.lastIndex = 0;
  for (let m; (m = matcher.exec(text));) {
    if (m[0] === '') { matcher.lastIndex++; continue; } // cannot happen with a non-empty literal; never loop
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

// Every match in the list, in subtitle order, then field order: [{ id, field, start, end }]
export function findMatches(subtitles, query, opts = {}) {
  const matcher = buildMatcher(query, opts);
  if (!matcher) return [];
  const fields = (opts.fields ?? ['text']).filter((f) => SEARCH_FIELDS.includes(f));
  const out = [];
  for (const sub of subtitles) {
    for (const field of fields) {
      if (typeof sub[field] !== 'string' || !sub[field]) continue;
      for (const r of findInText(sub[field], matcher)) out.push({ id: sub.id, field, ...r });
    }
  }
  return out;
}

// The field with the one match at [start, end) replaced (literal replacement: "$&" stays "$&").
// Returns null when the text no longer has that match there (it changed since the search).
export function replaceOne(value, match, replacement, opts = {}) {
  const matcher = buildMatcher(opts.query, opts);
  const text = String(value ?? '').normalize('NFC');
  if (matcher && !findInText(text, matcher).some((r) => r.start === match.start && r.end === match.end)) return null;
  const rep = String(replacement ?? '').normalize('NFC');
  return text.slice(0, match.start) + rep + text.slice(match.end);
}

// Map id → patch ({ text?, sourceText? }) for the lines that have at least one match; others are left out,
// so the store's patchSubtitles makes exactly one undo step and touches nothing else.
export function replaceAllPatches(subtitles, query, replacement, opts = {}) {
  const matcher = buildMatcher(query, opts);
  const patches = new Map();
  if (!matcher) return patches;
  const fields = (opts.fields ?? ['text']).filter((f) => SEARCH_FIELDS.includes(f));
  const rep = String(replacement ?? '').normalize('NFC');
  for (const sub of subtitles) {
    const patch = {};
    for (const field of fields) {
      if (typeof sub[field] !== 'string' || !sub[field]) continue;
      const text = sub[field].normalize('NFC');
      matcher.lastIndex = 0;
      if (!matcher.test(text)) continue;
      matcher.lastIndex = 0;
      const next = text.replace(matcher, () => rep);
      if (next !== sub[field]) patch[field] = next;
    }
    if (Object.keys(patch).length) patches.set(sub.id, patch);
  }
  return patches;
}
