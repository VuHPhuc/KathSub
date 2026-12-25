// Subtitle text → text a voice can read. The offline voices only know letters: digits and symbols are dropped
// silently, so "có 25 người" would be spoken "có người". Vietnamese numbers are written out here.

const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
const SCALES = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ'];

// 0..999; full = say the hundreds even when they are zero ("không trăm lẻ năm" inside 1 005)
function readTriple(n, full) {
  const h = Math.floor(n / 100);
  const t = Math.floor((n % 100) / 10);
  const u = n % 10;
  const out = [];
  if (h || full) out.push(DIGITS[h], 'trăm');
  if (t === 0) {
    if (u) out.push(...(out.length ? ['lẻ'] : []), DIGITS[u]);
  } else {
    out.push(...(t === 1 ? ['mười'] : [DIGITS[t], 'mươi']));
    if (u === 1 && t > 1) out.push('mốt');
    else if (u === 5) out.push('lăm');
    else if (u) out.push(DIGITS[u]);
  }
  return out.join(' ');
}

function readInteger(digits) {
  const clean = digits.replace(/^0+(?=\d)/, '');
  // Phone numbers, codes: leading zero or too long to be a quantity → digit by digit
  if (digits.length > 18 || (digits.length > 1 && digits[0] === '0')) return [...digits].map((d) => DIGITS[d]).join(' ');
  if (clean === '0') return DIGITS[0];
  const groups = [];
  for (let i = clean.length; i > 0; i -= 3) groups.unshift(Number(clean.slice(Math.max(0, i - 3), i)));
  return groups
    .map((g, i) => (g ? `${readTriple(g, i > 0)} ${SCALES[groups.length - 1 - i]}`.trim() : ''))
    .filter(Boolean)
    .join(' ');
}

function numbersToVietnamese(text) {
  return text
    .replace(/(\d{1,2})\s?[h:](\d{2})(?!\d)/g, (m, h, min) => `${h} giờ ${Number(min) ? min.replace(/^0/, '') : ''}`)
    .replace(/(\d{1,2})h(?![\p{L}\d])/gu, '$1 giờ')
    .replace(/\d{1,3}(?:[.,]\d{3})+(?!\d)/g, (m) => m.replace(/[.,]/g, '')) // 1.000.000 → 1000000
    .replace(/(\d+)[.,](\d+)/g, (m, a, b) => ` ${readInteger(a)} phẩy ${b.length > 2 || b[0] === '0' ? [...b].map((d) => DIGITS[d]).join(' ') : readInteger(b)} `)
    .replace(/\d+/g, (m) => ` ${readInteger(m)} `)
    .replace(/%/g, ' phần trăm ')
    .replace(/\s*\/\s*/g, ' trên ')
    .replace(/&/g, ' và ');
}

// What to speak for a subtitle, or '' when there is nothing to say (music notes, "…", "[tiếng cười]")
function speakable(text, lang) {
  let s = String(text || '')
    .replace(/<[^>]+>|\{\\[^}]*\}/g, ' ')          // markup
    .replace(/\[[^\]]*\]|【[^】]*】|♪[^♪]*♪?/g, ' ') // sound descriptions, lyrics marks
    .replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, ' ')
    .replace(/^\s*[-–—]\s*/gm, '')
    .replace(/\r?\n/g, ' ');
  if (lang === 'vi') s = numbersToVietnamese(s);
  s = s.replace(/\s+/g, ' ').replace(/\s+([,.!?;:])/g, '$1').trim();
  return /[\p{L}\p{N}]/u.test(s) ? s : '';
}

// Bilingual lines are "original\ntranslation": only the translation is spoken
function spokenPart(sub) {
  const src = sub.sourceText?.trim();
  const text = String(sub.text || '');
  return src && text.startsWith(`${src}\n`) ? text.slice(src.length + 1) : text;
}

// A script for "read text": sentences short enough for one breath, with the pause that follows each
function splitScript(text, maxChars = 180) {
  const out = [];
  for (const para of String(text || '').split(/\r?\n+/)) {
    const sentences = para.trim().match(/[^.!?…。！？]+[.!?…。！？]*["”’)]*\s*/g) || [];
    const parts = sentences.flatMap((s) => {
      const t = s.trim();
      if (t.length <= maxChars) return t ? [t] : [];
      const chunks = [];
      let cur = '';
      for (const piece of t.split(/(?<=[,;:，、])\s*|\s+/)) {
        if (cur && cur.length + piece.length + 1 > maxChars) { chunks.push(cur); cur = piece; } else cur = cur ? `${cur} ${piece}` : piece;
      }
      return cur ? [...chunks, cur] : chunks;
    });
    parts.forEach((p, i) => out.push({ text: p, pause: i === parts.length - 1 ? 0.6 : 0.25 }));
  }
  return out;
}

module.exports = { speakable, spokenPart, splitScript, numbersToVietnamese, readInteger };
