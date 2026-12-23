import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';
const vite = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
const throughput = await vite.ssrLoadModule('/src/utils/usage/throughputAnalytics.ts');
test.after(() => vite.close());

test('reasoning ratios and visible rates exclude unknown zeros without dropping total throughput', () => {
  const row = { timestamp: '2026-10-13T00:00:00Z', latency_ms: 1000, tokens: { output_tokens: 100, reasoning_tokens: 0 } };
  const [point] = throughput.buildThroughputTrendSeries([
    row,
    ...['present', 'absent', 'invalid'].map((tokens) => ({ ...row, reasoning_observation: { version: 1, tokens } })),
    { ...row, tokens: { output_tokens: 100, reasoning_tokens: 37 } },
  ], 'hour');
  assert.equal(point.averageSamples, 5);
  assert.equal(point.visibleSamples, 2);
  assert.equal(point.visibleTokens, 163);
  assert.equal(point.reasoningTokens, 37);
  assert.equal(point.reasoningDenominator, 200);
});

test('local trends share legacy and measured sample eligibility with the table and Core', () => {
  const base = { timestamp: '2026-10-13T00:00:00Z', latency_ms: 1_000, ttfb_ms: 200, tokens: { output_tokens: 100, reasoning_tokens: 0 } };
  const result = throughput.buildThroughputTrendSeries([
    base,
    { ...base, output_timing: { version: 1, streamed: true, duration_ms: 200 } },
    { ...base, output_timing: { version: 1, streamed: false } },
    { ...base, output_timing: null },
  ], 'hour');
  assert.equal(result.length, 1);
  assert.equal(result[0].outputSamples, 2);
  assert.equal(result[0].outputTokens, 200);
  assert.equal(result[0].decodeDurationMs, 1_000);
  assert.equal(result[0].averageSamples, 4);
});
