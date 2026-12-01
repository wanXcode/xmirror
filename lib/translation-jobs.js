const STRATEGY_VERSION = '1.7.1';
const FIRST_BATCH_MAX_CHARS = 300;
const BATCH_MAX_SEGMENTS = 4;
const BATCH_MAX_CHARS = 800;
const MAX_TRANSLATABLE_CHARS = 100000;
const MAX_TRANSLATABLE_SEGMENTS = 1000;

function countCharacters(value) {
  return Array.from(String(value || '')).length;
}

function totalCharacters(segments) {
  return (segments || []).reduce((sum, segment) => sum + countCharacters(segment.text), 0);
}

function jobKey({ postId, targetLang, sourceHash, strategyVersion = STRATEGY_VERSION }) {
  return `${postId}:${targetLang}:${sourceHash}:${strategyVersion}`;
}

// The first batch is intentionally small so the reader sees useful content quickly;
// later batches are large so a long post needs few provider round trips.
function nextBatch(segments, { first = false, maxSegments: segmentLimit = BATCH_MAX_SEGMENTS, maxChars: charLimit = BATCH_MAX_CHARS } = {}) {
  const maxSegments = first ? 1 : segmentLimit;
  const maxChars = first ? FIRST_BATCH_MAX_CHARS : charLimit;
  const batch = [];
  let chars = 0;
  for (const segment of segments || []) {
    const size = countCharacters(segment.source_text ?? segment.text);
    if (batch.length && (batch.length >= maxSegments || chars + size > maxChars)) break;
    batch.push(segment);
    chars += size;
    if (batch.length >= maxSegments || chars >= maxChars) break;
  }
  return batch;
}

// Split pending segments into up to `count` consecutive batches that can be translated in parallel.
function planBatches(segments, { first = false, count = 1, maxSegments, maxChars } = {}) {
  const batches = [];
  let rest = segments || [];
  for (let i = 0; i < count && rest.length; i += 1) {
    const batch = nextBatch(rest, { first: first && i === 0, maxSegments, maxChars });
    if (!batch.length) break;
    batches.push(batch);
    rest = rest.slice(batch.length);
  }
  return batches;
}

// Caps how many provider requests run at once across all jobs.
function createLimiter(max) {
  let active = 0;
  const waiting = [];
  const release = () => {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  };
  return async function limit(task) {
    if (active >= max) await new Promise(resolve => waiting.push(resolve));
    active += 1;
    try { return await task(); } finally { release(); }
  };
}

// Larger batches take longer to answer, so the timeout grows with the text (capped).
function batchTimeoutMs(chars, { baseMs = 20000, capMs = 40000 } = {}) {
  return Math.min(capMs, baseMs + Math.max(0, Number(chars) || 0) * 10);
}

// A failed batch is retried as two halves, so one bad segment or format slip does not redo the whole batch.
function splitBatch(batch) {
  if (batch.length <= 1) return [batch];
  const middle = Math.ceil(batch.length / 2);
  return [batch.slice(0, middle), batch.slice(middle)];
}

function retryDelayMs(attempts) {
  return Math.min(8000, 1000 * 2 ** Math.max(0, (Number(attempts) || 1) - 1));
}

function progress(total, completed, failed) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const done = Math.max(0, Number(completed) || 0);
  const errors = Math.max(0, Number(failed) || 0);
  return {
    total: safeTotal,
    completed: done,
    failed: errors,
    pending: Math.max(0, safeTotal - done - errors),
    percent: safeTotal ? Math.round(((done + errors) / safeTotal) * 100) : 0
  };
}

module.exports = {
  STRATEGY_VERSION,
  MAX_TRANSLATABLE_CHARS,
  MAX_TRANSLATABLE_SEGMENTS,
  countCharacters,
  totalCharacters,
  jobKey,
  nextBatch,
  planBatches,
  createLimiter,
  batchTimeoutMs,
  splitBatch,
  retryDelayMs,
  progress
};
