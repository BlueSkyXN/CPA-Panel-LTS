#!/usr/bin/env node
// 只列出目标工作区的编辑器元数据。独立管理页面和运行时能力需另外核对。
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer } from 'vite';

const args = process.argv.slice(2);
if (args.includes('--help') || args.length > 1) {
  console.log('在 Panel 根目录运行 node list-settings.mjs [字段 ID 或配置路径片段]');
  process.exitCode = args.length > 1 ? 2 : 0;
} else {
  const root = process.cwd();
  const navPath = '/src/components/config/configNavigation.ts';
  const sourcePath = '/src/components/config/configSourceNavigation.ts';
  const projectionPath = '/src/utils/v8VisualProjection.ts';
  if (!existsSync(root + navPath)) {
    throw new Error('当前目录缺少 Panel 配置注册表，请核对工作区与版本。');
  }
  const vite = await createServer({
    root,
    configFile: false,
    envFile: false,
    appType: 'custom',
    logLevel: 'silent',
    resolve: { alias: { '@': resolve(root, 'src') } },
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { CONFIG_FIELDS, locateConfigField } = await vite.ssrLoadModule(navPath);
    const projection = existsSync(root + projectionPath)
      ? await vite.ssrLoadModule(projectionPath)
      : {};
    const canonical = projection.canonicalYamlKey;
    const sections = existsSync(root + sourcePath)
      ? (await vite.ssrLoadModule(sourcePath)).YAML_SECTIONS
      : null;
    if (sections !== null && !Array.isArray(sections)) throw new Error('无法识别源码定位表。');

    const fields = Object.entries(CONFIG_FIELDS).map(([field, meta]) => {
      const location = locateConfigField(field);
      if (!location || !meta.yamlKey) throw new Error('配置字段缺少入口或 YAML 路径：' + field);
      return {
        kind: 'visual-registration',
        field,
        section: location.section,
        page: location.subsection,
        editorKey: meta.yamlKey,
        path: canonical ? canonical(meta.yamlKey) : null,
      };
    });
    const source = (sections ?? []).map(({ id, path }) => ({ kind: 'yaml-navigation', field: id, path }));
    const query = (args[0] ?? '').trim().toLowerCase();
    const matches = [...fields, ...source].filter(({ field, editorKey, path }) =>
      [field, editorKey, path].some((key) => key?.toLowerCase().includes(query))
    );
    console.log(JSON.stringify({
      scope: 'config-editor-only',
      canonicalMappingAvailable: typeof canonical === 'function',
      sourceIndexAvailable: sections !== null,
      registeredFields: fields.length,
      sourceSections: sections === null ? null : source.length,
      matches,
    }, null, 2));
  } finally {
    await vite.close();
  }
}
