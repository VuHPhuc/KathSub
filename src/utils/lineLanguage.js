// Which language the lines of a video are in, and whether they still have to be translated. A translation leaves in
// each line: sourceText (the line before it), textLang (the language asked for) and machineText (its text as the
// translator left it). Projects of older versions only have the first.

// Language of subtitles nobody told us the language of, by script. Latin letters without Vietnamese marks count as
// English: the user can set the language on the import card when that is wrong.
function guessLanguage(lines) {
  const text = lines.map((l) => l.sourceText || l.text || '').join(' ').slice(0, 20000);
  const count = (re) => (text.match(re) || []).length;
  const kana = count(/[\u3040-\u30ff]/g);
  const han = count(/[\u4e00-\u9fff]/g);
  if (kana > 0 && kana * 8 >= han) return 'ja';
  if (count(/[\uac00-\ud7af]/g) > han) return 'ko';
  if (han > 0 && han * 4 >= count(/[a-z]/gi)) return 'zh';
  if (count(/[\u0e00-\u0e7f]/g) > 5) return 'th';
  if (count(/[\u0400-\u04ff]/g) > 5) return 'ru';
  return count(/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi) * 25 > text.length ? 'vi' : 'en';
}

// Of the original lines
export function sourceLanguage(item, lines, { existingSrcLang }) {
  if (item.lang) return item.lang;
  return existingSrcLang && existingSrcLang !== 'auto' ? existingSrcLang : guessLanguage(lines);
}

export const isTranslated = (lines) => lines.some((s) => s.sourceText || s.textLang);

// Whether "Start" has to translate these lines. Never a video that has a translation, into whatever language: the
// user may have corrected it, and the chosen language may be meant for the other videos of the queue.
export const needsTranslation = (item, lines, transcribe) => transcribe.targetLang !== 'none'
  && !isTranslated(lines) && sourceLanguage(item, lines, transcribe) !== transcribe.targetLang;

// Whether translating again would replace words of the user
export const handEdited = (lines) => isTranslated(lines) && lines.some((s) => s.text?.trim() && s.text !== s.machineText);
