import { readingSpeedOf } from '../../utils/readingSpeed';

// Reading speed of a line, counted once per version of it and shared by the list and the timeline: counting every line
// again on each key press took longer than drawing the result. Lines are never changed in place, so the object is the key.
let cache = new WeakMap();
let cachedLimits = null;

export function lineSpeed(sub, limits) {
  if (limits !== cachedLimits) {
    cache = new WeakMap();
    cachedLimits = limits;
  }
  let info = cache.get(sub);
  if (!info) {
    info = readingSpeedOf(sub, limits);
    cache.set(sub, info);
  }
  return info;
}
