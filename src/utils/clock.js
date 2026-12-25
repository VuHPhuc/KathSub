// "1:23.4" / "83.4" / "1:02:03" → seconds, or null when it is not a time
export function parseClock(text) {
  const parts = String(text).trim().replace(',', '.').split(':').map((p) => (p.trim() ? Number(p) : NaN));
  if (parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((sum, n) => sum * 60 + n, 0);
}

// 83.4 → "1:23.4"
export function formatClock(seconds) {
  const tenths = Math.max(0, Math.round(seconds * 10));
  const h = Math.floor(tenths / 36000);
  const m = Math.floor((tenths % 36000) / 600);
  const s = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
