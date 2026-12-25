// Fills public/fonts from a folder of the official static TTFs: node scripts/prepare-fonts.mjs <folder>
//
// The same files serve the editor (@font-face in src/index.css) and the export (libass, `fontsdir` in
// electron/services/render.js). libass takes the height of a line from OS/2 usWinAscent + usWinDescent, Chromium from
// the hhea table; where they differ, the letters burned into the video are smaller than the ones in the preview
// (22 % for Montserrat). So the two usWin values are set to the hhea ones. Nothing else in the fonts is touched.
//
// A font with a Reserved Font Name may not be changed and keep its name (OFL §3): it is copied byte for byte, and
// LINE_EM in src/utils/subtitleLayout.js follows its usWin values instead.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FAMILIES = {
  BeVietnamPro: ['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold', 'Italic', 'BoldItalic'],
  Montserrat: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
  Oswald: ['Regular', 'Bold'],
  PlayfairDisplay: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
  Roboto: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
};
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'fonts');

// ─── TrueType ────────────────────────────────────────────────────────────────

function readTables(font) {
  if (font.readUInt32BE(0) !== 0x00010000) throw new Error('not a TrueType font');
  const tables = {};
  for (let i = 0; i < font.readUInt16BE(4); i++) {
    const entry = 12 + 16 * i;
    tables[font.toString('latin1', entry, entry + 4)] = {
      entry, offset: font.readUInt32BE(entry + 8), length: font.readUInt32BE(entry + 12),
    };
  }
  for (const tag of ['head', 'hhea', 'OS/2', 'name']) if (!tables[tag]) throw new Error(`no ${tag} table`);
  return tables;
}

// Sum of big-endian 32-bit words, the tail padded with zeros
function checksum(buf, offset, length) {
  let sum = 0;
  for (let i = 0; i < length; i += 4) {
    let word = 0;
    for (let b = 0; b < 4; b++) word = word * 256 + (i + b < length ? buf[offset + i + b] : 0);
    sum = (sum + word) % 0x100000000;
  }
  return sum;
}

// Windows (UTF-16) strings of the name table by id: 0 copyright, 5 version
function readNames(font, { offset }) {
  const strings = offset + font.readUInt16BE(offset + 4);
  const names = {};
  for (let i = 0; i < font.readUInt16BE(offset + 2); i++) {
    const rec = offset + 6 + 12 * i;
    if (font.readUInt16BE(rec) !== 3) continue;
    const start = strings + font.readUInt16BE(rec + 10);
    names[font.readUInt16BE(rec + 6)] ??= Buffer.from(font.subarray(start, start + font.readUInt16BE(rec + 8))).swap16().toString('utf16le');
  }
  return names;
}

const lineHeights = (font, t) => {
  const em = font.readUInt16BE(t.head.offset + 18);
  return {
    win: (font.readUInt16BE(t['OS/2'].offset + 74) + font.readUInt16BE(t['OS/2'].offset + 76)) / em,
    hhea: (font.readInt16BE(t.hhea.offset + 4) - font.readInt16BE(t.hhea.offset + 6)) / em,
  };
};

function alignWinMetrics(source) {
  const font = Buffer.from(source);
  const t = readTables(font);
  const os2 = t['OS/2'];
  font.writeUInt16BE(font.readInt16BE(t.hhea.offset + 4), os2.offset + 74);  // usWinAscent
  font.writeUInt16BE(-font.readInt16BE(t.hhea.offset + 6), os2.offset + 76); // usWinDescent, positive downwards
  font.writeUInt32BE(checksum(font, os2.offset, os2.length), os2.entry + 4);
  font.writeUInt32BE(0, t.head.offset + 8); // checkSumAdjustment counts as 0 while summing the file
  font.writeUInt32BE((0xB1B0AFBA - checksum(font, 0, font.length) + 0x100000000) % 0x100000000, t.head.offset + 8);
  return font;
}

// ─── Build ───────────────────────────────────────────────────────────────────

function build(from) {
  const files = new Map();
  const table = [];
  for (const [family, styles] of Object.entries(FAMILIES)) {
    const licence = fs.readFileSync(path.join(from, `${family}-OFL.txt`));
    files.set(`${family}-OFL.txt`, licence);
    // The licence text itself defines the term, so only the copyright lines above it count
    const copyright = licence.toString('utf8').split('This Font Software is licensed')[0];
    let row;
    for (const style of styles) {
      const name = `${family}-${style}.ttf`;
      const source = fs.readFileSync(path.join(from, name));
      try {
        const t = readTables(source);
        const names = readNames(source, t.name);
        const reserved = /reserved font name/i.test(copyright + (names[0] || ''));
        files.set(name, reserved ? source : alignWinMetrics(source));
        const { win, hhea } = lineHeights(source, t);
        row ??= `${family.padEnd(16)} ${(names[5] || '?').split(';')[0].padEnd(14)} ${reserved
          ? `giữ nguyên từng byte (Reserved Font Name), usWin = ${win.toFixed(3)} em`
          : `usWin = hhea = ${hhea.toFixed(3)} em`}`;
      } catch (err) {
        throw new Error(`${name}: ${err.message}`);
      }
    }
    table.push(row);
  }
  files.set('README.txt', Buffer.from(`Font đi kèm KathSub, dùng cho giao diện, bản xem trước và chữ in vào video.

Nguồn: bản TTF tĩnh chính thức của Google Fonts (https://fonts.google.com).
Giấy phép: SIL Open Font License 1.1, bản quyền của từng họ nằm trong <Họ>-OFL.txt.

Chỗ đã chỉnh (scripts/prepare-fonts.mjs): chỉ hai số usWinAscent / usWinDescent trong bảng OS/2 được đặt
bằng ascender / descender của bảng hhea, để chữ trong video xuất ra cùng cỡ với bản xem trước.
Nét chữ, tên font và bản quyền giữ nguyên.

${table.join('\n')}
`, 'utf8'));
  return files;
}

const from = process.argv[2];
if (!from) {
  console.error('Usage: node scripts/prepare-fonts.mjs <folder with the official TTF and OFL files>');
  process.exit(1);
}
try {
  const files = build(path.resolve(from)); // everything is read and checked before anything is written
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, data] of files) fs.writeFileSync(path.join(OUT, name), data);
  console.log(files.get('README.txt').toString('utf8').trim().split('\n').slice(-Object.keys(FAMILIES).length).join('\n'));
  console.log(`${files.size} files -> ${path.normalize(OUT)}`);
} catch (err) {
  console.error(`prepare-fonts: ${err.message}`);
  process.exit(1);
}
