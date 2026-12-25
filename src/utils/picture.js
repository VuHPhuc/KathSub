// Edits of the picture itself, part of the document: crop (fractions of the source), mirror, turn clockwise, speed.
// electron/services/render.js (pictureFilters) applies the same steps in the same order to the export.

export const DEFAULT_PICTURE = Object.freeze({ crop: null, flipH: false, flipV: false, rotate: 0, speed: 1 });

export const isPlain = (p) => !p.crop && !p.flipH && !p.flipV && !p.rotate;

// Size of the source once cropped and turned
export function pictureSize({ w, h }, { crop, rotate }) {
  const cw = w * (crop?.w ?? 1);
  const ch = h * (crop?.h ?? 1);
  return rotate % 180 ? { w: ch, h: cw } : { w: cw, h: ch };
}

// CSS for a window of the cropped size, turned and mirrored in the middle of `frame`, and for the full video behind it
export function pictureStyles(source, picture, frame, fit) {
  const size = pictureSize(source, picture);
  if (!(size.w > 0) || !(frame.w > 0)) return { window: { display: 'none' }, video: {} };
  const k = (fit === 'cover' ? Math.max : Math.min)(frame.w / size.w, frame.h / size.h);
  const { x, y, w, h } = picture.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const full = { w: source.w * k, h: source.h * k };
  return {
    window: {
      width: full.w * w,
      height: full.h * h,
      transform: `translate(-50%, -50%) rotate(${picture.rotate}deg) scale(${picture.flipH ? -1 : 1}, ${picture.flipV ? -1 : 1})`,
    },
    video: { width: full.w, height: full.h, left: -full.w * x, top: -full.h * y },
  };
}
