// Preload — runs before renderer. Uses contextBridge for secure IPC.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

console.log('[Preload] Loading...');

contextBridge.exposeInMainWorld('electron', {
  // Window controls
  minimize: () => ipcRenderer.send('window-minimize'),
  maximize: () => ipcRenderer.send('window-maximize'),
  close:    () => ipcRenderer.send('window-close'),

  // Safe file path resolution for Drag & Drop in Electron >= 28
  getPathForFile: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') {
        return webUtils.getPathForFile(file);
      }
    } catch (_) {}
    return file ? (file.path || '') : '';
  },

  // File dialogs
  openVideo:        ()     => ipcRenderer.invoke('open-video'),
  saveSubtitleFile: (name) => ipcRenderer.invoke('save-subtitle-file', name),
  importSubtitle:   ()     => ipcRenderer.invoke('import-subtitle'),
  saveVideoFile:    (name) => ipcRenderer.invoke('save-video-file', name),

  // Project files: main shows the dialogs and only writes to paths a dialog returned (or its fixed autosave path)
  saveProject:   (data) => ipcRenderer.invoke('project-save', data),
  openProject:   ()     => ipcRenderer.invoke('project-open'),
  autosaveWrite: (doc)  => ipcRenderer.invoke('autosave-write', doc),
  // Previous sessions' unsaved work (moved aside at start-up); delete takes the id from the list, never a path
  recoveryList:   ()    => ipcRenderer.invoke('recovery-list'),
  recoveryDelete: (id)  => ipcRenderer.invoke('recovery-delete', id),
  autosaveClear: ()     => ipcRenderer.invoke('autosave-clear'),
  // Reply to 'app-closing' once the last autosave is written; main closes the window then (or after a timeout)
  closeFlushDone: ()    => ipcRenderer.send('close-flush-done'),

  // FFmpeg
  extractAudio:   (videoPath) => ipcRenderer.invoke('extract-audio', videoPath),
  exportSubtitle: (data)      => ipcRenderer.invoke('export-subtitle', data),
  burnSubtitles:  (data)      => ipcRenderer.invoke('burn-subtitles', data),

  // Timeline waveform: { success, peaksPerSecond, data: Uint8Array of LE Uint16 peaks } | { success, noAudio }
  // Asking for another video stops the job in progress (it answers { cancelled: true })
  waveformPeaks:  (videoPath) => ipcRenderer.invoke('waveform-peaks', videoPath),

  // Whisper
  transcribeApi:   (data) => ipcRenderer.invoke('transcribe-api', data),
  transcribeLocal: (data) => ipcRenderer.invoke('transcribe-local', data),
  // GPU acceleration for a Whisper model size: { supported, failed, reason }
  gpuStatus:       (modelSize) => ipcRenderer.invoke('gpu-status', modelSize),

  // OCR: read subtitles burned into the video picture
  ocrVideo:         (data) => ipcRenderer.invoke('ocr-video', data),
  ocrVisionModels:  ()     => ipcRenderer.invoke('ocr-vision-models'),

  // Translate
  translateSubtitles: (data) => ipcRenderer.invoke('translate-subtitles', data),

  // Stops the running extract / transcribe / translate step
  cancelJob: () => ipcRenderer.invoke('cancel-job'),

  // Ollama setup
  ollamaStatus:  ()      => ipcRenderer.invoke('ollama-status'),
  ollamaInstall: ()      => ipcRenderer.invoke('ollama-install'),
  ollamaStart:   ()      => ipcRenderer.invoke('ollama-start'),
  ollamaPull:    (model) => ipcRenderer.invoke('ollama-pull', model),
  ollamaCancel:  ()      => ipcRenderer.invoke('ollama-cancel'),

  // Model cache (renderer sends group keys / Ollama model names, never paths)
  modelCacheInfo:    ()      => ipcRenderer.invoke('model-cache-info'),
  modelCacheDelete:  (key)   => ipcRenderer.invoke('model-cache-delete', key),
  ollamaDeleteModel: (name)  => ipcRenderer.invoke('ollama-delete-model', name),

  // App updates
  updateDownload: () => ipcRenderer.invoke('update-download'),
  updateInstall:  () => ipcRenderer.invoke('update-install'),
  updateOpenPage: () => ipcRenderer.invoke('update-open-page'),

  // Event subscriptions
  on(channel, callback) {
    const allowed = ['burn-progress', 'transcribe-progress', 'ollama-setup-progress', 'window-state', 'update-status', 'app-closing'];
    if (!allowed.includes(channel)) return () => {};
    const fn = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
});

console.log('[Preload] window.electron set successfully via contextBridge!');
