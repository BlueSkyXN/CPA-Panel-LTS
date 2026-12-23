import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createServer } from 'vite';
import i18next from 'i18next';

const vite = await createServer({ appType:'custom', logLevel:'silent', server:{middlewareMode:true} });
test.after(()=>vite.close());
const nav = await vite.ssrLoadModule('/src/components/config/configNavigation.ts');
const { describeConfigSaveIssue } = await vite.ssrLoadModule('/src/components/config/configSaveIssue.ts');
const { DEFAULT_VISUAL_VALUES } = await vite.ssrLoadModule('/src/types/visualConfig.ts');
const { FLOW_FIELDS } = await vite.ssrLoadModule('/src/lts/flowControl/model.ts');
const resources = {};
for (const locale of ['en','zh-CN','zh-TW','ru']) {
  const shared=JSON.parse(fs.readFileSync(new URL(`../../i18n/locales/${locale}.json`,import.meta.url)));
  const lts=JSON.parse(fs.readFileSync(new URL(`../../lts/i18n/${locale}.lts.json`,import.meta.url)));
  const merge=(a,b)=>Object.fromEntries([...new Set([...Object.keys(a),...Object.keys(b)])].map(key=>[key,
    a[key] && b[key] && typeof a[key]==='object' && typeof b[key]==='object' && !Array.isArray(b[key]) ? merge(a[key],b[key]) : b[key] ?? a[key]]));
  resources[locale]={translation:merge(shared,lts)};
}
const i18n=i18next.createInstance(); await i18n.init({lng:'zh-CN',resources,fallbackLng:'en'});

test('save diagnostics use the submitted key and never display a flattened or unrelated line', () => {
  const yaml = '# note\r\nupstream:\r\n  codex:\r\n    luna-reserve:\r\n      enabled: true\r\n';
  const field = 'upstream.codex.luna-reserve.enabled';
  const problem = { status: 422, apiCode: 'invalid_config', details: {
    code: 'invalid_config_type', field, expected: 'boolean', line: 41, column: 12, message: 'privateValue',
  }};
  const issue = describeConfigSaveIssue(problem, 'write', yaml);
  assert.equal(issue.kind, 'invalid_config_type');
  assert.equal(issue.visualField, 'codexLunaReserveEnabled');
  assert.deepEqual([issue.line, issue.column, issue.expected], [5, 7, 'boolean']);
  assert.ok(!JSON.stringify(issue).includes('privateValue'));
  const old = describeConfigSaveIssue({
    status: 400, apiCode: 'invalid_config',
    message: 'yaml: unmarshal errors:\n  line 41: field upstream not found in type config.legacyConfig',
  }, 'write', yaml, new Set(['codexLunaReserveEnabled']));
  assert.equal(old.kind, 'section');
  assert.equal(old.section, 'upstream');
  assert.equal(old.editedField, 'codexLunaReserveEnabled');
  assert.equal(old.line, undefined);
  assert.equal(old.field, undefined);
  const unrelated = describeConfigSaveIssue({ ...problem, details: { ...problem.details,
    field: 'privateValue', expected: 'privateValue' } }, 'write', yaml);
  assert.equal(unrelated.line, undefined);
  assert.ok(!JSON.stringify(unrelated).includes('privateValue'));
});

test('save feedback distinguishes failed checks, uncertain writes and acknowledged writes', () => {
  const timeout = { name: 'ApiError', code: 'ECONNABORTED' };
  for (const [phase, kind] of [['check', 'check'], ['write', 'unknown'], ['readback', 'readback']]) {
    assert.equal(describeConfigSaveIssue(timeout, phase, '').kind, kind);
  }
  assert.equal(describeConfigSaveIssue({ status: 502 }, 'write', '').kind, 'unknown');
  assert.equal(describeConfigSaveIssue({ status: 500, apiCode: 'write_failed' }, 'write', '').kind, 'write_failed');
  for (const locale of Object.keys(resources)) {
    const keys = Object.keys(resources.en.translation.config_management.save_error);
    assert.deepEqual(Object.keys(resources[locale].translation.config_management.save_error).sort(), keys.sort());
  }
});

test('eight domains own every editable field once; flow fields live on the dedicated page',()=>{
  // Flow-control fields are edited on /flow-control with their own draft, so the
  // config editor owns every visual value that is not flow-only or internal.
  const expected=Object.keys(DEFAULT_VISUAL_VALUES).filter(f=>!['streaming','codexAbnormalReasoningRetryEnabled',...FLOW_FIELDS].includes(f));
  expected.push(...Object.keys(DEFAULT_VISUAL_VALUES.streaming).map(f=>`streaming.${f}`));
  const owned=nav.CONFIG_DOMAINS.flatMap(d=>d.pages.flatMap(p=>p.fields));
  assert.equal(nav.CONFIG_DOMAINS.length,8);
  assert.equal(new Set(owned).size,owned.length);
  assert.deepEqual([...owned].sort(),expected.sort());
  assert.deepEqual(Object.keys(nav.CONFIG_FIELDS).sort(),expected.sort());
  for(const id of owned) assert.equal(nav.locateConfigField(id).field,id);
});
test('legacy directory aliases preserve valid destinations without inventing fields',()=>{
  for(const [section,subsection,target] of [
    ['server','server-tls',['service','listener']],['auth','auth-credentials',['service','credentials']],
    ['system','headers',['headers','claude']],['system','runtime',['operations','runtime']],
    ['system','network',['routing','connection']],['system','plugins',['plugins','runtime']],
    ['quota',null,['routing','fallback']],['streaming',null,['routing','streaming']],
    ['payload','payload-overrides',['payload','overrides']],
  ]){
    const actual=nav.resolveConfigLocation(section,subsection); assert.deepEqual([actual.section,actual.subsection],target);assert.equal(actual.migrated,true);
  }
  assert.deepEqual(nav.resolveConfigLocation('unknown','invalid','not-a-field'),nav.DEFAULT_CONFIG_LOCATION);
  assert.equal(nav.resolveConfigLocation('codex-policy','hedging','invalid').subsection,'hedging');
  assert.equal(nav.resolveConfigLocation('operations','runtime','codexAbnormalReasoningRetryHedgeDelayMs').subsection,'hedging');
});
test('local search finds Chinese, English and exact YAML keys without receiving values',()=>{
  for(const [query,field] of [['对冲延迟','codexAbnormalReasoningRetryHedgeDelayMs'],['hedge-delay-ms','codexAbnormalReasoningRetryHedgeDelayMs'],['Redis 保留时间','redisUsageQueueRetentionSeconds'],['图像生成','disableImageGeneration']]) assert.equal(nav.searchConfigFields(query,i18n.t)[0]?.field,field);
  assert.deepEqual(nav.searchConfigFields('sk-not-part-of-the-static-catalogue',i18n.t),[]);
  assert.deepEqual(nav.searchConfigFields('  ',i18n.t),[]);
});
test('navigation metadata resolves in all four languages',()=>{
  for(const locale of Object.keys(resources)){
    const t=i18n.getFixedT(locale);
    for(const key of [...Object.values(nav.CONFIG_FIELDS).map(f=>f.labelKey),...nav.CONFIG_DOMAINS.flatMap(d=>[nav.domainLabelKey(d.id),...d.pages.map(p=>nav.pageLabelKey(d.id,p.id))])]){
      assert.equal(i18n.exists(key,{lng:locale,fallbackLng:false}),true,`${locale}: ${key}`);assert.notEqual(t(key),key);
    }
  }
});
test('only same-config navigation parameters bypass dirty-route protection',()=>{
  const current={pathname:'/config',search:'?section=operations&other=1',hash:''};
  assert.equal(nav.isConfigNavigationChange(current,{...current,search:'?other=1&section=codex-policy&subsection=hedging&field=codexAbnormalReasoningRetryHedgeDelayMs'}),true);
  for(const next of [{...current,pathname:'/login'},{...current,search:'?other=2'},{...current,hash:'#changed'}])assert.equal(nav.isConfigNavigationChange(current,next),false);
});

test('all pages provide localized task guidance and shared decision help', () => {
  const helpKeys = ['editor_help', 'reading', 'hedging_needs_retry', 'hedging_off', 'hedging_ready', 'open_scope', 'buffer_warning', 'default_reference'];
  for (const locale of Object.keys(resources)) {
    const guidance = resources[locale].translation.config_management.editor.guidance;
    assert.deepEqual(Object.keys(guidance.pages).sort(), nav.CONFIG_DOMAINS.map(d => d.id).sort());
    for (const domain of nav.CONFIG_DOMAINS) {
      assert.deepEqual(Object.keys(guidance.pages[domain.id]).sort(), domain.pages.map(p => p.id).sort());
      for (const page of domain.pages) assert.ok(guidance.pages[domain.id][page.id].length > 15);
    }
    for (const key of helpKeys) assert.ok(guidance[key]?.length, `${locale}: ${key}`);
    assert.ok(guidance.default_reference.includes('{{value}}'));
  }
  assert.equal(nav.CONFIG_FIELDS.codexAbnormalReasoningRetryHedgeDelayMs.defaultReference, '1000 ms');
  assert.equal(nav.CONFIG_FIELDS.codexAbnormalReasoningRetryMaxRetries.defaultReference, '2');
});

test('search accepts canonical v8 paths and existing aliases',()=>{
  for (const [key,field] of [
    ['server.host','host'], ['logging-to-file','loggingToFile'], ['observability.logs.request-log','requestLog'],
    ['upstream.codex.model-fallback.enabled','codexModelFallbackEnabled'], ['用量明细保留上限','usageDetailMaxRecords'],
  ]) assert.equal(nav.searchConfigFields(key,i18n.t)[0]?.field,field);
});
