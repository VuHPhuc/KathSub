// KathSub project files (.kathsub) and the crash-recovery autosave: JSON shape, validation, disk I/O.
// The renderer only ever sends the document; paths come from a dialog (or the fixed autosave path) in main.

const fs = require('fs');
const path = require('path');

const APP_ID = 'KathSub';
const FORMAT_VERSION = 2; // 2: picture and config. Older apps would drop them on the next save, so they refuse the file
const EXTENSION = 'kathsub';
// Image overlays are stored inline as data URLs, so a project can be a few MB; anything this big is not ours
const MAX_BYTES = 200 * 1024 * 1024;

// { app, formatVersion, appVersion, savedAt, videoPath, subtitles, overlays, picture, config }
function buildProject({ videoPath, subtitles, overlays, picture, config }, appVersion) {
  return {
    app: APP_ID,
    formatVersion: FORMAT_VERSION,
    appVersion,
    savedAt: new Date().toISOString(),
    videoPath: typeof videoPath === 'string' ? videoPath : null,
    subtitles,
    overlays,
    picture: cleanPicture(picture),
    config: cleanConfig(config),
  };
}

const inside = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;

// Crop, mirror, turn and speed of the picture. Files from before 1.6 have none; anything out of range is dropped.
function cleanPicture(p) {
  const c = p?.crop;
  const cropOk = c && inside(c.x, 0, 1) && inside(c.y, 0, 1) && inside(c.w, 0.02, 1) && inside(c.h, 0.02, 1) && c.x + c.w <= 1.001 && c.y + c.h <= 1.001;
  return {
    crop: cropOk ? { x: c.x, y: c.y, w: c.w, h: c.h } : null,
    flipH: Boolean(p?.flipH),
    flipV: Boolean(p?.flipV),
    rotate: [90, 180, 270].includes(p?.rotate) ? p.rotate : 0,
    speed: inside(p?.speed, 0.5, 2) ? p.speed : 1,
  };
}

// How the video is exported (DEFAULT_EXPORT in src/store/subtitleStore.js). What is missing or out of range is left
// out, and the app uses its own setting there: in a file of format 1 that is all of it.
const CONFIG_VALUES = {
  ratio: ['source', '16:9', '9:16', '4:5', '1:1'],
  fit: ['contain', 'cover'],
  size: ['source', '1080', '720', '480'],
  fps: ['source', '24', '30', '60'],
  burn: [true, false],
  srt: [true, false],
};
const CONFIG_VOLUMES = { origVolume: 150, dubVolume: 200 }; // highest, in %
function cleanConfig(c) {
  const out = {};
  for (const [k, allowed] of Object.entries(CONFIG_VALUES)) if (allowed.includes(c?.[k])) out[k] = c[k];
  for (const [k, max] of Object.entries(CONFIG_VOLUMES)) if (inside(c?.[k], 0, max)) out[k] = c[k];
  return out;
}

// The renderer's document before writing it: two arrays, nothing else is trusted
function isDocument(doc) {
  return Boolean(doc) && Array.isArray(doc.subtitles) && Array.isArray(doc.overlays);
}

// A number from a hand-edited file, or a numeric string ("1.5"); anything else is null
function toNumber(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

// What the app calculates with or draws. A value of another kind would only fail later, in the middle of the work.
const SUBTITLE_FIELDS = {
  text: ['text', 'sourceText', 'textLang', 'machineText', 'fontFamily', 'color', 'backgroundColor', 'outlineColor'],
  number: ['x', 'y', 'fontSize', 'outlineWidth', 'boxWidth'],
};
const OVERLAY_FIELDS = {
  text: ['type', 'content', 'label', 'color', 'backgroundColor'],
  number: ['x', 'y', 'scale', 'opacity', 'rotation'],
};

// A hand-edited or damaged file can hold stray entries: items must be objects with a usable time range;
// ids must exist and be unique (selection, undo and the timeline key on them).
// Throws { field } for a value that cannot be the text or the number it stands for; null counts as not given.
function cleanItems(list, prefix, fields) {
  const seen = new Set();
  const out = [];
  list.forEach((it, i) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return;
    const start = toNumber(it.startTime);
    const end = toNumber(it.endTime);
    if (start === null || end === null || end < start || end < 0) return;
    let id = typeof it.id === 'string' && it.id ? it.id : `${prefix}_${Date.now()}_${i}`;
    for (let n = 1; seen.has(id); n++) id = `${id.replace(/_dup\d+$/, '')}_dup${n}`;
    seen.add(id);
    const item = { ...it, id, startTime: Math.max(0, start), endTime: end };
    for (const [kind, names] of Object.entries(fields)) {
      for (const f of names) {
        if (!(f in item)) continue;
        if (item[f] === null) { delete item[f]; continue; }
        const value = kind === 'number' ? toNumber(item[f]) : typeof item[f] === 'object' ? null : String(item[f]);
        if (value === null) throw Object.assign(new Error('Wrong type'), { field: `${prefix} ${i + 1}: ${f}` });
        item[f] = value;
      }
    }
    // Where the original text is in the picture (services/ocr.js): four numbers in %, or nothing
    if ('cover' in item) {
      const { x0, y0, x1, y1 } = item.cover ?? {};
      if (![x0, y0, x1, y1].every((v) => inside(v, 0, 100)) || x1 <= x0 || y1 <= y0) delete item.cover;
    }
    // The panel and translation call .trim() on the one, the export draws the other ("undefined")
    if (prefix === 'sub') item.text ??= '';
    else item.content ??= '';
    out.push(item);
  });
  return out;
}

// → { success: true, project } | { success: false, code: 'invalidJson' | 'notProject' | 'badData' | 'badItem' | 'newerFormat', ... }
function parseProject(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return { success: false, code: 'invalidJson', error: err.message };
  }
  if (!data || typeof data !== 'object' || data.app !== APP_ID) {
    return { success: false, code: 'notProject', error: 'Not a KathSub project' };
  }
  if (!Number.isInteger(data.formatVersion) || data.formatVersion < 1) {
    return { success: false, code: 'badData', error: 'Missing formatVersion' };
  }
  if (data.formatVersion > FORMAT_VERSION) {
    // Opening it would silently drop whatever the newer version added
    return { success: false, code: 'newerFormat', detail: data.appVersion ? `v${data.appVersion}` : undefined, error: 'Saved by a newer KathSub' };
  }
  if (!Array.isArray(data.subtitles) || !Array.isArray(data.overlays)) {
    return { success: false, code: 'badData', error: 'subtitles / overlays missing' };
  }
  try {
    return {
      success: true,
      project: {
        ...data,
        videoPath: typeof data.videoPath === 'string' && data.videoPath ? data.videoPath : null,
        subtitles: cleanItems(data.subtitles, 'sub', SUBTITLE_FIELDS),
        overlays: cleanItems(data.overlays, 'ov', OVERLAY_FIELDS),
        picture: cleanPicture(data.picture),
        config: cleanConfig(data.config),
      },
    };
  } catch (err) {
    if (!err.field) throw err;
    return { success: false, code: 'badItem', detail: err.field, error: err.message };
  }
}

// → parseProject's result plus videoExists, or { success: false, code: 'notFile' | 'tooLarge' | 'empty' | 'read' }
async function readProjectFile(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) return { success: false, code: 'notFile', error: 'Not a file' };
    if (stat.size > MAX_BYTES) return { success: false, code: 'tooLarge', error: 'File too large', maxMB: MAX_BYTES / 1048576 };
    if (stat.size === 0) return { success: false, code: 'empty', error: 'Empty file' };
    const text = await fs.promises.readFile(filePath, 'utf8');
    const res = parseProject(text.replace(/^﻿/, ''));
    if (!res.success) return res;
    const videoExists = Boolean(res.project.videoPath) && fs.existsSync(res.project.videoPath);
    return { ...res, videoExists };
  } catch (err) {
    return { success: false, code: 'read', detail: err.code || err.message, error: err.message };
  }
}

// Write next to the target and rename over it: a crash mid-write never leaves a half-written project
async function writeProjectFile(filePath, project) {
  const tmp = `${filePath}.tmp`;
  try {
    const json = JSON.stringify(project);
    // Over the read limit the file could never be opened again: refuse instead of writing it
    if (Buffer.byteLength(json, 'utf8') > MAX_BYTES) {
      return { success: false, code: 'tooLarge', error: 'Project too large', maxMB: MAX_BYTES / 1048576 };
    }
    await fs.promises.writeFile(tmp, json, 'utf8');
    await fs.promises.rename(tmp, filePath);
    return { success: true };
  } catch (err) {
    fs.promises.unlink(tmp).catch(() => {});
    return { success: false, code: 'write', detail: err.code || err.message, error: err.message };
  }
}

module.exports = { buildProject, isDocument, parseProject, readProjectFile, writeProjectFile, FORMAT_VERSION, EXTENSION, MAX_BYTES };
