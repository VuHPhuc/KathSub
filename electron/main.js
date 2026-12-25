const { app, BrowserWindow, ipcMain, dialog, protocol, net } = require('electron');
const path = require('path');
const fs   = require('fs');
const { Readable } = require('stream');
const { pathToFileURL } = require('url');

const isDev = process.env.NODE_ENV === 'development';

// ── Register media:// scheme as standard, secure, and streamable ─────────────
// MUST be called before app.ready for HTML5 video range requests to work!
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'media',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

let mainWindow = null;
let closing = false; // the window is on its way out: no new job starts (runJob)

// How long closing the window may wait for the renderer's last autosave (a hung renderer must not block it)
const CLOSE_FLUSH_MS = 2000;

// One running instance: two windows would share one autosave file, and the second would offer the first
// one's live work as a "crashed session" and could delete it. A second launch focuses the first window.
const isPrimaryInstance = app.requestSingleInstanceLock();
if (!isPrimaryInstance) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

let updaterService = null;
try {
  updaterService = require('./services/updater');
} catch (err) {
  console.error('[Updater] Failed to load service:', err.message);
}

function createWindow() {
  const preloadPath = path.join(__dirname, 'preload.js');
  console.log('[Main] Preload path:', preloadPath);
  closing = false;

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#ebe2d3', // --bg-app in src/index.css
    icon: path.join(__dirname, '../build/icon.png'),
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: false, // Allows local media playback seamlessly
    },
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // Prevent drag-and-drop navigation. The page may only load itself again (the button of the crash screen); what it was
  // waiting for then stops.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url === mainWindow?.webContents.getURL()) currentJob?.abort();
    else event.preventDefault();
  });

  // The app has one window, and links go through shell
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // Enable F12 to toggle DevTools even in production
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.key === 'F12' && input.type === 'keyDown') {
      mainWindow.webContents.toggleDevTools();
    }
  });

  // Debug crash events
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[Electron Main] Render process gone:', details);
  });
  mainWindow.webContents.on('preload-error', (event, path, error) => {
    console.error('[Electron Main] Preload error at path:', path, 'Error:', error);
  });
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error('[Electron Main] Page failed to load:', errorDescription, 'Code:', errorCode, 'URL:', validatedURL);
  });

  // ── Window controls ───────────────────────────────────────────────────────
  ipcMain.on('window-minimize', () => mainWindow?.minimize());
  ipcMain.on('window-maximize', () => {
    if (mainWindow?.isMaximized()) mainWindow.unmaximize();
    else mainWindow?.maximize();
  });
  ipcMain.on('window-close', () => mainWindow?.close());
  ipcMain.handle('window-mute', (event, on) => {
    event.sender.setAudioMuted(Boolean(on));
    return event.sender.isAudioMuted();
  });

  mainWindow.on('maximize',   () => mainWindow?.webContents.send('window-state', 'maximized'));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('window-state', 'normal'));
  // Before the window goes, the renderer writes its pending autosave (dirty work from the last few seconds,
  // before the 3 s debounce fired), so the next start can offer it. Never holds the close longer than the timeout.
  let flushedForClose = false;
  mainWindow.on('close', (event) => {
    // The whole job stops, not only its ffmpeg: the queue would go on to the next video, and leave half a file of it
    closing = true;
    currentJob?.abort();
    if (ffmpegService && typeof ffmpegService.cancelAll === 'function') {
      ffmpegService.cancelAll();
    }
    const win = mainWindow;
    if (flushedForClose || !win || win.webContents.isDestroyed()) return;
    event.preventDefault();
    flushedForClose = true;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ipcMain.removeListener('close-flush-done', onDone);
      if (!win.isDestroyed()) win.close();
    };
    const onDone = (e) => {
      if (e.sender !== win.webContents) return;
      // The write the renderer started has to land first, and the stopped job removes its unfinished files
      Promise.allSettled([autosaveWriting, jobEnded]).then(finish);
    };
    const timer = setTimeout(finish, CLOSE_FLUSH_MS);
    ipcMain.on('close-flush-done', onDone);
    win.webContents.send('app-closing');
  });
  mainWindow.on('closed',     () => { mainWindow = null; });
}

app.on('before-quit', () => {
  if (ffmpegService && typeof ffmpegService.cancelAll === 'function') {
    ffmpegService.cancelAll();
  }
});

process.on('uncaughtException', (err) => {
  if (err?.message?.includes('Object has been destroyed')) {
    // Cửa sổ đã đóng trong lúc IPC progress đang gửi dở, bỏ qua an toàn
    return;
  }
  console.error('[Main UncaughtException]:', err);
});

// Register media:// protocol for serving local video files with byte-range streaming (HTTP 206 Partial Content)
app.whenReady().then(() => {
  if (!isPrimaryInstance) return; // quitting: the first instance's window has the focus
  protocol.handle('media', async (request) => {
    try {
      let raw = request.url.replace(/^media:\/\/local\//i, '').replace(/^media:\/\//i, '');
      let filePath = decodeURIComponent(raw);
      // Fix Windows drive letter if colon was stripped: e.g. "D/folder" -> "D:/folder"
      if (/^[a-zA-Z]\//.test(filePath)) {
        filePath = filePath[0] + ':/' + filePath.slice(2);
      }
      filePath = path.resolve(filePath);
      if (!fs.existsSync(filePath)) {
        console.error('[media protocol] File not found on disk:', filePath);
        return new Response('File not found', { status: 404 });
      }

      const stat = fs.statSync(filePath);
      const fileSize = stat.size;
      const range = request.headers.get('range');

      const ext = path.extname(filePath).toLowerCase();
      const mimeTypes = {
        '.mp4': 'video/mp4',
        '.m4v': 'video/mp4',
        '.webm': 'video/webm',
        '.mkv': 'video/x-matroska',
        '.avi': 'video/x-msvideo',
        '.mov': 'video/quicktime',
        '.mp3': 'audio/mpeg',
        '.wav': 'audio/wav',
      };
      const contentType = mimeTypes[ext] || 'video/mp4';

      if (range) {
        // Parse HTTP Range header: e.g. "bytes=1048576-" or "bytes=0-1048576"
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10) || 0;
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunkSize = (end - start) + 1;
        const fileStream = fs.createReadStream(filePath, { start, end });

        return new Response(Readable.toWeb(fileStream), {
          status: 206,
          headers: {
            'Content-Range': `bytes ${start}-${end}/${fileSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunkSize.toString(),
            'Content-Type': contentType,
          },
        });
      } else {
        const fileStream = fs.createReadStream(filePath);
        return new Response(Readable.toWeb(fileStream), {
          status: 200,
          headers: {
            'Content-Length': fileSize.toString(),
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes',
          },
        });
      }
    } catch (err) {
      console.error('[media protocol] Error:', err);
      return new Response('File not found: ' + err.message, { status: 404 });
    }
  });

  createWindow();

  // Check for a newer release once the UI is up, so the notice has somewhere to appear
  if (updaterService) {
    updaterService.init((status) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-status', status);
    });
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => updaterService.checkForUpdates(), 3000);
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ─── File dialogs ─────────────────────────────────────────────────────────────

// Main has no access to src/locales: the renderer tells its language, and the few texts of these dialogs carry both
let english = false;
ipcMain.on('ui-language', (event, language) => { english = language === 'en'; });
const say = (vi, en) => (english ? en : vi);

ipcMain.handle('open-video', async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: say('Chọn video', 'Choose a video'),
      properties: ['openFile'],
      filters: [
        { name: 'Video', extensions: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'm4v', 'wmv', 'ts', 'mts', 'mpg', 'mpeg'] },
        { name: say('Tất cả file', 'All files'), extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  } catch (err) {
    console.error('[open-video] Error:', err);
    return null;
  }
});

// Pick a subtitle file and return its decoded text; the renderer parses it (src/utils/subtitleParser.js)
ipcMain.handle('import-subtitle', async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(win, {
      title: say('Nhập file phụ đề', 'Import a subtitle file'),
      properties: ['openFile'],
      filters: [
        { name: say('Phụ đề (SRT, VTT, ASS, SSA)', 'Subtitles (SRT, VTT, ASS, SSA)'), extensions: ['srt', 'vtt', 'ass', 'ssa'] },
        { name: say('Tất cả file', 'All files'), extensions: ['*'] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return { success: false, canceled: true };
    return await require('./services/subtitleFile').readSubtitleFile(result.filePaths[0]);
  } catch (err) {
    console.error('[import-subtitle] Error:', err);
    return { success: false, code: 'read', detail: err.code || err.message, error: err.message };
  }
});

// A subtitle file dropped on the window; same result as import-subtitle
ipcMain.handle('read-subtitle', async (event, filePath) => {
  if (typeof filePath !== 'string' || !/\.(srt|vtt|ass|ssa)$/i.test(filePath)) return { success: false, code: 'notFile', error: 'Not a subtitle file' };
  return require('./services/subtitleFile').readSubtitleFile(filePath);
});

ipcMain.handle('save-subtitle-file', async (event, defaultName) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const wanted = path.extname(defaultName || '').slice(1).toLowerCase();
    const result = await dialog.showSaveDialog(win, {
      title: say('Lưu file phụ đề', 'Save the subtitle file'),
      defaultPath: defaultName || 'subtitles.srt',
      // The format asked for comes first: Windows shows that one and adds its extension
      filters: [
        { name: 'SRT Subtitle', extensions: ['srt'] },
        { name: 'WebVTT', extensions: ['vtt'] },
        { name: 'ASS / Aegisub', extensions: ['ass'] },
      ].sort((a, b) => Number(b.extensions[0] === wanted) - Number(a.extensions[0] === wanted)),
    });
    if (result.canceled) return null;
    return result.filePath;
  } catch (err) {
    console.error('[save-subtitle-file] Error:', err);
    return null;
  }
});

ipcMain.handle('save-video-file', async (event, defaultName) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showSaveDialog(win, {
      title: say('Lưu video đã ghi phụ đề', 'Save the video with subtitles'),
      defaultPath: defaultName || 'output_with_subtitles.mp4',
      filters: [{ name: 'Video MP4', extensions: ['mp4'] }],
    });
    if (result.canceled) return null;
    return result.filePath;
  } catch (err) {
    console.error('[save-video-file] Error:', err);
    return null;
  }
});

// ─── Project files (.kathsub) & autosave ─────────────────────────────────────
// The renderer sends the document and, for "Save", the path it got back from an earlier save/open. Main only
// writes to paths a dialog returned in this session (or the fixed autosave path), never to an arbitrary one.

const projectFile = require('./services/projectFile');
const approvedProjectPaths = new Set();
const autosavePath = () => path.join(app.getPath('userData'), `autosave.${projectFile.EXTENSION}`);
const PROJECT_FILTERS = [{ name: 'KathSub Project', extensions: [projectFile.EXTENSION] }];

// An autosave still being written when a save deletes the file would bring it back; deletes wait for it
let autosaveWriting = Promise.resolve();

async function removeAutosave() {
  await autosaveWriting;
  await fs.promises.unlink(autosavePath()).catch((err) => {
    if (err.code !== 'ENOENT') console.warn('[autosave] Could not delete:', err.message);
  });
}

// { doc: { videoPath, subtitles, overlays, picture, config }, filePath?, saveAs? }
// → { success, filePath } | { canceled } | { success: false, code }
ipcMain.handle('project-save', async (event, { doc, filePath, saveAs } = {}) => {
  try {
    if (!projectFile.isDocument(doc)) return { success: false, code: 'badData', error: 'Invalid document' };
    let target = filePath ? path.resolve(filePath) : null;
    if (saveAs || !target || !approvedProjectPaths.has(target)) {
      const base = target
        ? path.basename(target)
        : `${path.basename(doc.videoPath || 'project').replace(/\.[^.]+$/, '')}.${projectFile.EXTENSION}`;
      const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
        title: say('Lưu dự án KathSub', 'Save the KathSub project'),
        defaultPath: target ? path.join(path.dirname(target), base) : base,
        filters: PROJECT_FILTERS,
      });
      if (result.canceled || !result.filePath) return { success: false, canceled: true };
      target = path.resolve(result.filePath);
      if (path.extname(target).toLowerCase() !== `.${projectFile.EXTENSION}`) {
        // "x.txt" typed in the dialog: the dialog only asked about overwriting x.txt, not the file we write
        target += `.${projectFile.EXTENSION}`;
        if (fs.existsSync(target)) {
          const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
            type: 'warning',
            buttons: say(['Ghi đè', 'Hủy'], ['Replace', 'Cancel']),
            defaultId: 1,
            cancelId: 1,
            title: 'KathSub',
            message: say(`${path.basename(target)} đã tồn tại. Ghi đè?`, `${path.basename(target)} already exists. Replace it?`),
          });
          if (response !== 0) return { success: false, canceled: true };
        }
      }
    }
    const res = await projectFile.writeProjectFile(target, projectFile.buildProject(doc, app.getVersion()));
    if (!res.success) return res;
    approvedProjectPaths.add(target);
    // This session's work is saved for real. Recovery files from earlier sessions are not touched.
    await removeAutosave();
    return { success: true, filePath: target };
  } catch (err) {
    console.error('[project-save] Error:', err);
    return { success: false, code: 'write', detail: err.code || err.message, error: err.message };
  }
});

// → { success, filePath, project, videoExists } | { canceled } | { success: false, code }
ipcMain.handle('project-open', async (event) => {
  try {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      title: say('Mở dự án KathSub', 'Open a KathSub project'),
      properties: ['openFile'],
      filters: PROJECT_FILTERS,
    });
    if (result.canceled || result.filePaths.length === 0) return { success: false, canceled: true };
    const filePath = path.resolve(result.filePaths[0]);
    const res = await projectFile.readProjectFile(filePath);
    if (!res.success) return res;
    approvedProjectPaths.add(filePath);
    return { ...res, filePath };
  } catch (err) {
    console.error('[project-open] Error:', err);
    return { success: false, code: 'read', detail: err.code || err.message, error: err.message };
  }
});

// Crash recovery: the renderer sends the document a few seconds after each change; the path is fixed here
ipcMain.handle('autosave-write', async (event, doc) => {
  if (!projectFile.isDocument(doc)) return { success: false, code: 'badData' };
  const write = autosaveWriting.then(() => projectFile.writeProjectFile(autosavePath(), projectFile.buildProject(doc, app.getVersion())));
  autosaveWriting = write.catch(() => {});
  return write;
});

// ── Parked work ──
// The queue holds one document per video but only the open one is in autosave.kathsub. Unsaved work of a video the
// user switched away from is written here, one file per queue item, until that video is open again or saved. What a
// crash leaves behind becomes recovery files at the next start.
const PARKED_RE = new RegExp(`^autosave-parked-[\\w-]{1,60}\\.${projectFile.EXTENSION}$`);
const parkedPath = (id) => {
  const name = `autosave-parked-${id}.${projectFile.EXTENSION}`;
  return typeof id === 'string' && PARKED_RE.test(name) ? path.join(app.getPath('userData'), name) : null;
};
let parkWriting = Promise.resolve(); // writes and deletes of parked files, in the order they were asked for
const inParkOrder = (fn) => {
  const run = parkWriting.then(fn);
  parkWriting = run.catch(() => {});
  return run;
};

ipcMain.handle('autosave-park', async (event, { id, doc } = {}) => {
  const file = parkedPath(id);
  if (!file || !projectFile.isDocument(doc)) return { success: false, code: 'badData' };
  return inParkOrder(() => projectFile.writeProjectFile(file, projectFile.buildProject(doc, app.getVersion())));
});
ipcMain.handle('autosave-unpark', async (event, id) => {
  const file = parkedPath(id);
  if (file) await inParkOrder(() => fs.promises.unlink(file).catch(() => {}));
  return true;
});

// ── Recovery files ──
// autosave.kathsub only ever holds the work of the running session. At start-up whatever a previous session
// left there (crash, or closed with unsaved work) is moved to its own autosave-recovery-<time>.kathsub, so
// the new session can autosave from its first edit without touching it. A recovery file is deleted only by
// "Discard" or a successful restore of that file; project saves and autosaves never touch it. Several can
// exist (each restore that was cancelled stays), hence the time in the name: none ever overwrites another.
const RECOVERY_RE = new RegExp(`^autosave-recovery-\\d+\\.${projectFile.EXTENSION}$`);
const recoveryPath = (id) => path.join(app.getPath('userData'), id);
// Only files that can never be opened are deleted at start-up; anything else is kept
const RECOVERY_DAMAGED = new Set(['invalidJson', 'notProject', 'badData']);

// → [{ id, project, videoExists }] oldest first. id is a file name; the renderer only ever hands it back.
// One that holds a value of the wrong kind comes as { id, path, detail }: the user keeps or discards it.
ipcMain.handle('recovery-list', async () => {
  const dir = app.getPath('userData');
  const moveAside = async (file) => {
    try {
      let id = `autosave-recovery-${Date.now()}.${projectFile.EXTENSION}`;
      for (let n = 1; fs.existsSync(recoveryPath(id)); n++) id = `autosave-recovery-${Date.now() + n}.${projectFile.EXTENSION}`;
      await fs.promises.rename(file, recoveryPath(id));
    } catch (err) {
      console.warn('[recovery] Could not move the last autosave aside:', err.message);
    }
  };
  await autosaveWriting;
  await parkWriting;
  if (fs.existsSync(autosavePath())) await moveAside(autosavePath());
  for (const n of await fs.promises.readdir(dir).catch(() => [])) if (PARKED_RE.test(n)) await moveAside(path.join(dir, n));
  const names = (await fs.promises.readdir(dir).catch(() => [])).filter((n) => RECOVERY_RE.test(n)).sort();
  const out = [];
  for (const id of names) {
    const res = await projectFile.readProjectFile(recoveryPath(id));
    if (res.success) {
      out.push({ ...res, id });
    } else if (RECOVERY_DAMAGED.has(res.code)) {
      console.warn('[recovery] Damaged, deleting:', id, res.code, res.error);
      await fs.promises.unlink(recoveryPath(id)).catch(() => {}); // would otherwise be offered on every start
    } else if (res.code === 'badItem') {
      out.push({ id, path: recoveryPath(id), detail: res.detail });
    } else {
      // Too large, saved by a newer KathSub, unreadable right now: the work may be fine, so keep the file
      // (a newer version or the user can still open it) and just don't offer it this time
      console.warn('[recovery] Kept but not offered:', id, res.code, res.error);
    }
  }
  return out;
});

// Discard, or restored successfully. Only names matching the recovery pattern: never another file.
ipcMain.handle('recovery-delete', async (event, id) => {
  if (typeof id !== 'string' || !RECOVERY_RE.test(id)) return { success: false, code: 'invalidKey' };
  try {
    await fs.promises.unlink(recoveryPath(id));
    return { success: true };
  } catch (err) {
    return err.code === 'ENOENT' ? { success: true } : { success: false, code: 'deleteFailed', detail: err.code };
  }
});

ipcMain.handle('autosave-clear', async () => {
  await removeAutosave();
  return true;
});

// ─── FFmpeg ──────────────────────────────────────────────────────────────────

let ffmpegService = null;
try {
  ffmpegService = require('./services/ffmpeg');
  console.log('[FFmpeg] Service loaded OK');
} catch (err) {
  console.error('[FFmpeg] Failed to load service:', err.message);
}

// ─── Cancellable jobs (extract audio → transcribe → translate) ───────────────
// Each step is its own IPC call with a fresh AbortController, so a cancel never leaks into the next job.
// 'cancel-job' aborts the step in flight; the renderer also stops before starting the next step.

let currentJob = null;   // AbortController of the step running now
let jobEnded = Promise.resolve(); // settles when that step is over, its unfinished files removed
let pendingAudio = null; // WAV extracted but not yet handed to a transcribe call

async function runJob(fn) {
  if (closing) return { success: false, cancelled: true, error: 'The app is closing' };
  // Model files may be half-deleted right now (see model-cache-delete)
  if (cacheDeleting) return { ...CACHE_DELETING };
  if (currentJob) return { ...CACHE_BUSY };
  const ac = new AbortController();
  currentJob = ac;
  const run = (async () => {
    try {
      return await fn(ac.signal);
    } finally {
      if (currentJob === ac) currentJob = null;
    }
  })();
  jobEnded = run.catch(() => {});
  return run;
}

ipcMain.handle('cancel-job', async () => {
  const wasRunning = !!currentJob;
  currentJob?.abort();
  // Cancelled between "extract" and "transcribe": the WAV would never be used or deleted
  if (pendingAudio) {
    removeTempAudio(pendingAudio);
    pendingAudio = null;
  }
  return { success: true, wasRunning };
});

ipcMain.handle('extract-audio', async (event, videoPath) => {
  if (!ffmpegService) return { success: false, error: 'FFmpeg service not available' };
  return runJob(async (signal) => {
    const result = await ffmpegService.extractAudio(videoPath, { signal });
    if (result.success) pendingAudio = result.audioPath;
    return result;
  });
});

ipcMain.handle('export-subtitle', async (event, { subtitles, outputPath, format }) => {
  if (!ffmpegService) return { success: false, error: 'FFmpeg service not available' };
  return ffmpegService.exportSubtitle(subtitles, outputPath, format);
});

// Queue, cutter, GIF maker, voices, final video
try {
  require('./workspace').register(ipcMain, { runJob, say });
} catch (err) {
  console.error('[Workspace] Failed to load:', err.message);
}

// ─── Timeline waveform (audio peaks, cached in ~/.kathsub/waveforms) ─────────
// Not a cancellable job: it runs beside transcribe / burn, and asking for another video stops the one before.

let waveformService = null;
try {
  waveformService = require('./services/waveform');
} catch (err) {
  console.error('[Waveform] Failed to load service:', err.message);
}

ipcMain.handle('waveform-peaks', async (event, videoPath) => {
  if (!waveformService) return { success: false, code: 'unavailable', error: 'Waveform service not available' };
  return waveformService.getPeaks(videoPath);
});

// ─── Whisper ─────────────────────────────────────────────────────────────────

let whisperService = null;
try {
  whisperService = require('./services/whisper');
  console.log('[Whisper] Service loaded OK');
} catch (err) {
  console.error('[Whisper] Failed to load service:', err.message);
}

function sendTranscribeProgress(event, progress) {
  if (event?.sender && !event.sender.isDestroyed()) {
    event.sender.send('transcribe-progress', progress);
  }
}

// The WAV from extract-audio is only needed for one transcription; only ever delete our own temp files
function removeTempAudio(audioPath) {
  const name = path.basename(audioPath || '');
  if (!name.startsWith('kathsub_audio_') || path.dirname(audioPath) !== require('os').tmpdir()) return;
  fs.unlink(audioPath, (err) => {
    if (err) console.warn('[Whisper] Could not delete temp audio:', err.message);
  });
}

// The transcribe call now owns the WAV (and deletes it when done)
function takeAudio(audioPath) {
  if (pendingAudio === audioPath) pendingAudio = null;
}

ipcMain.handle('transcribe-api', async (event, { audioPath, apiKey, language }) => {
  takeAudio(audioPath);
  if (!whisperService) return { success: false, error: 'Whisper service not available' };
  try {
    return await runJob((signal) =>
      whisperService.transcribeWithAPI(audioPath, apiKey, language, (p) => sendTranscribeProgress(event, p), { signal }));
  } finally {
    removeTempAudio(audioPath);
  }
});

// accel: hardware acceleration setting 'auto' | 'gpu' | 'cpu' (services/gpu.js)
ipcMain.handle('transcribe-local', async (event, { audioPath, modelSize, language, includeVocals, accel }) => {
  takeAudio(audioPath);
  if (!whisperService) return { success: false, error: 'Whisper service not available' };
  try {
    return await runJob((signal) =>
      whisperService.transcribeLocal(audioPath, modelSize, language, (p) => sendTranscribeProgress(event, p), { includeVocals, signal, accel }));
  } finally {
    removeTempAudio(audioPath);
  }
});

// GPU acceleration available on this PC, whether it failed before for a Whisper model size and how fast it measured
// ({ supported, failed, reason, discrete, speed, autoUsesGpu })
ipcMain.handle('gpu-status', async (event, modelSize) => {
  if (!whisperService) return { supported: false };
  try {
    return await whisperService.gpuStatus(typeof modelSize === 'string' ? modelSize : '');
  } catch (err) {
    return { supported: false, error: err.message };
  }
});

// ─── Translate ───────────────────────────────────────────────────────────────

let translateService = null;
try {
  translateService = require('./services/translate');
} catch (err) {
  console.error('[Translate] Failed to load service:', err.message);
}

ipcMain.handle('translate-subtitles', async (event, data) => {
  if (!translateService) return { success: false, error: 'Translate service not available' };
  return runJob((signal) => translateService.translateSubtitles(data, (p) => sendTranscribeProgress(event, p), { signal }));
});

// ─── OCR (subtitles burned into the picture) ─────────────────────────────────

let ocrService = null;
try {
  ocrService = require('./services/ocr');
} catch (err) {
  console.error('[OCR] Failed to load service:', err.message);
}

ipcMain.handle('ocr-video', async (event, { videoPath, language, region, engine, ollamaModel }) => {
  if (!ocrService) return { success: false, error: 'OCR service not available' };
  return runJob((signal) => ocrService.ocrVideo({ videoPath, language, region, engine, ollamaModel }, (p) => sendTranscribeProgress(event, p), { signal }));
});

// Installed Ollama models that can read text in pictures
ipcMain.handle('ocr-vision-models', async () => (ocrService ? ocrService.listVisionModels() : []));

// ─── Ollama setup ────────────────────────────────────────────────────────────

let ollamaService = null;
try {
  ollamaService = require('./services/ollama');
} catch (err) {
  console.error('[Ollama] Failed to load service:', err.message);
}

function sendOllamaProgress(event, progress) {
  if (event?.sender && !event.sender.isDestroyed()) {
    event.sender.send('ollama-setup-progress', progress);
  }
}

const OLLAMA_UNAVAILABLE = { success: false, error: 'Ollama service not available' };

ipcMain.handle('ollama-status', async () => {
  if (!ollamaService) return { installed: false, running: false, models: [] };
  return ollamaService.getStatus();
});

ipcMain.handle('ollama-install', async (event) => {
  if (!ollamaService) return OLLAMA_UNAVAILABLE;
  // The installer is written to DOWNLOAD_DIR, which a cache delete may be removing right now
  if (cacheDeleting) return { ...CACHE_DELETING };
  return ollamaService.installOllama((p) => sendOllamaProgress(event, p));
});

ipcMain.handle('ollama-start', async () => {
  if (!ollamaService) return OLLAMA_UNAVAILABLE;
  return ollamaService.startOllama();
});

ipcMain.handle('ollama-pull', async (event, model) => {
  if (!ollamaService) return OLLAMA_UNAVAILABLE;
  if (cacheDeleting) return { ...CACHE_DELETING }; // an Ollama model may be being deleted
  return ollamaService.pullModel(model, (p) => sendOllamaProgress(event, p));
});

ipcMain.handle('ollama-cancel', async () => {
  ollamaService?.cancelDownload();
  return true;
});

// ─── Model cache (downloaded Whisper / VAD / NLLB models, Ollama models) ─────

let cacheService = null;
try {
  cacheService = require('./services/cache');
} catch (err) {
  console.error('[Cache] Failed to load service:', err.message);
}

let cacheDeleting = false;
// Never delete files a running job (or the Ollama installer download) is reading or writing
const jobBusy = () => !!currentJob || !!ollamaService?.isDownloading?.();
// Errors carry a `code`; the renderer shows the text for it in the UI language (src/locales errorMessage)
const CACHE_UNAVAILABLE = { success: false, code: 'unavailable', error: 'Cache service not available' };
const CACHE_BUSY = { success: false, code: 'busy', error: 'A job is running' };
const CACHE_DELETING = { success: false, code: 'cacheDeleting', error: 'Model cache is being deleted' };

ipcMain.handle('model-cache-info', async () => {
  if (!cacheService) return CACHE_UNAVAILABLE;
  try {
    const info = await cacheService.getCacheInfo();
    return { ...info, ollama: await cacheService.listOllamaModels(), busy: jobBusy() };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// key: a group key from model-cache-info ('whisper:small', 'nllb', 'downloads', ...) or 'all' — never a path
ipcMain.handle('model-cache-delete', async (event, key) => {
  if (!cacheService) return CACHE_UNAVAILABLE;
  if (typeof key !== 'string') return { success: false, code: 'invalidKey', error: 'Invalid key' };
  if (cacheDeleting) return CACHE_DELETING;
  if (jobBusy()) return CACHE_BUSY;
  cacheDeleting = true;
  try {
    return await cacheService.deleteCacheGroup(key);
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    cacheDeleting = false;
  }
});

ipcMain.handle('ollama-delete-model', async (event, name) => {
  if (!cacheService) return CACHE_UNAVAILABLE;
  if (cacheDeleting) return CACHE_DELETING;
  if (jobBusy()) return CACHE_BUSY;
  cacheDeleting = true;
  try {
    return await cacheService.deleteOllamaModel(name);
  } finally {
    cacheDeleting = false;
  }
});

// ─── App updates ─────────────────────────────────────────────────────────────

ipcMain.handle('update-download', async () => {
  if (!updaterService) return { success: false, error: 'Updater not available' };
  return updaterService.downloadUpdate();
});

ipcMain.handle('update-install', async () => {
  updaterService?.installUpdate();
  return true;
});

ipcMain.handle('update-open-page', async () => {
  updaterService?.openReleasePage();
  return true;
});
