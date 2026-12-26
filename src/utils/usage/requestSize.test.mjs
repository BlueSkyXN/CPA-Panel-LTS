import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'vite';

const vite = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
test.after(() => vite.close());
const { extractRequestSize, isLargeRequestConnectFailure, upstreamPayloadBytes, LARGE_REQUEST_BYTES } =
  await vite.ssrLoadModule('/src/utils/usage/requestSize.ts');
const { collectUsageDetails } = await vite.ssrLoadModule('/src/utils/usage.ts');

test('extractRequestSize trusts size fields only for size_version 1', () => {
  const raw = {
    trace_id: ' t-1 ',
    size_version: 1,
    client_request_bytes: 120,
    client_request_encoding: 'ZSTD',
    upstream_transport: 'websocket',
    upstream_request_bytes: 272,
    upstream_request_wire_bytes: 204,
    upstream_request_encoding: 'zstd',
    upstream_response_bytes: 0,
  };
  assert.deepEqual(extractRequestSize(raw), {
    trace_id: 't-1',
    size_version: 1,
    client_request_bytes: 120,
    client_request_encoding: 'zstd',
    upstream_transport: 'websocket',
    upstream_request_bytes: 272,
    upstream_request_wire_bytes: 204,
    upstream_request_encoding: 'zstd',
  });
  assert.deepEqual(extractRequestSize({ ...raw, size_version: 2 }), { trace_id: 't-1' });
  assert.deepEqual(extractRequestSize({}), {});
  assert.deepEqual(
    extractRequestSize({ size_version: 1, upstream_transport: 'grpc', upstream_request_bytes: -1, trace_id: 'a/b' }),
    { size_version: 1 }
  );
});

test('observed targets travel with their final transport, without inventing legacy destinations', () => {
  for (const [transport, origin, endpoint] of [
    ['http', 'https://[::1]:8443', 'POST /team%2Fwest/messages'],
    ['websocket', 'wss://ws.example', '/v1/responses'],
    ['websocket_relay', 'https://relay.example', 'POST /v1beta/models/m:generateContent'],
  ]) {
    const raw = { size_version: 1, upstream_transport: transport, upstream_origin: origin, upstream_endpoint: endpoint };
    assert.deepEqual(extractRequestSize(raw), raw);
    for (const bad of [
      { upstream_origin: 'https://user:private@gateway.example' },
      { upstream_endpoint: endpoint + '?token=hidden' },
      { upstream_endpoint: endpoint + '#private' },
      { upstream_endpoint: 42 },
      { upstream_origin: undefined },
    ]) {
      assert.deepEqual(extractRequestSize({ ...raw, ...bad }), { size_version: 1, upstream_transport: transport });
    }
  }
  assert.deepEqual(extractRequestSize({ size_version: 1, upstream_transport: 'http', base_url: 'https://configured.example' }),
    { size_version: 1, upstream_transport: 'http' });
});

test('payload size falls back to wire size and drives the large connect failure hint', () => {
  assert.equal(upstreamPayloadBytes({ upstream_request_wire_bytes: 10 }), 10);
  assert.equal(upstreamPayloadBytes({ upstream_request_bytes: 20, upstream_request_wire_bytes: 10 }), 20);
  assert.equal(upstreamPayloadBytes({}), null);
  const failure = { failed: true, failure_reason: 'upstream_connect_failure', upstream_request_bytes: LARGE_REQUEST_BYTES };
  assert.equal(isLargeRequestConnectFailure(failure), true);
  assert.equal(isLargeRequestConnectFailure({ ...failure, upstream_request_bytes: LARGE_REQUEST_BYTES - 1 }), false);
  assert.equal(isLargeRequestConnectFailure({ ...failure, failed: false }), false);
  assert.equal(isLargeRequestConnectFailure({ ...failure, failure_reason: 'connection_reset' }), false);
  assert.equal(isLargeRequestConnectFailure({ failed: true, failure_reason: 'upstream_connect_failure' }), false);
});

test('usage details carry request size fields from the Core export', () => {
  const usage = {
    apis: {
      'POST /v1/responses': {
        models: {
          'gpt-6-astra': {
            details: [
              {
                timestamp: '2026-10-11T21:15:30+08:00',
                source: 'k',
                auth_index: '1',
                tokens: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
                failed: false,
                size_version: 1,
                upstream_transport: 'websocket',
                upstream_request_bytes: 1080631,
              },
              {
                timestamp: '2026-10-11T21:15:31+08:00',
                source: 'k',
                auth_index: '1',
                tokens: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
                failed: false,
              },
            ],
          },
        },
      },
    },
  };
  const [sized, plain] = collectUsageDetails(usage);
  assert.equal(sized.upstream_transport, 'websocket');
  assert.equal(sized.upstream_request_bytes, 1080631);
  assert.equal(sized.size_version, 1);
  assert.equal(plain.size_version, undefined);
  assert.equal(plain.upstream_transport, undefined);
});

test('compaction totals use all matching rows, retain unknowns and separate wire counts from usage',async()=>{
  const {matchesExecution}=await vite.ssrLoadModule('/src/utils/usage/execution.ts');
  const {localExecutionStats,remoteExecutionStats}=await vite.ssrLoadModule('/src/utils/usage/executionStats.ts');
  const {createDefaultPriceProfileV3}=await vite.ssrLoadModule('/src/utils/usage/pricing/index.ts');
  const execution={request_kind:'compaction',compaction_mode:'cpa',client_transport:'websocket',summary_model:'model',planning_requests:0,inference_requests:2};
  const d={timestamp:'2026-08-17T00:00:00Z',execution,tokens:{input_tokens:5,output_tokens:2,total_tokens:7}};
  const [detail]=collectUsageDetails({apis:{fixture:{models:{model:{details:[d]}}}}});
  assert.deepEqual(detail.execution,execution);
  assert.equal(matchesExecution({planning_requests:0},undefined,'http'),false);
  assert.equal(matchesExecution({planning_requests:0,upstream_transport:'http',client_transport:'websocket'},execution,'http'),true);
  const row={execution,totalTokens:7,inputTokens:5,outputTokens:2,reasoningTokens:1,cacheReadTokens:2,cacheWriteTokens:0,latencyMs:11,costAmount:0.002,failed:false};
  const stats=localExecutionStats([row,{...row,failed:true,failureReason:'invalid_compaction_summary'},{...row,execution:undefined,costAmount:null}]);
  assert.equal(stats.metrics.requests,2);
  assert.equal(stats.classified,2);
  assert.equal(stats.total,3);
  assert.equal(stats.metrics.success,1);
  assert.equal(stats.metrics.cache_read,4);
  assert.equal(stats.failures.invalid_compaction_summary,1);
  assert.equal(stats.cost,0.004);
  assert.equal(stats.totalCost,null);
  const profile=createDefaultPriceProfileV3();
  profile.overrides.fixture={standard:{short:{input:1,output:2,cachedInput:0.1}}};
  const prices=[{model:'fixture',tier:'std',evidence:'assumed',band:'short',requests:2,prompt:6,output:4,cache_read:4,cache_write:0,tokens:14}];
  const summary={classified:2,totals:{requests:3,tokens:21},compaction:{metrics:{...stats.metrics,prices},failures:stats.failures}};
  const remote=remoteExecutionStats(summary,profile);
  assert.ok(Math.abs(remote.cost-0.0000144)<1e-12);
  assert.equal(remote.totalCost,null);
});
