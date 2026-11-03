// GPU self-test, run in its own process by gpu.js (Electron utilityProcess; plain `node` outside Electron): some
// model / driver combinations crash onnxruntime's DirectML provider natively (an 8-bit Whisper encoder took node
// down with 0xC0000005), which would take the whole app with it.
// Creates a DirectML session on one adapter for one model file, runs it once to warm up and once timed, and — when
// the GPU time is neither clearly fast nor clearly slow — times the CPU encoder too, so Auto only picks a GPU that
// is really faster (an Intel UHD took 25 s per 30 s window where the CPU takes 2 s).
// Args: <model.onnx> <whisper-encoder|nllb-encoder> <melBins> <deviceId> [<cpuEstimateMs> <cpu model.onnx>]
// Reports, in order: { type: 'loaded', ms }, { type: 'gpu', ms }, optionally { type: 'cpu', ms }, then { type: 'done' };
// or { type: 'fail', error }.

const ort = require('onnxruntime-node');

const send = (msg) => {
  if (process.parentPort) process.parentPort.postMessage(msg);
  else console.log(`GPU_PROBE ${JSON.stringify(msg)}`);
};

function feedsFor(kind, mel) {
  if (kind === 'whisper-encoder') {
    const bins = Number(mel) || 80;
    return { input_features: new ort.Tensor('float32', new Float32Array(bins * 3000), [1, bins, 3000]) };
  }
  if (kind === 'nllb-encoder') {
    const ids = BigInt64Array.from([256047n, 9038n, 2n]); // eng_Latn "Hello" </s>
    return {
      input_ids: new ort.Tensor('int64', ids, [1, ids.length]),
      attention_mask: new ort.Tensor('int64', BigInt64Array.from(ids, () => 1n), [1, ids.length]),
    };
  }
  throw new Error(`unknown probe kind: ${kind}`);
}

async function timedRun(session, feeds) {
  const t = Date.now();
  const out = await session.run(feeds);
  const first = out[session.outputNames[0]];
  // A broken provider can also "succeed" with NaN output
  if (!first?.data?.length || Number.isNaN(Number(first.data[0]))) throw new Error('GPU output is empty or NaN');
  return Date.now() - t;
}

async function main() {
  const [file, kind, mel, deviceId = '0', cpuEst, cpuFile] = process.argv.slice(2);
  const feeds = feedsFor(kind, mel);
  const t0 = Date.now();
  const session = await ort.InferenceSession.create(file, { executionProviders: [{ name: 'dml', deviceId: Number(deviceId) || 0 }] });
  send({ type: 'loaded', ms: Date.now() - t0 });
  await timedRun(session, feeds); // first run builds the DirectML graph
  const gpuMs = await timedRun(session, feeds);
  send({ type: 'gpu', ms: gpuMs });
  await session.release();

  // Borderline: compare with the CPU encoder the CPU path would use (when it is on disk)
  const est = Number(cpuEst);
  if (est > 0 && cpuFile && gpuMs > est * 0.25 && gpuMs < est * 2) {
    try {
      const cpu = await ort.InferenceSession.create(cpuFile, { executionProviders: ['cpu'] });
      send({ type: 'cpu', ms: await timedRun(cpu, feeds) });
      await cpu.release();
    } catch (err) {
      send({ type: 'cpuError', error: String(err?.message ?? err).split('\n')[0] });
    }
  }
  send({ type: 'done' });
}

// A moment for the last message to reach the parent before the process ends
const exit = (code) => setTimeout(() => process.exit(code), 100);
main().then(
  () => exit(0),
  (err) => {
    send({ type: 'fail', error: String(err?.message ?? err).split('\n')[0] });
    exit(1);
  },
);
