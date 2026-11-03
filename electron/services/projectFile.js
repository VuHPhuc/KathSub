// KathSub project files (.kathsub) and the crash-recovery autosave: JSON shape, validation, disk I/O.
// The renderer only ever sends the document; paths come from a dialog (or the fixed autosave path) in main.

const fs = require('fs');
const path = require('path');

const APP_ID = 'KathSub';
const FORMAT_VERSION = 1;
const EXTENSION = 'kathsub';
// Image overlays are stored inline as data URLs, so a project can be a few MB; anything this big is not ours
const MAX_BYTES = 200 * 1024 * 1024;

// { app, formatVersion, appVersion, savedAt, videoPath, subtitles, overlays }
function buildProject({ videoPath, subtitles, overlays }, appVersion) {
  return {
    app: APP_ID,
    formatVersion: FORMAT_VERSION,
    appVersion,
    savedAt: new Date().toISOString(),
    videoPath: typeof videoPath === 'string' ? videoPath : null,
    subtitles,
    overlays,
  };
}

// The renderer's document before writing it: two arrays, nothing else is trusted
function isDocument(doc) {
  return Boolean(doc) && Array.isArray(doc.subtitles) && Array.isArray(doc.overlays);
}

// A time from a hand-edited file: a number, or a numeric string ("1.5"); anything else is not a time
function toTime(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

// Text fields reach .trim() / rendering: a number or boolean becomes its text, anything else empty
function toText(v) {
  if (typeof v === 'string') return v;
  return typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
}

// A hand-edited or damaged file can hold stray entries: items must be objects with a usable time range;
// ids must exist and be unique (selection, undo and the timeline key on them); text fields must be strings.
// textFields: the string fields this kind of item carries.
function cleanItems(list, prefix, textFields) {
  const seen = new Set();
  const out = [];
  list.forEach((it, i) => {
    if (!it || typeof it !== 'object' || Array.isArray(it)) return;
    const start = toTime(it.startTime);
    const end = toTime(it.endTime);
    if (start === null || end === null || end < start || end < 0) return;
    let id = typeof it.id === 'string' && it.id ? it.id : `${prefix}_${Date.now()}_${i}`;
    for (let n = 1; seen.has(id); n++) id = `${id.replace(/_dup\d+$/, '')}_dup${n}`;
    seen.add(id);
    const item = { ...it, id, startTime: Math.max(0, start), endTime: end };
    for (const f of textFields) if (f in item) item[f] = toText(item[f]);
    out.push(item);
  });
  return out;
}

// → { success: true, project } | { success: false, code: 'invalidJson' | 'notProject' | 'badData' | 'newerFormat', ... }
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
  return {
    success: true,
    project: {
      ...data,
      videoPath: typeof data.videoPath === 'string' && data.videoPath ? data.videoPath : null,
      // Subtitles always get a text (the panel and translation call .trim() on it)
      subtitles: cleanItems(data.subtitles.map((s) => (s && typeof s === 'object' ? { text: '', ...s } : s)), 'sub', ['text', 'sourceText']),
      overlays: cleanItems(data.overlays, 'ov', ['content', 'label']),
    },
  };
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
