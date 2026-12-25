// Which lines of a video get a voice, and what a finished dub was made from.

import { tidyMoans } from './moans';

// Lines that are only moaning, by the rule that merges and drops them: the original has to be a moan too, or a
// translation that lost the words would take the line's voice away. Remembered per line (lines are replaced, never
// changed): the signature below is asked for on every key typed.
const moans = new WeakMap();
function isMoanLine(line) {
  if (!moans.has(line)) moans.set(line, tidyMoans([line], 'drop').moans > 0);
  return moans.get(line);
}

export const spokenLines = (subtitles, { skipMoans }) => (skipMoans ? subtitles.filter((s) => !isMoanLine(s)) : subtitles);

export const hasSpeech = (subtitles, dubbing) => spokenLines(subtitles, dubbing).some((s) => s.text?.trim());

// A dub whose signature no longer matches is out of date (text, timing or voice changed). Lines that get no voice are
// left out: retiming a moan, or the switch in a video without any, changes nothing.
export function dubSignature(subtitles, dubbing) {
  const { engine, voices, mode, speed } = dubbing;
  return JSON.stringify([engine, voices[engine], mode, speed, spokenLines(subtitles, dubbing).map((s) => [s.startTime, s.endTime, s.text])]);
}
