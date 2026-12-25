// How far a line or sticker may reach: one rule for dragging a clip on the timeline and typing a time in its card.
// Clips on one track never overlap; one that already did is not forced apart, it just cannot get worse.
export const MIN_CLIP_S = 0.2;

// Free room of a clip that was at orig { start, end } before this change; it always holds orig. moving: both ends go
// together, so a clip lying inside a longer one covers no more of it wherever it goes, and is free to leave.
export function clipRoom(clips, id, orig, videoDuration, moving = false) {
  let lo = 0;
  let hi = Math.max(videoDuration, orig.end);
  for (const { id: other, startTime, endTime } of clips) {
    if (other === id || (moving && startTime <= orig.start && endTime >= orig.end)) continue;
    if (startTime < orig.start) lo = Math.max(lo, Math.min(endTime, orig.start));
    if (endTime > orig.end) hi = Math.min(hi, Math.max(startTime, orig.end));
  }
  return { lo, hi };
}

const ms = (seconds) => Math.round(seconds * 1000) / 1000; // 3.3 - 0.2 is 3.0999999999999996
export const boundStart = (time, room, orig) => Math.max(room.lo, Math.min(ms(orig.end - MIN_CLIP_S), time));
export const boundEnd = (time, room, orig) => Math.min(room.hi, Math.max(ms(orig.start + MIN_CLIP_S), time));

// The whole clip moved to start at time. → { startTime, endTime }
export function boundMove(time, room, orig) {
  const length = orig.end - orig.start;
  const startTime = Math.max(room.lo, ms(Math.min(room.hi - length, time)));
  return { startTime, endTime: Math.min(room.hi, ms(startTime + length)) };
}
