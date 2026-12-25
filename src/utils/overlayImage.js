// Stickers as PNG for the export. Drawn for a picture whose short side is 1080 px (electron/services/render.js
// scales them to the real one) with the same proportions as the preview (SubtitleOverlay.jsx).

// Editor sizes (font size, sticker size) are in units of 1080 / UNIT per short side, preview and export alike
export const UNIT = 2.2;
export const STICKER_BASE = 48; // editor units at scale 1
export const BADGE_FONT = 16;
export const BADGE_PAD_Y = 4;
export const BADGE_PAD_X = 10;
export const BADGE_COLOR = '#e50914';

const loadImage = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('Không đọc được ảnh nhãn dán'));
  img.src = src;
});

const EMOJI_FONT = '"Segoe UI Emoji", "Apple Color Emoji", sans-serif';

async function drawing(ov) {
  const px = UNIT * (ov.scale || 1.2);
  if (ov.type === 'image') {
    const img = await loadImage(ov.content);
    const w = STICKER_BASE * px;
    const h = w * ((img.naturalHeight || 1) / (img.naturalWidth || 1));
    return { w, h, draw: (ctx) => ctx.drawImage(img, -w / 2, -h / 2, w, h) };
  }
  const measure = document.createElement('canvas').getContext('2d');
  if (ov.type === 'badge') {
    const size = BADGE_FONT * px;
    const font = `700 ${size}px "Be Vietnam Pro", ${EMOJI_FONT}`;
    // Unlike the page, a canvas does not wait for a font: it would measure and draw the label in another one
    await document.fonts.load(font, ov.content).catch((err) => console.warn('[overlayImage] label font not loaded:', err));
    measure.font = font;
    const w = measure.measureText(ov.content).width + 2 * BADGE_PAD_X * px;
    const h = size * 1.3 + 2 * BADGE_PAD_Y * px;
    return {
      w, h,
      draw: (ctx) => {
        ctx.fillStyle = BADGE_COLOR;
        ctx.beginPath();
        ctx.roundRect(-w / 2, -h / 2, w, h, 6 * px);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = font;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ov.content, 0, size * 0.05);
      },
    };
  }
  const size = STICKER_BASE * px;
  const font = `${size}px ${EMOJI_FONT}`;
  measure.font = font;
  const w = Math.max(size, measure.measureText(ov.content).width) * 1.15; // room for glyphs drawn past their box
  const h = size * 1.4;
  return {
    w, h,
    draw: (ctx) => {
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ov.content, 0, 0);
    },
  };
}

async function overlayPng(ov) {
  const { w, h, draw } = await drawing(ov);
  const angle = ((ov.rotation || 0) * Math.PI) / 180;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(Math.abs(w * Math.cos(angle)) + Math.abs(h * Math.sin(angle))) || 1;
  canvas.height = Math.ceil(Math.abs(w * Math.sin(angle)) + Math.abs(h * Math.cos(angle))) || 1;
  const ctx = canvas.getContext('2d');
  ctx.globalAlpha = ov.opacity ?? 1;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(angle);
  draw(ctx);
  return canvas.toDataURL('image/png');
}

// Overlays in the form render-video / split-video take
export const exportOverlays = (overlays) => Promise.all(overlays.map(async (ov) => ({
  x: ov.x, y: ov.y, startTime: ov.startTime, endTime: ov.endTime, imageDataUrl: await overlayPng(ov),
})));
