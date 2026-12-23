import { isMap, isScalar } from 'yaml';
import { parseConfigDocument } from '@/utils/v8VisualProjection';

// 只索引固定的配置键，不把映射内的账号、资源名和密钥加入搜索结果。
export const YAML_SECTIONS = [
  { id: 'allowlists', path: 'access.resource-allowlists' },
  { id: 'oauthSettings', path: 'oauth.settings' },
  { id: 'oauthErrors', path: 'oauth.request-scoped-errors' },
  { id: 'ice', path: 'oauth.providers.codex.live-media-relay.ice-servers' },
] as const;

export function inspectConfigSource(content: string) {
  try {
    return { document: parseConfigDocument(content) };
  } catch (error) {
    // YAML 异常的 message 会包含整行原文。定位错误时只取偏移与行列。
    const offset =
      error && typeof error === 'object' && 'pos' in error && Array.isArray(error.pos)
        ? Number(error.pos[0]) || 0
        : 0;
    const lines = content.slice(0, offset).split(/\r\n?|\n|\u0085|\u2028|\u2029/);
    const duplicate = !!error && typeof error === 'object' && 'code' in error && error.code === 'DUPLICATE_KEY';
    return { issue: { line: lines.length, column: lines[lines.length - 1].length + 1, offset,
      ...(duplicate ? { duplicate: true } : {}) } };
  }
}

export function findConfigKey(doc: ReturnType<typeof parseConfigDocument>, path: string) {
  let node: unknown = doc.contents;
  let match: { from: number; to: number; exact: boolean } | undefined;
  const parts = path.split('.');
  for (const [index, name] of parts.entries()) {
    if (!isMap(node)) break;
    const pair = node.items.find((item) => isScalar(item.key) && item.key.value === name);
    if (!pair || !isScalar(pair.key) || !pair.key.range) break;
    const [from, to] = pair.key.range;
    match = { from, to, exact: index === parts.length - 1 };
    node = pair.value;
  }
  return match;
}
