// node --test electron/services/smartCompress.test.js
const test = require('node:test');
const assert = require('node:assert');
const { decide, passages, rateOf, isTenBit } = require('./smartCompress');

const GB = 1024 ** 3;
// One hour; every step halves the picture
const points = [
  { crf: 18, bytes: 2 * GB, score: 98 }, { crf: 23, bytes: 1 * GB, score: 96 },
  { crf: 28, bytes: 0.5 * GB, score: 92 }, { crf: 34, bytes: 0.25 * GB, score: 82 },
];
const ask = (more) => decide({ points, codec: 'h265', duration: 3600, audioBytes: 0.05 * GB, sourceBytes: 3 * GB, ...more });

test('without a size it takes the strongest setting that still looks sharp', () => {
  const plan = ask();
  assert.equal(plan.verdict, 'ok');
  assert.ok(plan.crf > 24 && plan.crf < 24.5, `crf ${plan.crf}`); // 95 lies a quarter of the way from 96 to 92
  assert.ok(plan.bytes > 0.85 * GB && plan.bytes < 1 * GB);
});

test('a generous size changes nothing', () => {
  assert.equal(ask({ targetBytes: 2 * GB }).crf, ask().crf);
});

test('a size a little too small is met exactly, without a warning', () => {
  const plan = ask({ targetBytes: 0.85 * GB });
  assert.equal(plan.verdict, 'ok');
  assert.equal(plan.crf, null);
  assert.ok(plan.score >= 93);
});

test('a size that would look blurry is refused, with one that would not', () => {
  const plan = ask({ targetBytes: 0.4 * GB });
  assert.equal(plan.verdict, 'tooSmall');
  assert.ok(plan.possible && plan.score < 93);
  assert.equal(plan.sharpBytes, ask().bytes);
});

test('no room for a picture at all', () => {
  const plan = ask({ targetBytes: 0.05 * GB });
  assert.equal(plan.verdict, 'tooSmall');
  assert.equal(plan.possible, false);
});

test('a source that is well compressed already is left alone', () => {
  assert.equal(ask({ sourceBytes: 0.9 * GB }).verdict, 'noGain');
  assert.equal(ask({ sourceBytes: 0.9 * GB, targetBytes: 0.3 * GB }).sharpBytes, null);
  assert.equal(ask({ sourceBytes: 0.9 * GB, targetBytes: 2 * GB }).verdict, 'noGain'); // larger than the source: no limit
});

test('an easy picture is not compressed beyond the cap', () => {
  const easy = points.map((p) => ({ ...p, score: 99 }));
  assert.equal(ask({ points: easy }).crf, 26);
});

test('passages lie inside the video and a short one is taken whole', () => {
  assert.deepEqual(passages(12), [{ start: 0, length: 12 }]);
  for (const [duration, count] of [[13, 3], [60, 4], [300, 8], [7200, 8]]) {
    const list = passages(duration);
    assert.equal(list.length, count);
    assert.ok(list.every((p, i) => p.start >= (i ? list[i - 1].start + list[i - 1].length : 0) && p.start + p.length <= duration));
  }
});

test('the key frame a passage begins with counts as often as in the whole video', () => {
  const sizes = [1000, ...new Array(99).fill(10)]; // 4 s at 25 fps: a key frame comes every 10 s
  assert.equal(rateOf(sizes, 4), 990 / 4 + 1000 / 10);
  assert.equal(rateOf(new Array(400).fill(10), 4), 1000); // 100 fps: more often than once per passage, already in it
});

test('10-bit pictures are told apart from nv12 and yuv410p', () => {
  for (const pixFmt of ['yuv420p10le', 'p010le', 'yuv422p12le']) assert.ok(isTenBit({ pixFmt }));
  for (const pixFmt of ['yuv420p', 'nv12', 'yuv410p', 'yuvj420p', '']) assert.ok(!isTenBit({ pixFmt }));
});
