// The folder batch jobs write into. It is chosen with a dialog and kept here in main, so the renderer only ever
// sends file names. A name that exists gets " (2)", " (3)"…: a batch never overwrites a file.
// Also how every finished video or GIF gets its name (writeOutput).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { tryUnlink } = require('./ffmpeg');

const settingsFile = () => path.join(app.getPath('userData'), 'workspace.json');
let current = null;

function savedDir() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).outputDir;
    return typeof saved === 'string' && path.isAbsolute(saved) ? saved : null;
  } catch (_) {
    return null; // first run
  }
}

// Folders to write into, best first: the user's choice, then KathSub in a folder of the user. app.getPath throws when
// Windows has no Videos folder.
function outputDirs() {
  current ??= savedDir();
  const dirs = current ? [current] : [];
  for (const name of ['videos', 'documents', 'home']) {
    try {
      dirs.push(path.join(app.getPath(name), 'KathSub'));
    } catch (_) { /* the next one */ }
  }
  return dirs;
}

// The folder files should go to, to show it. Does not look at the disk: a network folder whose server is off takes 20 s
// to answer. Creates nothing either: only opening the app must not leave an empty folder behind.
const getOutputDir = () => outputDirs()[0] ?? path.join(os.homedir(), 'KathSub');

// The folder files do go to, created if need be: the next one when the first is gone (USB drive, network). It serves
// again once it is back.
async function makeOutputDir() {
  let failure;
  for (const dir of outputDirs()) {
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      return dir;
    } catch (err) {
      failure = err;
      console.warn('[Output] Folder not usable:', err.message);
    }
  }
  throw failure ?? new Error('Không có thư mục nào để lưu kết quả');
}

function setOutputDir(dir) {
  current = path.resolve(dir);
  try {
    fs.writeFileSync(settingsFile(), JSON.stringify({ outputDir: current }), 'utf8');
  } catch (err) {
    console.warn('[Output] Could not remember the folder:', err.message);
  }
  return current;
}

const NAME_MAX = 140;
const NAME_TAIL = 20;

// Characters Windows refuses, trailing dots and device names. Long titles are shortened in the middle so the path stays
// usable: the end tells files apart ("_p1", "_p2", "_KathSub"). Half an emoji at the cut is dropped.
function safeName(name) {
  let base = String(name || '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim();
  if (base.length > NAME_MAX) {
    base = `${base.slice(0, NAME_MAX - NAME_TAIL - 1).replace(/[\ud800-\udbff]$/, '')}…${base.slice(-NAME_TAIL).replace(/^[\udc00-\udfff]/, '')}`;
  }
  return !base || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base) ? `video_${base}` : base;
}

// "name.ext", or the first of "name (2).ext", "name (3).ext"… that is neither on the disk nor in `taken`
function freePath(dir, name, ext, taken) {
  let file = path.join(dir, `${name}${ext}`);
  for (let n = 2; fs.existsSync(file) || taken?.has(file.toLowerCase()); n++) file = path.join(dir, `${name} (${n})${ext}`);
  return file;
}

// Full paths for `names` + `ext` in the output folder that no file has yet, each one different
async function reservePaths(names, ext) {
  const dir = await makeOutputDir();
  const taken = new Set();
  return names.map((name) => {
    const file = freePath(dir, safeName(name), ext, taken);
    taken.add(file.toLowerCase());
    return file;
  });
}

const reservePath = async (name, ext) => (await reservePaths([name], ext))[0];

// The same beside the video the file is made from. Where nothing can be written (a DVD, a read-only share) it goes to
// the output folder. Tried with a real file: Windows does not tell otherwise.
async function reserveBeside(source, name, ext) {
  const dir = path.dirname(path.resolve(source));
  const trial = path.join(dir, `.kathsub_${process.pid}_${Date.now()}.tmp`);
  try {
    await fs.promises.writeFile(trial, '', { flag: 'wx' });
    await fs.promises.unlink(trial);
    return freePath(dir, safeName(name), ext);
  } catch (err) {
    console.warn('[Output] Cannot write beside the video:', err.message);
    return reservePath(name, ext);
  }
}

// One file behind two paths, however they are written: case, slashes, short 8.3 names, links
function sameFile(a, b) {
  if (path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()) return true;
  try {
    const [x, y] = [a, b].map((p) => fs.statSync(p, { bigint: true }));
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev; // 0: a file system without file numbers
  } catch (_) {
    return false; // the output does not exist yet
  }
}

// Gives the finished file its name → the path it really has. Windows refuses while a program has the old file open: a
// virus scanner lets go in a moment, a player does not. The work of an export is then kept under another name.
async function moveInto(partial, target) {
  const { dir, name, ext } = path.parse(target);
  for (let attempt = 1; ; attempt++) {
    const file = attempt <= 3 ? target : freePath(dir, name, ext);
    try {
      await fs.promises.rename(partial, file);
      return file;
    } catch (err) {
      if (!fs.existsSync(partial)) throw err;
      if (attempt === 6) return partial;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}

// write(partial) makes the file under a temporary name beside outputPath and returns { success, … }; the real name only
// appears once it is complete. source: the video it is made from, never overwritten.
// → { success, outputPath } with the path written, which can differ from the one asked for · or what write() returned
async function writeOutput(outputPath, source, write) {
  const target = path.resolve(outputPath);
  if (sameFile(target, source)) {
    return { success: false, code: 'sameFile', error: 'Không thể ghi đè lên chính video gốc. Hãy chọn tên khác hoặc thư mục khác.' };
  }
  const { dir, name, ext } = path.parse(target);
  const partial = freePath(dir, `${name}.part`, ext || '.mp4');
  try {
    const res = await write(partial);
    if (res.success) return { success: true, outputPath: await moveInto(partial, target) };
    tryUnlink(partial);
    return res;
  } catch (err) {
    tryUnlink(partial);
    return { success: false, error: err.message };
  }
}

module.exports = { getOutputDir, makeOutputDir, setOutputDir, safeName, reservePath, reservePaths, reserveBeside, writeOutput };
