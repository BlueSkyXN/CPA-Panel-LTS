import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'yaml';
import { createServer } from 'vite';

const vite = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
const { useVisualConfig } = await vite.ssrLoadModule('/src/hooks/useVisualConfig.ts');
const { useAuthStore } = await vite.ssrLoadModule('/src/stores/useAuthStore.ts');
test.after(() => vite.close());

function apply(source, edit, target = source) {
  let output;
  function Harness() {
    const config = useVisualConfig();
    const [phase, setPhase] = useState(0);
    if (phase === 0) {
      const loaded = config.loadVisualValuesFromYaml(source);
      assert.equal(loaded.ok, true);
      setPhase(1);
    } else if (phase === 1) {
      config.setVisualValues(edit(config.visualValues));
      setPhase(2);
    } else output = config.applyVisualChangesToYaml(target);
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  return output;
}

test('auto routing edits preserve order, explicit disable and unrelated v8 settings', () => {
  useAuthStore.setState({ supportsAutoModel: true });
  const original = 'config-version: 8\nrouting:\n  strategy: fill-first\n  auto-model:\n    enabled: true\n    candidates: [b, a]\n    future: keep\n';
  const saved = apply(original, (values) => {
    assert.equal(values.autoModelEnabled, true);
    assert.equal(values.autoModelCandidates, 'b\na');
    return { autoModelEnabled: false, autoModelCandidates: 'free\nb' };
  });
  assert.deepEqual(parse(saved).routing, { strategy: 'fill-first', 'auto-model': { enabled: false, candidates: ['free', 'b'], future: 'keep' } });
  assert.deepEqual(parse(apply(saved, () => ({autoModelEnabled: true}))).routing['auto-model'].candidates, ['free','b']);
  const old = 'config-version: 8\nserver: {port: 8317}\n';
  assert.equal(parse(apply(old, (values) => {
    assert.equal(values.autoModelEnabled, false);
    return { port: '8400' };
  })).routing?.['auto-model'], undefined);
  const anchored = 'config-version: 8\nshared: &policy {enabled: true, future: keep}\nrouting: {auto-model: *policy}\n';
  assert.throws(() => apply(anchored, () => ({autoModelEnabled: false})));
  useAuthStore.setState({supportsAutoModel: false});
  assert.throws(() => apply(old, () => ({autoModelEnabled: true})));
});

test('Codex compaction keeps neighbouring client fields, comments and independent overrides', () => {
  const source = 'config-version: 8\nclient:\n  codex:\n    optimize-multi-agent-v2: true # preserve\n    compaction:\n      future: 8\n      summary-prefix: prefix # adjacent\n';
  const edited = apply(source, ({codexCompaction}) => {
    assert.deepEqual(codexCompaction, {profile:'codex', prompt:'', prefix:'prefix'});
    return {codexCompaction:{...codexCompaction, profile:'legacy',prompt:'first\nsecond "quoted"'}};
  });
  const c = parse(edited).client.codex;
  assert.deepEqual(c.compaction, {future:8, 'summary-prefix':'prefix', 'prompt-profile':'legacy', 'summary-prompt':'first\nsecond "quoted"'});
  assert.match(edited, /# preserve/);
  assert.match(edited, /# adjacent/);
  const reset=apply(edited,()=>({codexCompaction:{profile:'codex',prompt:'',prefix:''}}));
  assert.deepEqual(parse(reset).client.codex.compaction,{future:8});
  assert.equal(parse(reset).client.codex['optimize-multi-agent-v2'],true);
  assert.equal(parse(reset).oauth,undefined);
});

test('Codex video stays off unless selected, preserves other multimedia fields and YAML comments', () => {
  const source = 'config-version: 8\nmultimedia:\n  disable-image-generation: chat # keep\n  vendor: extra\n';
  const unchanged = apply(source, (v) => {
    assert.equal(v.codexVideo, false);
    return { port: '8400' };
  });
  assert.equal(parse(unchanged).multimedia['codex-video'], undefined);
  const enabled = apply(source, () => ({ codexVideo: true }));
  assert.match(enabled, /# keep/);
  const saved = apply(enabled, (v) => {
    assert.equal(v.codexVideo, true);
    return { codexVideo: false };
  });
  assert.deepEqual(parse(saved).multimedia, {
    'disable-image-generation': 'chat', vendor: 'extra', 'codex-video': false,
  });
  assert.equal(parse(saved)['codex-video'], undefined);
});

test('visual edits preserve Core v8.1.32 client recognition and cooldown response settings', () => {
  const source = `config-version: 8
client:
  codex:
    extra-user-agents: [custom_client, "Editor/"] # client names
routing:
  cooldown:
    status-code: 529 # keep status
    transient-error-cooldown-seconds: 30
`;
  const edited = apply(source, ({ codexCompaction }) => ({
    codexCompaction: { ...codexCompaction, profile: 'legacy' },
    transientErrorCooldownSeconds: '20',
  }));
  const config = parse(edited);
  assert.deepEqual(config.client.codex['extra-user-agents'], ['custom_client', 'Editor/']);
  assert.equal(config.client.codex.compaction['prompt-profile'], 'legacy');
  assert.equal(config.routing.cooldown['status-code'], 529);
  assert.equal(config.routing.cooldown['transient-error-cooldown-seconds'], 20);
  assert.match(edited, /# client names/);
  assert.match(edited, /# keep status/);
});
