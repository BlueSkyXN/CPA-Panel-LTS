import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
const vite = await createServer({ appType: 'custom', logLevel: 'silent', server: {middlewareMode:true} });
const {
  readCacheObservation,
  decodeCacheTrace,
  decodeCacheSession,
  compareCachePayloads,
  diffCachePayloads,
  shortCredentialLabel,
} = await vite.ssrLoadModule('/src/lts/cacheDiagnostics/cacheDiagnostics.ts');
const { cacheMeasures, markerChanges, compareSections, routeChanges, selectedSend, matchEvents } =
  await vite.ssrLoadModule('/src/lts/cacheDiagnostics/cacheEvidence.ts');
test.after(() => vite.close());
const absent = {state:'absent'};
const obs = (read) => ({version:1,read,write:absent});
test('cache provenance distinguishes explicit zero, absence, invalid and legacy', () => {
 assert.equal(readCacheObservation(obs({state:'present',value:0,source:'input_tokens_details.cached_tokens'})).read.value,0);
 assert.equal(readCacheObservation(obs(absent)).read.state,'absent');
 const absentNull = readCacheObservation(obs({state:'absent',value:null}));
 assert.equal(absentNull?.read.state,'absent');
 assert.equal(Object.hasOwn(absentNull.read,'value'),false);
 const invalidNull = readCacheObservation(obs({state:'invalid',value:null}));
 assert.equal(invalidNull?.read.state,'invalid');
 assert.equal(Object.hasOwn(invalidNull.read,'value'),false);
 assert.equal(readCacheObservation(obs({state:'invalid'})).read.state,'invalid');
 assert.equal(readCacheObservation(undefined),undefined);
 for (const value of [-1,0.5,'0',null,Number.MAX_SAFE_INTEGER+1]) assert.equal(readCacheObservation(obs({state:'present',value})),undefined);
 assert.equal(readCacheObservation(obs({state:'absent',value:0})),undefined);
 assert.equal(readCacheObservation(obs({state:'invalid',value:0})),undefined);
});
const field = (char) => ({ digest:char.repeat(64) });
const body = (fields) => ({known:true,bytes:123,fields});
test('matching flow separates actual decisions and local selection from retry evidence', () => {
  const raw = {
    version:1, id:'a'.repeat(64), attempts:[{number:1,decision_id:'d1',execution_id:'e1'}],
    events:[
      {sequence:1,layer:'account',method:'session_affinity',result:'not_run'},
      {sequence:2,layer:'account',method:'lcp',result:'candidate_found',input_length:6,prefix_length:4,decision_id:'d1'},
      {sequence:3,layer:'oauth_group',method:'strict_prefix',result:'retained',execution_id:'e1',examined:0},
      {sequence:4,layer:'account',method:'selection',result:'failed',decision_id:'d2'},
      {sequence:5,layer:'cache_key',method:'explicit',result:'selected',execution_id:'e2',decision_id:'d1'},
      {sequence:6,layer:'account',method:'luna_reserve',result:'blocked',decision_id:'d1'},
    ],
  };
  const trace = decodeCacheTrace(raw);
  const events = matchEvents(trace, trace.attempts[0]);
  assert.deepEqual(events.map((event) => event.sequence), [1,2,3]);
  assert.equal(events[1].input_length,6);
  assert.equal(events[2].examined,0);
  assert.equal(matchEvents({...trace, attempts:[]}).some((event) => event.result === 'failed'),true);
});
test('cache share uses one measurement and keeps missing, zero and invalid reads distinct', () => {
  const measured = (input, read) => cacheMeasures({ input_tokens: input, cache_observation: obs(read) });
  assert.deepEqual(measured(20000, {state:'present',value:19008}), { input:20000, rate:0.9504, remaining:992 });
  assert.equal(measured(10, {state:'present',value:0}).rate, 0);
  for (const read of [absent, {state:'invalid'}, {state:'present',value:11}]) {
    assert.deepEqual(measured(10, read), { input:10, rate:null, remaining:undefined });
  }
  assert.equal(measured(0, {state:'present',value:0}).rate, null);
  const attempts = [{ number:1, execution_id:'same' }, { number:2, execution_id:'same' }, { number:3, execution_id:'other' }];
  assert.equal(selectedSend({attempts}, {request_id:'same'}), attempts[1]);
  assert.equal(selectedSend({attempts}, {request_id:'same',attempt:1}), attempts[0]);
  assert.equal(selectedSend({attempts}, {request_id:'same',attempt:3}), undefined);
});

test('marker provenance requires the plugin input and preserves missing legacy evidence', () => {
  const client = {path:'system[0].cache_control', mode:'ephemeral'};
  const extra = {path:'messages[1].copilot_cache_control', mode:'ephemeral'};
  const snapshot = (...items) => ({...body({}),cache_markers:{items}});
  const decode = (input, request) => decodeCacheTrace({version:1,id:'a'.repeat(64),input:snapshot(client),events:[],
    attempts:[{number:1,plugin_id:'cache-fixture',protocol:'chat_completions',input,request}]}).attempts[0];
  const changes = (input, request) => markerChanges(snapshot(client), decode(input, request));
  assert.deepEqual(changes(snapshot(client),snapshot(client,extra)).rows.map((r) => r.source), ['client','plugin_added']);
  assert.deepEqual(changes(snapshot(client),snapshot(extra)).rows.map((r) => r.source), ['plugin_added','plugin_missing']);
  assert.deepEqual(changes(snapshot(),snapshot()).rows.map((r) => r.source), ['missing']);
  assert.equal(changes(undefined,snapshot(extra)).rows[0].source, 'wire');
  assert.equal(changes(snapshot(client),body({})), undefined);
  assert.equal(changes(snapshot(client),snapshot({path:'private-field'})), undefined);
  assert.equal(changes(snapshot(),snapshot(...Array(17).fill(client))), undefined);
  assert.equal(changes(snapshot(),{...snapshot(),cache_markers:{truncated:true}}).rows.length, 0);
});

test('prefix comparison reports additions, first change and bounded evidence separately', () => {
  const section = (items, digest, count = items.length) => ({...body({messages:field(digest)}),
    sections:{messages:{count,digests:items.map((item)=>item.repeat(64))}}});
  const original = section(['a','b'], 'e');
  const appended = section(['a','b','c'], 'd');
  assert.equal(compareSections(original, appended)[0].kind,'appended');
  assert.equal(compareSections(appended, original)[0].kind,'shortened');
  assert.equal(compareSections(original, section(['a','d'], 'f'))[0].prefix,1);
  assert.equal(compareSections(section(['a'],'b',90),section(['a'],'c',91))[0].kind,'limited');
  assert.deepEqual(compareSections(original, body({})),[]);
  const route = (id,scope) => ({auth_index:id,request:body({}),cache_references:[{kind:'outbound_session',digest:'x',scope}]});
  assert.deepEqual(routeChanges(route('a','first'),route('b','second')),['auth_index','outbound_session']);
});

test('posthoc comparison is bounded JSON evidence, never a match decision', () => {
 const a=body({input:field('a'),reasoning:field('b')});
 const b=body({input:field('a'),reasoning:field('c'),prompt_cache_key:field('d')});
 assert.deepEqual(compareCachePayloads(a,b),['prompt_cache_key','reasoning']);
 assert.equal(compareCachePayloads({...a,known:false},b),null);
});

test('local comparison retains Chat, Claude and Gemini content digests', () => {
 for (const key of ['messages','system','contents','systemInstruction','system_instruction','generationConfig','generation_config','thinking','reasoning_effort','request']) {
  const trace = (digest) => decodeCacheTrace({version:1,id:'a'.repeat(64),instance_id:'instance-A',events:[],attempts:[],input:body({model:field('a'),[key]:field(digest)})});
  const before = trace('b');
  const after = trace('c');
  assert.equal(before.input.known,true);
  assert.deepEqual(compareCachePayloads(before.input,after.input),[key]);
 }
});
test('decoding retains instance, decision, execution and per-attempt absence independently', () => {
 const raw={version:1,id:'a'.repeat(64),instance_id:'instance-A',events:[{sequence:1,decision_id:'decision-A',layer:'account',result:'selected'}],attempts:[{number:1,execution_id:'execution-A',decision_id:'decision-A',status:503,request:body({input:field('a')})},{number:2,execution_id:'execution-B',decision_id:'decision-B',status:200,request:body({input:field('b')}),cache_observation:obs(absent),diagnostic_returned:true,diagnostic:{type:'unavailable'}}]};
 const decoded=decodeCacheTrace(raw);
 assert.equal(decoded.instance_id,'instance-A');
 assert.equal(decoded.attempts[0].cache_observation,undefined);
 assert.equal(decoded.attempts[1].cache_observation.read.state,'absent');
 assert.equal(decoded.attempts[1].decision_id,'decision-B');
 assert.equal(decoded.attempts[1].diagnostic.type,'unavailable');
 assert.equal(decodeCacheTrace({...raw,version:2}),null);
 assert.equal(decodeCacheTrace({...raw,events:Array(130).fill(raw.events[0])}).truncated,true);
 assert.equal(decodeCacheTrace({...raw,attempts:[{request:body({input:{digest:'bad'}})}]}).attempts[0].request.known,false);
});
test('Reserve decisions retain zero duration and original probe status without inventing attempts', () => {
  const event = { layer: 'account', method: 'luna_reserve', mode: 'auto', source_model: 'model-a', target_model: 'gpt-reserve' };
  const trace = decodeCacheTrace({ version: 1, id: 'a'.repeat(64), attempts: [], events: [
    { ...event, sequence: 1, decision_id: 'pick-a', result: 'probe_error', reason: 'http_status', auth_index: 'A', check_source: 'cache', duration_ms: 0, http_status: 503 },
    { ...event, sequence: 2, decision_id: 'pick-b', result: 'blocked', reason: 'auth_not_found', check_source: 'local' },
    { ...event, sequence: 3, result: 'inconclusive', check_source: 'shared', duration_ms: -1, http_status: 900 },
  ] });
  const [cached, blocked, invalid] = trace.events;
  assert.equal(cached.duration_ms, 0);
  assert.equal(cached.http_status, 503);
  assert.equal(cached.source_model, 'model-a');
  assert.equal(cached.target_model, 'gpt-reserve');
  assert.equal(cached.check_source, 'cache');
  assert.equal(cached.mode, 'auto');
  assert.equal(blocked.decision_id, 'pick-b');
  assert.equal(blocked.duration_ms, undefined);
  assert.equal(blocked.http_status, undefined);
  assert.ok(!blocked.auth_index);
  assert.equal(invalid.duration_ms, undefined);
  assert.equal(invalid.http_status, undefined);
  assert.deepEqual(trace.attempts, []);
});

test('Reserve checks are request-level even when no inference was dispatched', async () => {
  const { ReserveDecisions } = await vite.ssrLoadModule('/src/lts/cacheDiagnostics/ReserveDecisions.tsx');
  const { default: i18n } = await vite.ssrLoadModule('/src/i18n/index.ts');
  const common = { layer: 'account', method: 'luna_reserve', mode: 'manual', target_model: 'gpt-reserve' };
  const render = (events) => renderToStaticMarkup(createElement(ReserveDecisions, { events }));
  assert.equal(render([]), '');
  assert.equal(render([{ ...common, layer: 'transport' }, { ...common, method: 'session_binding' }]), '');
  const events = [
    { result: 'eligible', check_source: 'probe', duration_ms: 9 },
    { result: 'ineligible', check_source: 'shared', reason: 'ordinary_available' },
    { result: 'probe_error', check_source: 'cache', duration_ms: 0, reason: 'http_status', http_status: 503 },
    { result: 'inconclusive', check_source: 'probe', reason: 'expired_window' },
    ...['auth_not_found', 'resource_access_denied', 'continuity_observation_pending', 'trigger_not_matched',
      'pool_not_exhausted', 'reasoning_continuity', 'probe_budget', 'probe_capacity'].map((reason) =>
      ({ result: 'blocked', check_source: 'local', reason })),
  ].map((event, sequence) => ({ ...common, ...event, sequence }));
  for (const lang of ['en', 'zh-CN', 'zh-TW', 'ru']) {
    await i18n.changeLanguage(lang);
    const markup = render(events);
    const labels = i18n.getResourceBundle(lang, 'translation').codex_luna_reserve.diagnostics;
    for (const { result, check_source, reason } of events) {
      assert.ok(markup.includes(labels.result[result]));
      assert.ok(markup.includes(labels.source[check_source]));
      if (reason) assert.ok(markup.includes(labels.reason[reason]));
    }
    assert.ok(markup.includes(labels.elapsed.replace('{{ms}}', '0')));
    assert.ok(markup.includes(labels.probe_status.replace('{{status}}', '503')));
    assert.equal(markup.match(/data-reserve-result/g).length, events.length);
  }
});

test('current OAuth snapshot stays separate from historical decision evidence', () => {
 const result=decodeCacheSession({instance_id:'instance-A',status:'bound',bindings:[],oauth:{status:'available',rows:[{kind:'oauth_trajectory',group_hash:'g',expired:true}]}});
 assert.equal(result.instance_id,'instance-A');
 assert.equal(result.oauth.rows[0].expired,true);
 assert.equal(result.status,'bound');
});

test('both usage collectors retain field provenance and diagnostic correlation', async () => {
 const {collectUsageDetails,collectUsageDetailsWithEndpoint}=await vite.ssrLoadModule('/src/utils/usage.ts');
 const detail={timestamp:'2026-01-01T00:00:00Z',source:'synthetic',auth_index:'A',tokens:{input_tokens:100,total_tokens:100},request_id:'execution-A',diagnostics_id:'a'.repeat(64),diagnostics_instance_id:'instance-A',cache_observation:obs(absent),cache_route:{version:1,attempt_count:1}};
 const snapshot={apis:{endpoint:{models:{model:{details:[detail]}}}}};
 for(const collect of [collectUsageDetails,collectUsageDetailsWithEndpoint]){
  const [row]=collect(snapshot);
  assert.equal(row.diagnostics_id,detail.diagnostics_id);
  assert.equal(row.diagnostics_instance_id,'instance-A');
  assert.equal(row.request_id,'execution-A');
  assert.equal(row.cache_observation.read.state,'absent');
  assert.equal(row.cache_route, undefined);
 }
});

test('import preflight rejects contradictory cache evidence without inventing old provenance', async () => {
 const {analyzeUsageImport,discardDraftCacheRoutes}=await vite.ssrLoadModule('/src/utils/usage/importPreflight.ts');
 const detail={timestamp:'2026-01-01T00:00:00Z',source:'synthetic',auth_index:'A',tokens:{input_tokens:100,output_tokens:1,reasoning_tokens:0,cached_tokens:0,cache_read_tokens:0,cache_creation_tokens:0,total_tokens:101},failed:false};
 const envelope=(observation)=>({version:3,usage:{apis:{endpoint:{models:{model:{details:[{...detail,...(observation ? {cache_observation:observation}: {})}]}}}}}});
 assert.equal(analyzeUsageImport(envelope(obs(absent))).valid,true);
 assert.equal(analyzeUsageImport(envelope({version:1,read:{state:'absent',value:null},write:{state:'present',value:0,source:'cached_tokens'}})).valid,true);
 assert.equal(analyzeUsageImport(envelope(obs({state:'invalid',value:null}))).valid,true);
 assert.equal(analyzeUsageImport(envelope()).valid,true);
 assert.equal(analyzeUsageImport(envelope(obs({state:'absent',value:0}))).valid,false);
 assert.equal(analyzeUsageImport(envelope(obs({state:'present',value:0,source:'x'.repeat(97)}))).valid,false);
 const backup = envelope(obs({state:'present',value:0}));
 const row = backup.usage.apis.endpoint.models.model.details[0];
 row.cache_route = {references:[{kind:'pck',digest:'draft-only'}]};
 assert.equal(analyzeUsageImport(backup).valid,true);
 discardDraftCacheRoutes(backup);
 assert.equal(Object.hasOwn(row,'cache_route'),false);
 assert.equal(row.cache_observation.read.value,0);
});

test('same credential transport failure still describes the retry and transport change', async () => {
 const {cacheExecutionPath}=await vite.ssrLoadModule('/src/lts/cacheDiagnostics/cacheDiagnostics.ts');
 const a={execution_id:'execution',auth_index:'A',transport:'http',outcome:'transport_error'};
 const b={execution_id:'execution',auth_index:'A',transport:'websocket',outcome:'completed'};
 assert.deepEqual(cacheExecutionPath([a,b]), {from:a,final:b,failedBeforeFinal:true,changedCredential:false});
 assert.equal(cacheExecutionPath([{...a,outcome:'completed'},b]).failedBeforeFinal,false);
 assert.equal(cacheExecutionPath([a,{...b,auth_index:'B'}]).changedCredential,true);
 assert.equal(cacheExecutionPath([b]),null);
});

test('the diagnostics list excludes historical usage rows from an older draft Core', async () => {
 const {decodeTracePage}=await vite.ssrLoadModule('/src/lts/cacheDiagnostics/cacheDiagnostics.ts');
 const {readCacheUsageRow}=await vite.ssrLoadModule('/src/lts/cacheDiagnostics/cacheNavigation.ts');
 const base={at:'2026-11-20T08:00:00Z',model:'legacy',available:false,trace_id:'shared-log'};
 const result=decodeTracePage({
  version:1,current_instance_id:'now',history_included:true,
  items:[base,{...base,available:true,instance_id:'now',diagnostics_id:'b'.repeat(64)}],
 });
 assert.equal(result.items.length,1);
 assert.equal(result.items[0].diagnostics_id,'b'.repeat(64));
 const usage=readCacheUsageRow({...base,available:true,cache_read_tokens:7,cache_write_tokens:0,
  cache_route:{version:1,attempt_count:1}});
 assert.equal(usage.available,false);
 assert.equal(usage.cache_read_tokens,7);
 assert.equal(usage.cache_route,undefined);
});

test('diffCachePayloads prioritizes prefix-risk fields and preserves scalar values', () => {
 const prev = body({
  input: { digest: 'a'.repeat(64) },
  previous_response_id: { digest: 'b'.repeat(64) },
  'reasoning.effort': { digest: 'c'.repeat(64), value: 'low' },
  tools: { digest: 'd'.repeat(64) },
 });
 const next = body({
  input: { digest: 'e'.repeat(64) },
  'reasoning.effort': { digest: 'f'.repeat(64), value: 'high' },
  store: { digest: '1'.repeat(64), value: 'false' },
 });
 assert.deepEqual(diffCachePayloads(prev, next), [
  { field: 'reasoning.effort', kind: 'changed', beforeValue: 'low', afterValue: 'high', turnExpected: false },
  { field: 'store', kind: 'added', beforeValue: undefined, afterValue: 'false', turnExpected: false },
  { field: 'tools', kind: 'removed', beforeValue: undefined, afterValue: undefined, turnExpected: false },
  { field: 'input', kind: 'changed', beforeValue: undefined, afterValue: undefined, turnExpected: true },
  { field: 'previous_response_id', kind: 'removed', beforeValue: undefined, afterValue: undefined, turnExpected: true },
 ]);
 assert.equal(diffCachePayloads({ ...prev, known: false }, next), null);
});

test('shortCredentialLabel keeps short names, hex prefixes and named suffixes distinct', () => {
 assert.equal(shortCredentialLabel('auth-a'), 'auth-a');
 assert.equal(shortCredentialLabel('a706d87d64251877'), 'a706d8…');
 assert.notEqual(shortCredentialLabel('codex-oauth-1'), shortCredentialLabel('codex-oauth-2'));
 assert.equal(shortCredentialLabel('codex-oauth-1'), 'codex-…th-1');
});
test('cache navigation normalizes diagnostic digests and preserves opaque identifiers', async () => {
  const { readCacheLocation, cacheLocationSearch } = await vite.ssrLoadModule('/src/lts/cacheDiagnostics/cacheNavigation.ts');
  const upper = 'AB'.repeat(32);
  const query = new URLSearchParams({ diagnostics: upper, execution: upper, instance: 'Instance-A' });
  const location = readCacheLocation(query);
  assert.equal(location.diagnostics_id, upper.toLowerCase());
  assert.equal(location.request_id, upper);
  assert.equal(location.instance_id, 'Instance-A');
  assert.equal(new URLSearchParams(cacheLocationSearch(location)).get('diagnostics'), upper.toLowerCase());
  assert.equal(readCacheLocation(new URLSearchParams({ diagnostics: 'x'.repeat(64) })).diagnostics_id, undefined);
});
