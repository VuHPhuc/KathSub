// How a subtitle is laid out: once for the preview (SubtitleOverlay.jsx) and for the text burned into the video, which
// must break into the same lines. libass cannot be left to do that: it adds up widths differently and never breaks
// Chinese or Japanese, so the export gets the text with the lines the browser made (electron/services/ffmpeg.js buildASS).

import { DEFAULT_BOX_WIDTH } from '../store/subtitleStore';
import { UNIT } from './overlayImage';
import { pictureSize } from './picture';

// The export works on a picture whose short side is 1080. px per such unit in a picture of this size:
export const pxPerUnit = (dims) => Math.min(dims.w, dims.h) / 1080;

// A font size in a subtitle file is the height of a line, in CSS it is the em. Line height in em as libass takes it:
// usWinAscent + usWinDescent of the font. In public/fonts that equals the hhea height, except for Playfair Display.
const LINE_EM = {
  Montserrat: 1.219, 'Be Vietnam Pro': 1.265, Roboto: 1.172, Oswald: 1.482, 'Playfair Display': 1.41, Arial: 1.117,
  Impact: 1.22, 'Segoe UI': 1.33, 'Trebuchet MS': 1.16, Tahoma: 1.207,
};

// Styles of .subtitle-box and .subtitle-text (the rest is in index.css) in a picture of w×h px
export function subtitleStyles(sub, dims) {
  const { fontSize, fontFamily, color, backgroundColor, bold, italic, outlineColor, outlineWidth, hasBox } = sub;
  const u = pxPerUnit(dims);
  const linePx = (fontSize || 24) * UNIT * u;
  const outline = (outlineWidth ? Math.round(outlineWidth * 1.5) : 3) * u; // \bord in buildASS
  return {
    box: { maxWidth: `${((sub.boxWidth ?? DEFAULT_BOX_WIDTH) / 100) * dims.w}px` },
    text: {
      fontFamily: fontFamily ? `"${fontFamily}", sans-serif` : 'Montserrat, sans-serif',
      fontSize: `${linePx / (LINE_EM[fontFamily] ?? 1.2)}px`,
      lineHeight: `${linePx}px`,
      color: color || '#ffffff',
      fontWeight: bold ? '700' : '400',
      fontStyle: italic ? 'italic' : 'normal',
      ...(hasBox
        ? { backgroundColor: backgroundColor || '#000000', padding: `${10 * u}px` }
        // Half the stroke lies under the letter, so twice the width shows as much as the export's outline
        : { WebkitTextStroke: `${2 * outline}px ${outlineColor || '#000000'}`, paintOrder: 'stroke fill', textShadow: `${u}px ${u}px ${u}px rgba(0,0,0,0.6)` }),
    },
  };
}

// ─── Original text under a translation ───────────────────────────────────────

// What the picture is shown in: info = its size (media-info), config = { ratio, fit } of the export
export function frameView(info, picture, { ratio, fit }) {
  const size = info?.width > 0 && info.height > 0 ? pictureSize({ w: info.width, h: info.height }, picture) : null;
  const [w, h] = String(ratio).split(':').map(Number);
  return { size, frame: w > 0 && h > 0 ? { w, h } : null, picture, fit };
}

// The rectangle that hides the original text (cover, % of the source, from services/ocr.js) under a subtitle with a
// background box, in % of the frame. null: no box, or the subtitle is not on the original text.
export function coverOf(sub, { size, frame, picture, fit }) {
  if (!sub.hasBox || !sub.cover || (frame && !size)) return null;
  // Share of the frame the picture takes; more than 1 when it is cut to fill the frame
  const k = frame ? (fit === 'cover' ? Math.max : Math.min)(frame.w / size.w, frame.h / size.h) : 1;
  const share = frame ? { w: (size.w * k) / frame.w, h: (size.h * k) / frame.h } : { w: 1, h: 1 };
  const crop = picture.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  // Cropped, mirrored and turned as in picture.js, seen from the middle
  const at = (x, y) => {
    let u = (x / 100 - crop.x) / crop.w - 0.5;
    let v = (y / 100 - crop.y) / crop.h - 0.5;
    if (picture.flipH) u = -u;
    if (picture.flipV) v = -v;
    for (let turn = picture.rotate; turn > 0; turn -= 90) [u, v] = [-v, u];
    return [u * share.w, v * share.h].map((c) => Math.max(0, Math.min(100, 50 + 100 * c)));
  };
  const [ax, ay] = at(sub.cover.x0, sub.cover.y0);
  const [bx, by] = at(sub.cover.x1, sub.cover.y1);
  const box = { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
  const { x = 50, y = 84 } = sub;
  return x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1 ? box : null;
}

// ─── Lines of the export ─────────────────────────────────────────────────────

// The lines on screen of a laid out text node, as [start, end) in its text
function linesOf(node) {
  const range = document.createRange();
  const topOf = (i) => {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const rects = range.getClientRects();
    return rects.length ? rects[rects.length - 1].top : -Infinity;
  };
  const lines = [];
  let start = 0;
  for (const typed of node.data.split('\n')) {
    const end = start + typed.length;
    let from = start;
    do {
      // Last character still on the line of `from`; tops only grow, so halve the rest until it is found
      let last = end - 1;
      if (from < last) {
        const limit = topOf(from) + 1;
        if (topOf(last) > limit) {
          let lo = from;
          while (lo < last) {
            const mid = Math.ceil((lo + last) / 2);
            if (topOf(mid) > limit) last = mid - 1; else lo = mid;
          }
        }
      }
      const next = last + 1;
      // The blank a line was broken at does not count in centring
      lines.push([from, next < end ? from + node.data.slice(from, next).trimEnd().length : next]);
      from = next;
    } while (from < end);
    start = end + 1;
  }
  return lines;
}

// Blank between the longest line and the edge of the background box, in units of the export. Read line by line: one read
// for the whole text comes in pieces where it has a tab, a \r or a second writing direction.
function boxPadOf(node, lines, dims) {
  const range = document.createRange();
  const widths = lines.map(([start, end]) => {
    range.setStart(node, start);
    range.setEnd(node, end);
    return range.getBoundingClientRect().width;
  });
  const pad = (node.parentElement.getBoundingClientRect().width - Math.max(...widths)) / 2 / pxPerUnit(dims);
  return Math.max(10, Number(pad.toFixed(1)));
}

// Loads the fonts and lays every subtitle out in one hidden picture of w×h, as the preview does. Returns what changes
// in each for the export
async function layOut(subtitles, dims) {
  const styles = subtitles.map((sub) => subtitleStyles(sub, dims));
  const fonts = new Set(styles.map(({ text: s }) => `${s.fontStyle} ${s.fontWeight} 20px ${s.fontFamily}`));
  await Promise.all([...fonts].map((font) => document.fonts.load(font)));

  const host = document.createElement('div');
  host.className = 'subtitle-overlay';
  Object.assign(host.style, { inset: 'auto', left: '0', top: '0', width: `${dims.w}px`, height: `${dims.h}px`, visibility: 'hidden', overflow: 'hidden', zIndex: '-1' });
  const nodes = subtitles.map((sub, i) => {
    const box = document.createElement('div');
    const span = document.createElement('span');
    box.className = 'subtitle-box';
    span.className = 'subtitle-text';
    Object.assign(box.style, styles[i].box);
    Object.assign(span.style, styles[i].text);
    box.append(span);
    host.append(box);
    return span.appendChild(document.createTextNode(sub.text));
  });
  document.body.append(host);
  try {
    // Only reads: the browser lays out once for all of them
    return nodes.map((node, i) => {
      const lines = linesOf(node);
      const text = lines.map(([start, end]) => node.data.slice(start, end)).join('\n');
      // Text that wraps by itself has a box as wide as the subtitle may be; otherwise the box fits the longest line
      const wideBox = subtitles[i].hasBox && lines.length > node.data.split('\n').length;
      return { text, ...(wideBox && { boxPad: boxPadOf(node, lines, dims) }) };
    });
  } finally {
    host.remove();
  }
}

// Copies of the subtitles for render-video, broken into the lines of the preview. wrapped: libass keeps these lines.
// Should measuring fail, the subtitles go out as they are and libass breaks them, a word off here and there.
// cover: only where the original text is to be hidden, in % of the frame.
export async function burnSubtitles(subtitles, { videoPath, picture, ratio, fit }) {
  if (!subtitles.length) return subtitles;
  let placed = subtitles.map(({ cover, ...sub }) => sub);
  try {
    let [w, h] = String(ratio).split(':').map(Number);
    const fixed = w > 0 && h > 0;
    if (!fixed || subtitles.some((sub) => sub.hasBox && sub.cover)) {
      const info = await window.electron.mediaInfo(videoPath);
      if (!(info?.width > 0 && info.height > 0)) throw new Error(info?.error || 'unknown picture size');
      if (!fixed) ({ w, h } = pictureSize({ w: info.width, h: info.height }, picture)); // 'source'
      const view = frameView(info, picture, { ratio, fit });
      placed = placed.map((sub, i) => {
        const cover = coverOf(subtitles[i], view);
        return cover ? { ...sub, cover } : sub;
      });
    }
    // At the size the preview has in this window (VideoPlayer.jsx fits it into .stage): the browser rounds widths to
    // 1/64 px, so a line that only just fits may break at another size. Elsewhere in the app at the size of the export.
    const stage = document.querySelector('.video-player .stage');
    const k = stage?.clientWidth && stage.clientHeight
      ? Math.min(stage.clientWidth / w, stage.clientHeight / h)
      : 1080 / Math.min(w, h);
    const measured = await layOut(subtitles, { w: w * k, h: h * k });
    return placed.map((sub, i) => ({ ...sub, ...measured[i], wrapped: true }));
  } catch (err) {
    console.warn('[subtitleLayout] lines not measured, left to libass:', err);
    return placed;
  }
}
