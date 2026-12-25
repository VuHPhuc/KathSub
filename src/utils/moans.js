// Lines that are only moaning or breathing ("あっ、んっ…", "Ah… mmh", "Á… ưm…"): found by their sounds alone, in
// Japanese, English, Vietnamese, Chinese and Korean, so they can be merged, dropped or left out of the dub.
// A line with one word in it is never one, and what could be a short answer is left alone: missing a moan only leaves
// a line on screen, taking "ừ", "うん", "嗯" (yes), いや (no) or the cry イク for a moan would lose what was said.

// Marks that may lie on a kana to show a hoarse voice (あ゛)
const VOICED = /[\u3099-\u309c\uff9e\uff9f]/g;
const MARKUP = /<[^>]+>|\{\\[^}]*\}/g;
// Sound descriptions of subtitles for the hard of hearing
const DESCRIBED = /[([（【［]\s*(?:[\p{L}\s]*\b(?:moan|pant|gasp|groan|whimper)(?:s|ing)?|(?:tiếng )?(?:rên(?: rỉ| khẽ)?|thở (?:dốc|gấp|hổn hển))|[^)\]）】］]{0,6}(?:喘ぎ|喘息|吐息|呻吟|娇喘|신음)[^)\]）】］]{0,4})\s*[)\]）】］]/giu;
// Marks of a sound held on to: "Ah…", "あ〜", "啊——", "Ah♡"
const DRAWN = /…|\.{2,}|[~〜～♡♥]|[・･]{2,}|。{2,}|(?<=[\p{L}ー])\s?[—―]|-{2,}/u;

// How far a sound can be trusted, one pattern per script. Kana are matched as hiragana, Latin letters in lower case.
// Never listed: え (what?), い (イッ is cut off from イク), や (no), うん / うーん / ううん, はい, "uh", "um", "hmm", "ừ", "ờ", "à"
// One sound of a moan written in kana; they follow each other without spaces: あっあんっ, んあっ, はぁはぁ, ひゃっ, ふぁぁ
const KANA = /あ(?!ん$)[ぁあー]*[んっ]+|あ(?!ー+あ$)[ぁあー]{2,}|ん+[ぁあぅ][ぁあぅー]*[んっ]*|ん+っ+|ん+ふ[ぅうー]*っ*(?!ふ)|は[ぁあ][ぁあー]*[んっ]+|は[ぁあ]ー+|(?:は[ぁあ]){2,}[んっー]*|ふ[ぁあ]+ん?っ+|ふ[ぁあ]{2,}|ひ[ぁあゃ][ぁあー]*[んっ]*|ひ[ぃぅ]*っ+|ひ[ぃぅ]+|う[ぅうー]*[ぁあ][ぁあー]*[んっ]*|う[ぅうー]*っ+|う?ぅ+っ*|おほ[ぉおー]*っ*|あは[ぁあー]+[んっ]*|(?:あは|うふ)んっ*|ぁ[ぁんっー]*/y;
const SURE = [
  /^(?:a{3,}h*|a{2,}h+|ah{2,}|(?:a{2,}h*|a+h+)n{2,}|n+g+h+|h+n+g+h*|m{2,}(?:h+|p+h+|f+h*)|u+n+g?h+|h+a{2,}h+)$/,
  /^(?:á+h*|ư+m+h*|ư+h+)$/,
  /^(?:啊{2,}|(?:嗯+啊+)+嗯*|(?:啊+嗯+)+啊*|哈啊+|唔嗯+|呃啊+)$/,
  /^(?:아{2,}[앗앙흑응]?|[앗앙읏흣흑]{2,}|읏|흣|아[앗앙흑읏응]+|으{2,}[읏앙]?|으[아앗앙읏윽]+|하[아앗앙읏응]+|흐[으읏윽]+)$/,
];
// Also "ah!" or a mumble: when drawn out or said twice
const MAYBE = [/^あん?$/, /^(?:ah?|a{2}|m{3,}|h+n{2,}|n{2,}h*)$/, /^(?:ư+|hự+)$/, /^(?:啊|唔)$/, /^(?:아|앗|앙|으|흐)$/];
// Also "yeah", "phew", a laugh or a word (ファー, fur): only when drawn out
const HELD = [
  /^(?:ああ|あぁ|あー|は[ぁあ]|はっ|ふ[ぁあぅう][ぁあぅうー]*|んん+|う[うー]+|お[ぉおー]*っ|おぉ+)$/, /^(?:o+h{2,}|o{2,}h|h+a{2,}|h+ah+|mh+)$/,
  /^(?:哈|呜+|呼)$/, /^(?:하|흑|헉|흐응)$/,
];
// Also "mm, yes", "oh" or a name (Ahn, アン): when drawn out and said twice, or beside another moan
const ANSWER = [/^んー*$/, /^(?:mm|oh|ahn|ứ)$/, /^(?:嗯+|哦|喔|噢)$/, /^(?:음|오)$/];
const CRY = /^(?:ah?|啊|아)$/; // a moan with nothing but "!" after it

const hiragana = (s) => s.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const normal = (token) => hiragana(token.normalize('NFKC').toLowerCase());
// Taken sound by sound: one pattern repeated over the whole token would try every way to divide a long "ああああ…"
function isKanaMoan(token) {
  let at = 0;
  while (at < token.length) {
    KANA.lastIndex = at;
    if (!KANA.test(token)) return false;
    at = KANA.lastIndex;
  }
  return true;
}
const grade = (written) => {
  const token = normal(written);
  if (written === 'アン') return 3; // あん is a moan, the katakana also spells Ann
  return isKanaMoan(token) ? 0 : [SURE, MAYBE, HELD, ANSWER].findIndex((list) => list.some((re) => re.test(token)));
};

// The sounds a line is made of, as written, or null when there is anything else in it
function sounds(text) {
  let described = 0;
  const plain = String(text ?? '').replace(MARKUP, ' ').replace(VOICED, '').replace(DESCRIBED, () => { described++; return ' '; });
  if (/[?？]/.test(plain)) return null; // "Hả?", "え？", "はぁ？" ask something
  const tokens = plain.match(/[\p{L}\p{M}\p{N}ー]+/gu) ?? [];
  const grades = tokens.map(grade);
  if (grades.includes(-1)) return null;
  const [sure, maybe, held] = [0, 1, 2].map((g) => grades.filter((x) => x === g).length);
  const moan = described || sure || maybe > 1
    || (DRAWN.test(plain) && (maybe || held || tokens.length > 1))
    || (tokens.length === 1 && /[!！]/.test(plain) && CRY.test(normal(tokens[0])));
  return moan ? tokens : null;
}

export const isMoan = (text) => sounds(text) !== null;

// ── Tidying a list of subtitles ──────────────────────────────────────────────

const NEAR_S = 1.5; // moans no further apart than this become one line
const SHOWN_S = 8; // the merged line does not stay on screen through minutes of it
const KEPT = 3; // different sounds the merged line shows

// Bilingual lines are "original\ntranslation". The original has to be a moan too: a translation can lose the words
const moanLine = (s) => isMoan(s.text) && (!s.sourceText?.trim() || isMoan(s.sourceText));

// "あっあっあっ" → "あっ", "aaaaaah" → "aaah"
const shorten = (token) => token.replace(/^(.{1,3}?)\1+$/su, (m, unit) => ([...unit].length === 1 ? m.slice(0, unit.length * 3) : unit)).replace(/(.)\1{3,}/gsu, '$1$1$1');

function mergedText(texts) {
  const found = new Map();
  for (const token of texts.flatMap((x) => sounds(x) ?? [])) {
    const short = shorten(token);
    const key = normal(short).replace(/ぁ/g, 'あ').replace(/(.)\1+/gu, '$1');
    if (!found.has(key)) found.set(key, short);
  }
  const kept = [...found.values()].slice(0, KEPT);
  if (!kept.length) return texts[0]; // only descriptions such as "(rên)"
  const latin = /\p{Script=Latin}/u.test(kept[0]);
  const joined = kept.map((k) => (latin ? k.toLowerCase() : k)).join(latin ? '… ' : '…');
  return `${joined[0].toUpperCase()}${joined.slice(1)}…`;
}

function mergeRun(run) {
  if (run.length === 1) return run[0];
  const [first] = run;
  const last = run[run.length - 1];
  const sources = run.map((s) => s.sourceText?.trim());
  const merged = { ...first, endTime: Math.max(first.endTime, Math.min(last.endTime, first.startTime + SHOWN_S)) };
  if (!sources.every(Boolean)) return { ...merged, text: mergedText(run.map((s) => s.text)) };
  merged.sourceText = mergedText(sources);
  const bilingual = run.every((s) => s.text.startsWith(`${s.sourceText}\n`));
  merged.text = bilingual
    ? `${merged.sourceText}\n${mergedText(run.map((s) => s.text.slice(s.sourceText.length + 1)))}`
    : mergedText(run.map((s) => s.text));
  return merged;
}

// mode: 'keep' · 'merge' (moans close together become one short line) · 'drop'
// → { subtitles, moans: how many lines were taken together or away }; the same list when there is nothing to do
export function tidyMoans(subtitles, mode) {
  if (mode !== 'merge' && mode !== 'drop') return { subtitles, moans: 0 };
  const sorted = [...subtitles].sort((a, b) => a.startTime - b.startTime);
  const out = [];
  let run = [];
  let moans = 0;
  const flush = () => {
    if (run.length > 1) moans += run.length;
    if (run.length) out.push(mergeRun(run));
    run = [];
  };
  for (const s of sorted) {
    if (!moanLine(s)) {
      flush();
      out.push(s);
    } else if (mode === 'drop') {
      moans++;
    } else {
      const prev = run[run.length - 1];
      // Text read off the picture can sit in different places at once: only lines in the same place belong together
      if (prev && (s.startTime - prev.endTime > NEAR_S || s.x !== prev.x || s.y !== prev.y)) flush();
      run.push(s);
    }
  }
  flush();
  return moans ? { subtitles: out, moans } : { subtitles, moans: 0 };
}
