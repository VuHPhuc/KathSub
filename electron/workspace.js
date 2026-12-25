// IPC of the queue, the cutter, the GIF maker and the voices. main.js calls register() once; long work goes
// through its runJob, so "Cancel" and the model-cache lock treat these jobs like transcribing and translating.

const fs = require('fs');
const path = require('path');
const { dialog, shell, BrowserWindow } = require('electron');
const { probe, thumbnails, sidecarPath, isVideoPath } = require('./services/media');
const { renderVideo } = require('./services/render');
const { cutParts, planCompress, compressVideo, compressedExt } = require('./services/cutter');
const { gifFrames, makeGif } = require('./services/gif');
const { exportSubtitle, tryUnlink } = require('./services/ffmpeg');
const { readSubtitleFile } = require('./services/subtitleFile');
const output = require('./services/output');
const tts = require('./services/tts');

const VIDEO_TYPES = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'm4v', 'wmv', 'ts', 'mts', 'mpg', 'mpeg'];

// say(vi, en): the one in the language of the interface
function register(ipcMain, { runJob, say }) {
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(event, ...args);
    } catch (err) {
      console.error(`[${channel}] Error:`, err);
      return { success: false, error: err.message };
    }
  });
  const windowOf = (event) => BrowserWindow.fromWebContents(event.sender);
  const progressTo = (event) => (p) => {
    if (!event.sender.isDestroyed()) event.sender.send('job-progress', typeof p === 'number' ? { percent: p } : p);
  };

  // ── Files ──
  handle('pick-videos', async (event) => {
    const res = await dialog.showOpenDialog(windowOf(event), {
      title: say('Thêm video', 'Add videos'),
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Video', extensions: VIDEO_TYPES }, { name: say('Tất cả file', 'All files'), extensions: ['*'] }],
    });
    return res.canceled ? [] : res.filePaths;
  });
  handle('media-info', (event, filePath) => probe(filePath));
  handle('media-thumbs', (event, { filePath, times, width = 160, fast = false }) => thumbnails(filePath, times.slice(0, 200), Math.min(480, width), fast));
  // The .srt with the video's name beside it, if any (same result as import-subtitle)
  handle('sidecar-subtitle', (event, videoPath) => {
    const srt = isVideoPath(videoPath) ? sidecarPath(videoPath) : null;
    return srt ? readSubtitleFile(srt) : { success: false, missing: true };
  });

  // ── Output folder ──
  handle('output-dir', () => output.getOutputDir()); // shown in the header; the folder is only made to write or open it
  handle('output-dir-pick', async (event) => {
    const res = await dialog.showOpenDialog(windowOf(event), { title: say('Thư mục lưu video', 'Folder for the videos'), defaultPath: output.getOutputDir(), properties: ['openDirectory', 'createDirectory'] });
    return res.canceled ? output.getOutputDir() : output.setOutputDir(res.filePaths[0]);
  });
  handle('output-dir-open', async () => shell.openPath(await output.makeOutputDir()));
  handle('show-in-folder', (event, filePath) => {
    if (typeof filePath === 'string' && fs.existsSync(filePath)) shell.showItemInFolder(path.resolve(filePath));
  });

  // ── Export ──
  // outputPath: from the save dialog · otherwise `name` in the output folder
  handle('render-video', (event, job) => runJob(async (signal) =>
    renderVideo({ ...job, outputPath: job.outputPath || await output.reservePath(job.name, '.mp4') }, { signal, onProgress: progressTo(event) })));
  handle('save-subtitles', async (event, { name, subtitles, format = 'srt' }) => exportSubtitle(subtitles, await output.reservePath(name, `.${format}`), format));


  // ── Cutter & GIF ──
  // job: { videoPath, parts: [{ start, end, name }], precise } → { success, files, warning? }
  handle('cut-video', (event, job) => runJob(async (signal) => {
    const ext = isVideoPath(job.videoPath) && !job.precise ? path.extname(job.videoPath) : '.mp4';
    const files = await output.reservePaths(job.parts.map((p) => p.name), ext);
    const parts = job.parts.map(({ start, end }, i) => ({ start, end, outputPath: files[i] }));
    return cutParts({ videoPath: job.videoPath, parts, precise: Boolean(job.precise) }, { signal, onProgress: progressTo(event) });
  }));
  // job: { videoPath, codec, targetBytes (0: as small as still looks sharp) } → the strength to use, or why not to
  handle('compress-plan', (event, job) => runJob((signal) => planCompress(job, { signal, onProgress: progressTo(event) })));
  handle('compress-video', (event, job) => runJob(async (signal) => {
    const info = await probe(job.videoPath, signal);
    if (!info.success) return info;
    return compressVideo({ ...job, outputPath: await output.reserveBeside(info.path, job.name, compressedExt(info)) }, { signal, onProgress: progressTo(event) });
  }));
  handle('gif-frames', (event, job) => runJob((signal) => gifFrames(job, { signal, onProgress: progressTo(event) })));
  handle('make-gif', (event, job) => runJob(async (signal) =>
    makeGif({ ...job, outputPath: await output.reservePath(job.name, '.gif') }, { signal, onProgress: progressTo(event) })));

  // ── Voices ──
  handle('tts-voices', (event, opts) => tts.listVoices(opts));
  handle('tts-dub', (event, job) => runJob((signal) => tts.dubSubtitles({ ...job, outputPath: undefined }, { signal, onProgress: progressTo(event) })));
  // One sentence, to hear the voice before a long job
  handle('tts-sample', (event, job) => runJob(async (signal) => {
    const wav = path.join(require('os').tmpdir(), `kathsub_sample_${Date.now()}.wav`);
    const res = await tts.speakScript({ ...job, outputPath: wav }, { signal, onProgress: progressTo(event) });
    if (!res.success) return res;
    const audio = `data:audio/wav;base64,${fs.readFileSync(wav).toString('base64')}`;
    tryUnlink(wav);
    return { success: true, audio };
  }));
}

module.exports = { register };
