// Hardware acceleration ("Tăng tốc phần cứng") for the local models: where Whisper runs, on which GPU, and
// remembering a GPU that does not work (or is slower than the CPU) so the next job does not trip over it again.
//
// What works on Windows with onnxruntime-node 1.21 + transformers.js 3.8 (measured 2026-11-03, RTX 5050 laptop):
// - Only DirectML ('dml') and 'cpu' exist in Node on Windows (no CUDA / WebGPU build).
// - The Whisper ENCODER runs on DirectML in fp16 (large-v3-turbo: 2.05 s → 0.20 s per 30 s window on the RTX 5050;
//   25.4 s on the Intel UHD of the same laptop — an integrated GPU can be 12× SLOWER than the CPU).
// - The merged DECODER gives garbage on DirectML in every dtype tried (fp32, fp16, q4f16), for Whisper and NLLB,
//   so it always stays on the CPU (q8).
// - An 8-bit encoder can crash the process natively on DirectML (whisper-base / NLLB q8: 0xC0000005 at session
//   create), so GPU weights are fp16 only and every weight file is first tried in a separate process
//   (gpu-probe.js, Electron utilityProcess). A GPU job leaves a marker file per process while it runs: if the
//   process dies during it, the next start remembers that model as broken on the GPU.
//
// Adapter + speed gate: the probe tries DirectML adapters 0, 1, … (DXGI order) until one is clearly faster than the
// CPU (≤ 50 % of the CPU time per 30 s window: measured when borderline, else the model's measured CPU estimate).
// Auto uses the GPU only then, and only when a discrete NVIDIA/AMD GPU is present at all (so an Intel-only laptop
// never downloads the 1.2 GB GPU weights). Explicit "GPU" uses the fastest working adapter whatever its speed.
//
// Results and failures are remembered per model and per app version + onnxruntime + GPUs/drivers (an app or driver
// update tries again) and per weight file size + mtime (a re-downloaded file is tried again).
// Override for testing / multi-GPU PCs: env KATHSUB_GPU_ADAPTER=<DXGI index> scans only that adapter.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { throwIfCancelled, cancelledError } = require('./jobs');

const STATE_DIR = path.join(os.homedir(), '.kathsub');
const STATE_FILE = path.join(STATE_DIR, 'gpu-state.json');
const MARKER_RE = /^gpu-inflight-(\d+)\.json$/;
const markerFile = (pid) => path.join(STATE_DIR, `gpu-inflight-${pid}.json`);
const LOAD_TIMEOUT_MS = 120000; // loading 1.2 GB of fp16 weights from a slow disk + DirectML graph build
const RUN_BUDGET_MS = 8000;     // warm-up + timed run after the session exists; more = far too slow anyway
const CPU_BUDGET_MS = 60000;    // optional CPU timing (loads the CPU encoder)
const MAX_ADAPTERS = 4;
const DISCRETE_VENDORS = new Set([0x10de, 0x1002]); // NVIDIA, AMD
const MODES = ['auto', 'gpu', 'cpu'];

const supported = () => process.platform === 'win32' && ['x64', 'arm64'].includes(process.arch);
const normMode = (mode) => (MODES.includes(mode) ? mode : 'auto');
const forcedAdapter = () => {
  const v = process.env.KATHSUB_GPU_ADAPTER;
  return v != null && /^\d+$/.test(v) ? Number(v) : null;
};

// The model file is unreadable / truncated (not a GPU problem): delete it so the next job downloads it again
const BAD_FILE_RE = /Protobuf parsing failed|INVALID_PROTOBUF|Invalid model|ModelProto|external data|unexpected end of file/i;
const isBadFileError = (err) => BAD_FILE_RE.test(String(err?.message ?? err ?? ''));
// An error raised by onnxruntime / DirectML / the GPU driver (anything else is a normal failure, not a GPU one)
const GPU_ERROR_RE = /onnxruntime|DmlExecutionProvider|DirectML|\bDml|D3D12|DXGI|\b(8007|887[a-f]|8000)[0-9a-f]{4}\b|GPU output|GPU test/i;
const isGpuError = (err) => GPU_ERROR_RE.test(String(err?.message ?? err ?? ''));

// onnxruntime errors start with a build path / the model path; keep the readable reason, without the user's home:
// "…ReadbackHeap.cpp(22)\onnxruntime.dll!00007FF…: (caller: …) Exception(1) tid(8590) 8007000E Not enough memory…"
//   → "8007000E Not enough memory…";  "Load model from C:\Users\x\…\a.onnx failed:Protobuf parsing failed."
//   → "Protobuf parsing failed."
function shortError(err) {
  let msg = String(err?.message ?? err ?? '').split('\n')[0].replace(/\r/g, '');
  msg = msg.replace(/^(.*?:\s*)?Load model from .*? failed:\s*/i, '$1');
  msg = msg.replace(/^.*\btid\([0-9a-f]+\)\s*/i, '');
  msg = msg.split(os.homedir()).join('~');
  return msg.trim().slice(0, 200) || 'unknown error';
}

// ─── State file ──────────────────────────────────────────────────────────────

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return { failures: s.failures ?? {}, probes: s.probes ?? {} };
  } catch (_) {
    return { failures: {}, probes: {} }; // missing or unreadable: nothing remembered yet
  }
}

function writeState(state) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (err) {
    console.warn('[GPU] Could not save GPU state:', err.message);
  }
}

// "size:mtime" of a weight file, or null when it is not on disk
function fileId(file) {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch (_) {
    return null;
  }
}

// ─── Hardware: app version + adapters + drivers ──────────────────────────────

let hwPromise = null;
function hardware() {
  hwPromise ??= (async () => {
    let appVersion = 'dev';
    let devices = null; // null = unknown (plain node)
    try {
      const { app } = require('electron');
      if (app) {
        appVersion = app.getVersion();
        const info = await Promise.race([app.getGPUInfo('basic'), new Promise((r) => setTimeout(() => r(null), 5000))]);
        devices = info?.gpuDevice ?? null;
      }
    } catch (err) {
      console.warn('[GPU] GPU info unavailable:', err.message);
    }
    let ort = '?';
    try {
      ort = require('onnxruntime-node/package.json').version;
    } catch (err) {
      console.warn('[GPU] onnxruntime-node version unknown:', err.message); // the app version still changes the key
    }
    // Every adapter counts: a driver update on any of them should retry
    const gpus = devices?.length ? devices.map((d) => `${d.vendorId}:${d.deviceId}@${d.driverVersion ?? '?'}`).sort().join(',') : 'unknown-gpu';
    return {
      key: `${appVersion}|ort${ort}|${gpus}`,
      // Unknown → do not block on it (the speed gate still applies)
      discrete: devices ? devices.some((d) => DISCRETE_VENDORS.has(d.vendorId)) : true,
    };
  })();
  return hwPromise;
}
const hardwareKey = async () => (await hardware()).key;
const failureKey = async (model) => `${await hardwareKey()}|${model}`;
const probeKey = async (file) => `${await hardwareKey()}|${path.relative(os.homedir(), file)}|${fileId(file)}`;

// ─── Crash markers (one per process) ─────────────────────────────────────────

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // exists, owned by someone else
  }
}

function removeFile(file) {
  try {
    fs.rmSync(file, { force: true });
  } catch (err) {
    console.warn(`[GPU] Could not remove ${path.basename(file)}:`, err.message);
  }
}

// A marker of a process that is gone means it died while it was using the GPU
function checkCrashMarkers() {
  let names;
  try {
    names = fs.readdirSync(STATE_DIR);
  } catch (_) {
    return; // no state folder yet
  }
  const legacy = names.includes('gpu-inflight.json') ? ['gpu-inflight.json'] : []; // written by the first GPU build
  for (const name of [...names.filter((n) => MARKER_RE.test(n)), ...legacy]) {
    const file = path.join(STATE_DIR, name);
    let marker;
    try {
      marker = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      removeFile(file); // half-written marker: nothing to learn from it
      continue;
    }
    if (marker?.pid === process.pid || (marker?.pid && isAlive(marker.pid))) continue;
    removeFile(file);
    if (!marker?.key) continue;
    const state = readState();
    state.failures[marker.key] = { reason: 'the app closed unexpectedly while this model was running on the GPU', file: marker.file ?? null, at: new Date().toISOString(), crash: true };
    writeState(state);
    console.warn(`[GPU] A run died while using the GPU (${marker.key}); Auto uses the CPU for it until an app/driver update`);
  }
}

let inflight = 0;
// model: e.g. 'whisper:large-v3-turbo'; file: the GPU weight file in use
async function beginGpuWork(model, file) {
  inflight++;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(markerFile(process.pid), JSON.stringify({ pid: process.pid, key: await failureKey(model), file: fileId(file), at: new Date().toISOString() }));
  } catch (err) {
    console.warn('[GPU] Could not write GPU marker:', err.message);
  }
}

function endGpuWork() {
  inflight = Math.max(0, inflight - 1);
  if (inflight === 0) removeFile(markerFile(process.pid));
}

// Closing the app in the middle of a GPU job is not a crash
process.on('exit', () => {
  if (inflight > 0) removeFile(markerFile(process.pid));
});

// ─── Failures ────────────────────────────────────────────────────────────────

async function recordFailure(model, reason, file) {
  const key = await failureKey(model);
  const state = readState();
  state.failures[key] = { reason: shortError(reason), file: file ? fileId(file) : null, at: new Date().toISOString() };
  writeState(state);
  console.warn(`[GPU] ${model} marked as not working on the GPU:`, shortError(reason));
}

// A failure that happened with another copy of the weight file (deleted and downloaded again) no longer counts
async function readFailure(model, file) {
  const failure = readState().failures[await failureKey(model)] ?? null;
  if (failure?.file && file && failure.file !== fileId(file)) return null;
  return failure;
}

// ─── Probe (separate process) ────────────────────────────────────────────────

// utilityProcess reports a Windows crash code as an unsigned 64-bit number that a double cannot hold exactly
// (0xC0000005 → 18446744072635810000): say "native crash" instead of a wrong number
const crashCode = (code) => (Number.isInteger(code) && code >= 0 && code <= 0xffffffff
  ? `exit code ${code >= 0x80000000 ? `0x${code.toString(16).toUpperCase()}` : code}`
  : 'native crash');

// One probe child on one adapter → { ok, gpuMs, cpuMs } | { ok: false, error, noAdapter, slow, badFile }
function runProbe({ file, kind, melBins, adapter, cpuEstMs, cpuFile }, signal) {
  return new Promise((resolve, reject) => {
    const args = [file, kind, String(melBins ?? ''), String(adapter), String(cpuEstMs ?? ''), cpuFile ?? ''];
    const script = path.join(__dirname, 'gpu-probe.js');
    let child;
    let utility = false;
    try {
      const { utilityProcess } = require('electron');
      if (utilityProcess) {
        // No RunAsNode fuse needed, and a native crash only ends this child
        child = utilityProcess.fork(script, args, { stdio: 'pipe', serviceName: 'KathSub GPU test' });
        utility = true;
      }
    } catch (_) {
      // Not Electron (plain node tests): spawn node below
    }
    if (!child) child = spawn(process.execPath, [script, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

    const res = {};
    let stage = 'load';
    let timer = null;
    let errText = '';
    const arm = (ms, what) => {
      clearTimeout(timer);
      timer = setTimeout(() => { res.timedOut = what; child.kill(); }, ms);
    };
    const onMsg = (m) => {
      if (m.type === 'loaded') { stage = 'run'; res.loadMs = m.ms; arm(RUN_BUDGET_MS, 'run'); }
      else if (m.type === 'gpu') { stage = 'cpu'; res.gpuMs = m.ms; arm(CPU_BUDGET_MS, 'cpu'); }
      else if (m.type === 'cpu') res.cpuMs = m.ms;
      else if (m.type === 'done') { res.done = true; clearTimeout(timer); }
      else if (m.type === 'fail') res.error = m.error;
    };
    if (utility) child.on('message', onMsg);
    else {
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += d;
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const l of lines) if (l.startsWith('GPU_PROBE ')) onMsg(JSON.parse(l.slice(10)));
      });
    }
    child.stderr?.on('data', (d) => { errText = (errText + d).slice(-500); });
    arm(LOAD_TIMEOUT_MS, 'load');
    const onAbort = () => child.kill();
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (err) => { finish(); reject(err); });
    child.once('exit', (code) => {
      finish();
      if (signal?.aborted) return reject(cancelledError());
      if (res.gpuMs != null) return resolve({ ok: true, gpuMs: res.gpuMs, cpuMs: res.cpuMs ?? null, loadMs: res.loadMs });
      // Still warming up / running after the budget: works, but far too slow to be worth it
      if (res.timedOut === 'run') return resolve({ ok: false, slow: true, gpuMs: null, error: `slower than ${RUN_BUDGET_MS / 1000} s per 30 s of audio` });
      const error = res.timedOut === 'load' ? `GPU test timed out after ${LOAD_TIMEOUT_MS / 1000} s`
        : res.error || `GPU test crashed (${crashCode(code)})${errText ? `: ${errText.trim().split('\n').pop()}` : ''}`;
      resolve({
        ok: false,
        error: shortError(error),
        noAdapter: /887A0002/i.test(error), // no adapter with this index: the scan is over
        badFile: isBadFileError(error),
        stage,
      });
    });
  });
}

// Is a probe result fast enough for Auto? true / false / null (unknown: no CPU figure to compare with)
function isFast(r, cpuEstMs) {
  if (!r?.ok || r.gpuMs == null) return false;
  const cpu = r.cpuMs ?? cpuEstMs;
  return cpu ? r.gpuMs <= cpu * 0.5 : null;
}

// ─── Public API ──────────────────────────────────────────────────────────────

// Before downloading anything: should this job try the GPU at all?
// mode: the user's setting ('auto' | 'gpu' | 'cpu'); model: e.g. 'whisper:large-v3-turbo';
// autoWorthIt: the GPU encoder is worth it for this model on a fast GPU; file: the GPU weight file (may not exist yet).
// → { tryGpu, reason, detail } — reason says why not ('cpu', 'unsupported', 'notFaster', 'noDiscreteGpu',
//   'slowGpu', 'failedBefore')
async function shouldTryGpu(mode, model, autoWorthIt, file) {
  mode = normMode(mode);
  if (mode === 'cpu') return { tryGpu: false, reason: 'cpu' };
  if (!supported()) return { tryGpu: false, reason: 'unsupported' };
  checkCrashMarkers();
  if (mode === 'gpu') return { tryGpu: true }; // the user asked for it: try again even if it failed or was slow
  if (!autoWorthIt) return { tryGpu: false, reason: 'notFaster' };
  if (forcedAdapter() == null && !(await hardware()).discrete) return { tryGpu: false, reason: 'noDiscreteGpu' };
  const failure = await readFailure(model, file);
  if (failure) return { tryGpu: false, reason: 'failedBefore', detail: failure.reason };
  const known = file && fileId(file) ? readState().probes[await probeKey(file)] : null;
  if (known && known.fast === false) return { tryGpu: false, reason: 'slowGpu', detail: known };
  return { tryGpu: true };
}

// Test one GPU weight file in separate processes, adapter by adapter (once per file + app/driver version; the
// result is remembered). opts: { melBins, cpuEstMs (measured CPU ms per window), cpuFile (CPU encoder, timed when
// borderline), signal }.
// → { ok, adapter, gpuMs, cpuMs, fast, error, badFile }. A GPU failure is remembered for Auto; a bad file is not
// (the caller deletes it).
async function confirmGpu(model, file, kind, { melBins, cpuEstMs, cpuFile, signal } = {}) {
  throwIfCancelled(signal);
  const key = await probeKey(file);
  const cached = readState().probes[key];
  if (cached?.ok && !(await readFailure(model, file))) return cached;

  const forced = forcedAdapter();
  const adapters = forced != null ? [forced] : Array.from({ length: MAX_ADAPTERS }, (_, i) => i);
  let best = null;
  let lastError = null;
  let slowSeen = false;
  for (const adapter of adapters) {
    let r;
    try {
      r = await runProbe({ file, kind, melBins, adapter, cpuEstMs, cpuFile: cpuFile && fs.existsSync(cpuFile) ? cpuFile : undefined }, signal);
    } catch (err) {
      if (err.cancelled) throw err;
      r = { ok: false, error: shortError(err) };
    }
    if (r.badFile) return { ok: false, badFile: true, error: r.error };
    if (r.noAdapter && adapter > 0) break; // past the last adapter
    if (!r.ok) {
      if (r.slow) slowSeen = true;
      else lastError ??= r.error; // the first adapter's error is the telling one (later ones may not even exist)
      continue;
    }
    const result = { ok: true, adapter, gpuMs: r.gpuMs, cpuMs: r.cpuMs, cpuEstMs: cpuEstMs ?? null, fast: isFast(r, cpuEstMs), at: new Date().toISOString() };
    if (!best || result.gpuMs < best.gpuMs) best = result;
    if (result.fast !== false) break; // fast (or nothing to compare with): take it
  }

  const state = readState();
  if (best) {
    state.probes[key] = best;
    delete state.failures[await failureKey(model)];
    writeState(state);
    return best;
  }
  if (slowSeen && !lastError) {
    // Every adapter works but is hopelessly slow: not broken, just not worth it
    const slow = { ok: true, adapter: forced ?? 0, gpuMs: null, slowerThanMs: RUN_BUDGET_MS, fast: false, at: new Date().toISOString() };
    state.probes[key] = slow;
    writeState(state);
    return slow;
  }
  const error = lastError || 'no DirectML adapter found';
  await recordFailure(model, `GPU test failed: ${error}`, file);
  return { ok: false, error: shortError(`GPU test failed: ${error}`) };
}

// Run `fn` (a transformers.js model load) with every DirectML session created on DXGI adapter `adapter`.
// transformers.js passes executionProviders ['dml'] with no adapter choice and one session_options for all files,
// so the adapter is filled in at onnxruntime's InferenceSession.create for the duration of the load only.
// Model loads are one at a time (one job runs at a time in main.js).
//
// transformers.js 3.8 keeps the FIRST session promise of the process and awaits it before every later session
// (createInferenceSession's `wasmInitPromise`, in Node too). If that first one is a DirectML session that fails, every
// later model load — the CPU fallback, NLLB — fails with the same error until the app restarts. So a failed DirectML
// session resolves to a stub here and its error is thrown after the load instead.
async function withDmlAdapter(adapter, fn) {
  const { InferenceSession } = require('onnxruntime-node');
  const original = InferenceSession.create;
  const isDml = (ep) => ep === 'dml' || ep?.name === 'dml';
  const toAdapter = (ep) => (isDml(ep) ? { ...(typeof ep === 'object' ? ep : {}), name: 'dml', deviceId: adapter } : ep);
  let dmlError = null;
  const created = []; // sessions of this load: released if the load fails (else a DirectML one keeps its GPU memory)
  let failed = false; // the load already failed: a session that finishes later is released at once
  const keep = (s) => {
    if (failed) s.release().catch((err) => console.warn('[GPU] Could not release a late model session:', err.message));
    else created.push(s);
    return s;
  };
  InferenceSession.create = function create(...args) {
    const i = args.findIndex((a, k) => k > 0 && a && typeof a === 'object' && Array.isArray(a.executionProviders));
    if (i < 1 || !args[i].executionProviders.some(isDml)) return original.apply(this, args).then(keep);
    args[i] = { ...args[i], executionProviders: args[i].executionProviders.map(toAdapter) };
    return original.apply(this, args).then(keep, (err) => {
      dmlError ??= err;
      return {
        inputNames: [], outputNames: [],
        release: async () => {},
        run: async () => { throw err; },
      };
    });
  };
  const releaseAll = async () => {
    failed = true;
    for (const s of created.splice(0)) {
      try {
        await s.release();
      } catch (err) {
        console.warn('[GPU] Could not release a half-loaded model session:', err.message);
      }
    }
  };
  let result = null;
  try {
    result = await fn();
  } catch (err) {
    InferenceSession.create = original;
    await releaseAll();
    throw dmlError ?? err; // a stub can make the load fail elsewhere: then the DirectML error is the real cause
  } finally {
    InferenceSession.create = original;
  }
  if (dmlError) {
    await releaseAll();
    throw dmlError;
  }
  return result;
}

// What the UI shows next to the setting, for one model (e.g. 'whisper:large-v3-turbo'; file: its GPU weight file)
// → { supported, failed, reason, discrete, speed: { gpuMs, cpuMs, cpuEstMs, slowerThanMs, fast, adapter } | null }
async function getStatus(model, file) {
  if (!supported()) return { supported: false };
  checkCrashMarkers();
  const failure = model ? await readFailure(model, file) : null;
  const probe = file && fileId(file) ? readState().probes[await probeKey(file)] : null;
  const speed = probe?.ok ? { gpuMs: probe.gpuMs, cpuMs: probe.cpuMs ?? null, cpuEstMs: probe.cpuEstMs ?? null, slowerThanMs: probe.slowerThanMs ?? null, fast: probe.fast, adapter: probe.adapter } : null;
  return { supported: true, failed: !!failure, reason: failure?.reason ?? '', discrete: (await hardware()).discrete, speed };
}

module.exports = {
  shouldTryGpu, confirmGpu, recordFailure, beginGpuWork, endGpuWork, getStatus, normMode, shortError,
  isBadFileError, isGpuError, withDmlAdapter, STATE_FILE,
};
