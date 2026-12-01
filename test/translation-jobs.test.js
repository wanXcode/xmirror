const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STRATEGY_VERSION,
  MAX_TRANSLATABLE_CHARS,
  MAX_TRANSLATABLE_SEGMENTS,
  totalCharacters,
  nextBatch,
  planBatches,
  createLimiter,
  batchTimeoutMs,
  retryDelayMs,
  splitBatch,
  progress,
  jobKey
} = require('../lib/translation-jobs');

test('translation jobs use stable identity and keep the strategy version explicit', () => {
  assert.equal(STRATEGY_VERSION, '1.7.1');
  assert.equal(jobKey({ postId: 4, targetLang: 'zh-CN', sourceHash: 'abc' }), '4:zh-CN:abc:1.7.1');
});

test('batch planner prioritizes a small first batch and limits later batches', () => {
  const segments = Array.from({ length: 12 }, () => ({ text: 'x'.repeat(100) }));
  assert.equal(nextBatch(segments, { first: true }).length, 1);
  assert.equal(nextBatch(segments, { first: false }).length, 4);
  assert.equal(nextBatch(Array.from({ length: 12 }, () => ({ text: 'x'.repeat(300) })), { first: false }).length, 2);
  assert.equal(nextBatch(segments, { first: false, maxSegments: 6, maxChars: 5000 }).length, 6);
  assert.equal(totalCharacters(segments), 1200);
});

test('progress exposes pending and completed counts', () => {
  assert.deepEqual(progress(58, 12, 3), { total: 58, completed: 12, failed: 3, pending: 43, percent: 26 });
  assert.equal(MAX_TRANSLATABLE_CHARS, 100000);
  assert.equal(MAX_TRANSLATABLE_SEGMENTS, 1000);
});

test('database segments respect the character budget', () => {
  const rows = Array.from({ length: 8 }, () => ({ source_text: 'x'.repeat(800) }));
  assert.equal(nextBatch(rows).length, 1);
});

test('planBatches splits pending segments into consecutive parallel batches with a small first batch', () => {
  const segments = Array.from({ length: 40 }, (_, i) => ({ text: 'x'.repeat(100), i }));
  const batches = planBatches(segments, { first: true, count: 3 });
  assert.deepEqual(batches.map(b => b.length), [1, 4, 4]);
  assert.equal(batches.flat().map(s => s.i).join(), Array.from({ length: 9 }, (_, i) => i).join());
  assert.equal(planBatches(segments, { count: Infinity }).flat().length, 40);
  assert.deepEqual(planBatches([], { count: 3 }), []);
});

test('limiter never runs more than max tasks at once', async () => {
  const limit = createLimiter(2);
  let active = 0;
  let peak = 0;
  await Promise.all(Array.from({ length: 6 }, () => limit(async () => {
    active += 1; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active -= 1;
  })));
  assert.equal(peak, 2);
});

test('timeout grows with batch size and retry delay backs off with a cap', () => {
  assert.equal(batchTimeoutMs(0), 8000);
  assert.equal(batchTimeoutMs(280), 10800);
  assert.equal(batchTimeoutMs(800), 16000);
  assert.equal(batchTimeoutMs(100000), 20000);
  assert.equal(batchTimeoutMs(800, { baseMs: 10000 }), 18000);
  assert.deepEqual([1, 2, 3, 9].map(retryDelayMs), [1000, 2000, 4000, 8000]);
});

test('splitBatch halves a failed batch and keeps order', () => {
  assert.deepEqual(splitBatch([1, 2, 3, 4, 5]), [[1, 2, 3], [4, 5]]);
  assert.deepEqual(splitBatch([1]), [[1]]);
});
