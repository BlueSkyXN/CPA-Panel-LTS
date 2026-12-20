import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

const originalWindow = globalThis.window;
globalThis.window = new EventTarget();

const vite = await createServer({
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});

const [format, dashboard, overview] = await Promise.all([
  vite.ssrLoadModule('/src/utils/format.ts'),
  vite.ssrLoadModule('/src/features/dashboard/utils.ts'),
  vite.ssrLoadModule('/src/features/dashboard/hooks/useDashboardOverview.ts'),
]);

test.after(async () => {
  await vite.close();
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
  }
});

test('distinguishes current zero traffic, partial sources, old results and failed loads', () => {
  const state = overview.resolveTrafficState;
  const snapshot = overview.buildDashboardTraffic(new Map(), []);
  assert.equal(snapshot.traffic.total, 0);
  assert.equal(state(), 'loading');
  assert.equal(state({ snapshot }), 'ready');
  for (const failure of [{ keysFailed: true }, { filesFailed: true }, { windowMismatch: true }]) {
    assert.equal(state(failure), 'partial');
    assert.equal(state({ ...failure, snapshot }), 'stale');
  }
  assert.equal(state({ keysFailed: true, filesFailed: true }), 'unavailable');
  assert.equal(state({ keysFailed: true, filesFailed: true, snapshot }), 'stale');
});

test('only matching server windows can contribute to a dashboard snapshot', () => {
  const bucket = (time, success) => ({ time, success, failed: 0 });
  const first = '12:00-12:10', second = '12:10-12:20', third = '12:20-12:30';
  const keys = new Map([['codex', new Map([['|fixture', {
    recentRequests: [bucket(second, 0), bucket(third, 7)],
  }]])]]);
  const files = (recent_requests) => [{ type: 'codex', recent_requests }];
  const build = overview.buildDashboardTraffic;
  assert.equal(build(keys, files([bucket(first, 3), bucket(second, 5)])), null);
  assert.equal(build(keys, files([bucket(third, 5)])), null);
  assert.equal(build(keys, files([bucket(undefined, 5), bucket(third, 0)])), null);
  const aligned = build(keys, files([bucket(second, 5), bucket(third, 0)]));
  assert.equal(aligned.traffic.total, 12);
  assert.deepEqual(aligned.traffic.buckets.map((b) => b.success), [5, 7]);
  assert.deepEqual(aligned.providers[0].buckets, aligned.traffic.buckets);
  assert.equal(build(keys, [{ type: 'codex' }]).traffic.total, 7);
  assert.equal(build(new Map(), files([bucket(first, 3)])).traffic.total, 3);
});

test('formats compact dashboard values without unstable boundaries', () => {
  assert.equal(format.formatCompactNumber(999), '999');
  assert.equal(format.formatCompactNumber(1284), '1.3K');
  assert.equal(format.formatCompactNumber(999_999), '1M');
  assert.equal(format.formatCompactNumber(-1500), '-1.5K');
  assert.equal(format.formatPercent(99.5), '99.5%');
  assert.equal(format.formatPercent(Number.NaN), '—');
});

test('keeps chart scales above the peak with whole-number grid intervals', () => {
  for (const peak of [0, 1, 7, 112, 1533]) {
    const max = dashboard.axisMax(peak, 4);
    assert.ok(max >= peak);
    assert.equal(Number.isInteger(max / 4), true);
  }
  assert.equal(dashboard.axisMax(112, 4), 120);
});

test('keeps labels, windows, and success-rate severity deterministic', () => {
  assert.equal(dashboard.providerLabel('xai', 'Unattributed'), 'xAI');
  assert.equal(dashboard.providerLabel('unknown', 'Unattributed'), 'Unattributed');
  assert.deepEqual(dashboard.splitWindowMinutes(200), { hours: 3, minutes: 20 });
  assert.equal(dashboard.toneForSuccessRate(95), 'good');
  assert.equal(dashboard.toneForSuccessRate(79.9), 'critical');
});

test('retains LTS ampcode and Interactions API in dashboard key counts', () => {
  const counts = overview.getProviderKeyCounts({
    geminiApiKeys: [{ apiKey: 'gemini-key' }],
    interactionsApiKeys: [{ apiKey: 'interactions-key' }],
    codexApiKeys: [{ apiKey: 'codex-key' }],
    ampcode: { upstreamUrl: 'https://amp.example.test' },
  });

  assert.equal(counts.ampcode, 1);
  assert.equal(counts.interactions, 1);
  assert.equal(Object.values(counts).reduce((sum, count) => sum + count, 0), 4);
});

test('keeps provider totals scoped to the same recent buckets as the traffic chart', () => {
  const summary = overview.summarizeProviderTraffic([
    [
      { time: '12:00-12:10', success: 3, failed: 1 },
      { time: '12:10-12:20', success: 2, failed: 0 },
    ],
    [
      { time: '12:00-12:10', success: 1, failed: 0 },
      { time: '12:10-12:20', success: 0, failed: 1 },
    ],
  ]);

  assert.equal(summary.success, 6);
  assert.equal(summary.failure, 2);
  assert.equal(summary.total, 8);
  assert.equal(summary.successRate, 75);
  assert.deepEqual(
    summary.buckets.map(({ success, failed }) => ({ success, failed })),
    [
      { success: 4, failed: 1 },
      { success: 2, failed: 1 },
    ]
  );
});
