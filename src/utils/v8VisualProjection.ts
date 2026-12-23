import {
  isMap,
  isNode,
  isScalar,
  isSeq,
  Parser,
  parseAllDocuments,
  parseDocument,
  type Scalar,
  type ScalarTag,
  type DocumentOptions,
  type ParseOptions,
  type SchemaOptions,
} from 'yaml';
type ConfigDocument = ReturnType<typeof parseDocument>;
type ConfigParseOptions = ParseOptions & DocumentOptions & SchemaOptions;

// The Go reader also recognizes bare CR and YAML 1.1 line separators. Each
// replacement is one UTF-16 code unit, so parser offsets still index source.
function parserView(source: string): string {
  return source.replace(/\r(?!\n)|[\u0085\u2028\u2029]/g, '\n');
}

// Match the backend boundary: the first explicit end marker, otherwise the next
// document start. Parser offsets distinguish actual markers from scalar text.
export function splitConfigStream(source: string): { first: string; tail: string } {
  const view = parserView(source);
  let seenDocument = false;
  for (const token of new Parser().parse(view)) {
    if (token.type === 'doc-end' || (seenDocument && token.type === 'document')) {
      return { first: view.slice(0, token.offset), tail: source.slice(token.offset) };
    }
    if (token.type === 'document') seenDocument = true;
  }
  return { first: view, tail: '' };
}

export function validateConfigStream(source: string): void {
  const docs = parseAllDocuments(parserView(source));
  if ('empty' in docs && Array.isArray(docs.errors) && docs.errors.length) {
    throw docs.errors[0];
  }
  for (const doc of docs) {
    if (doc.errors.length) throw doc.errors[0];
    doc.toJS({ mapAsMap: true });
  }
}

// YAML 保留了原标量的 source 和偏移。序列重排也沿用原节点，不能按新下标找旧值。
// 仅在值仍与原文匹配时复用字面量，确保正常修改的端口、限额等仍能写入。
function originalNumberLiteral(node: Scalar, first: string, numberTags: ScalarTag[]): string | undefined {
  const { range, source, tag, value } = node;
  if (!range || !source || (typeof value !== 'number' && typeof value !== 'bigint')) return;
  const originalTag = numberTags.find((entry) => (!tag || tag === entry.tag) && entry.test?.test(source));
  if (!originalTag) return;
  const parsed = originalTag.resolve(source, () => {}, { intAsBigInt: typeof value === 'bigint' });
  if (!Object.is(isScalar(parsed) ? parsed.value : parsed, value)) return;
  const token = first.slice(range[0], range[1]);
  if (token === source) return token;
  // 显式 !!float/!!int 也允许带引号的数值，解析后的 source 已经去掉了引号。
  if (tag && (node.type === 'QUOTE_SINGLE' || node.type === 'QUOTE_DOUBLE')) return token;
}

export class UnsafeConfigNumberError extends Error {}

export function serializeConfigHead(doc: ConfigDocument, first: string): string {
  const bom = first.startsWith('\uFEFF') ? '\uFEFF' : '';
  // 所有数值标签都需要处理。高精度小数舍入到整数时，yaml 可能选择 int 标签。
  const tags = doc.schema.tags;
  const numberTags = tags.filter(
    (tag): tag is ScalarTag => tag.tag === 'tag:yaml.org,2002:int' || tag.tag === 'tag:yaml.org,2002:float'
  );
  doc.schema.tags = tags.map((tag) => {
    const stringify = tag.stringify;
    if (!stringify || !numberTags.includes(tag)) return tag;
    return {
      ...tag,
      stringify(node, ...args) {
        const literal = originalNumberLiteral(node, first, numberTags);
        if (literal !== undefined) return literal;
        const { value } = node;
        if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value))
          throw new UnsafeConfigNumberError('Unsafe integer in visual edit');
        return stringify(node, ...args);
      },
    };
  });
  try {
    return bom + doc.toString({ indent: 2, lineWidth: 120, minContentWidth: 0 });
  } finally {
    doc.schema.tags = tags;
  }
}

export function joinConfigStream(head: string, tail: string): string {
  if (!tail) return head;
  if (
    head &&
    !head.endsWith('\n') &&
    !head.endsWith('\r') &&
    !tail.startsWith('\n') &&
    !tail.startsWith('\r')
  ) {
    return `${head}\n${tail}`;
  }
  return head + tail;
}

/**
 * The Panel pairs only with v8 Core: `/v8/management/config.yaml` always returns the canonical
 * v8 tree. The visual editor still addresses fields by their historical flat names, so this
 * module projects canonical v8 nodes into that editor key space and maps edits back. It does
 * not classify or accept any other configuration layout.
 */
const paths: [string, string][] = [
  ['host', 'server.host'],
  ['github-token', 'server.github-token'],
  ['port', 'server.port'],
  ['max-request-body-bytes', 'server.max-request-body-bytes'],
  ['tls', 'server.tls'],
  ['trusted-proxies', 'server.trusted-proxies'],
  ['commercial-mode', 'server.commercial-mode'],
  ['discovery', 'server.discovery'],
  ['remote-management', 'management'],
  ['api-keys', 'access.api-keys'],
  ['auth-dir', 'oauth.auth-dir'],
  ['auth-auto-refresh-workers', 'oauth.auth-auto-refresh-workers'],
  ['oauth-model-alias', 'oauth.model-alias'],
  ['oauth-excluded-models', 'oauth.excluded-models'],
  ['oauth-model-policy', 'oauth.model-policy'],
  ['oauth-request-scoped-errors', 'oauth.request-scoped-errors'],
  ['oauth-settings', 'oauth.settings'],
  ['credential-concurrency', 'credentials.concurrency'],
  ['credential-in-flight', 'credentials.in-flight'],
  ['force-model-prefix', 'routing.force-model-prefix'],
  ['request-retry', 'routing.retry.request-retry'],
  ['max-retry-credentials', 'routing.retry.max-retry-credentials'],
  ['max-retry-interval', 'routing.retry.max-retry-interval'],
  ['disable-cooling', 'routing.cooldown.disable-cooling'],
  ['save-cooldown-status', 'routing.cooldown.save-cooldown-status'],
  ['transient-error-cooldown-seconds', 'routing.cooldown.transient-error-cooldown-seconds'],
  ['proxy-url', 'requests.proxy-url'],
  ['tls-handshake-timeout-seconds', 'requests.tls-handshake-timeout-seconds'],
  ['passthrough-headers', 'requests.passthrough-headers'],
  ['nonstream-keepalive-interval', 'requests.nonstream-keepalive-interval'],
  ['streaming', 'requests.streaming'],
  ['payload', 'requests.payload'],
  ['reasoning-effort', 'requests.reasoning-effort'],
  ['debug', 'observability.logs.debug'],
  ['logging-to-file', 'observability.logs.logging-to-file'],
  ['request-log', 'observability.logs.request-log'],
  ['logs-max-total-size-mb', 'observability.logs.logs-max-total-size-mb'],
  ['error-logs-max-files', 'observability.logs.error-logs-max-files'],
  ['usage-statistics-enabled', 'observability.usage.usage-statistics-enabled'],
  [
    'redis-usage-queue-retention-seconds',
    'observability.usage.redis-usage-queue-retention-seconds',
  ],
  ['pprof', 'observability.pprof'],
  ['ws-auth', 'oauth.providers.aistudio.ws-auth'],
  ['antigravity', 'oauth.providers.antigravity'],
  ['antigravity-signature-cache-enabled', 'oauth.providers.antigravity.signature-cache-enabled'],
  ['antigravity-signature-bypass-strict', 'oauth.providers.antigravity.signature-bypass-strict'],
  ['quota-exceeded.antigravity-credits', 'oauth.providers.antigravity.antigravity-credits'],
  ['codex-header-defaults', 'oauth.providers.codex.header-defaults'],
  ['codex', 'oauth.providers.codex'],
  ['claude', 'upstream.claude'],
  ['claude-code', 'upstream.claude'],
  ['claude-header-defaults', 'upstream.claude.header-defaults'],
  ['disable-claude-cloak-mode', 'upstream.claude.disable-claude-cloak-mode'],
  ['xai', 'upstream.xai'],
  ['devin', 'oauth.providers.devin'],
  ['google-ultra', 'oauth.providers.google-ultra'],
  ['codex-video', 'multimedia.codex-video'],
  ['disable-image-generation', 'multimedia.disable-image-generation'],
  ['gpt-image-2-base-model', 'multimedia.gpt-image-2-base-model'],
  ['video-result-auth-cache-ttl', 'multimedia.video-result-auth-cache-ttl'],
  ...[
    'disable-codex-cloaking',
    'stream-bootstrap-buffering',
    'stream-bootstrap-timeout',
    'orphan-delegation-compatibility',
    'model-level-cooling',
    'response-steering',
    'cache-affinity',
    'identity-confuse',
    'outbound',
    'zcode-context-usage',
    'client-metadata',
    'desktop-tool-overlay',
    'model-fallback',
    'rate-limit-continuity',
    'luna-reserve',
    'abnormal-reasoning-retry',
  ].map((key): [string, string] => [`codex.${key}`, `upstream.codex.${key}`]),
  ['codex.compaction', 'client.codex.compaction'],
  ['codex.optimize-multi-agent-v2', 'client.codex.optimize-multi-agent-v2'],
];

export function parseConfigDocument(
  content: string,
  options?: ConfigParseOptions
): ConfigDocument {
  validateConfigStream(content);
  const { first } = splitConfigStream(content);
  const doc = options ? parseDocument(first, options) : parseDocument(first);
  if (doc.errors.length || !isMap(doc.contents)) throw new Error('Invalid configuration mapping');
  return doc;
}

const split = (path: string) => path.split('.');
const clone = (node: unknown) => (isNode(node) ? node.clone() : structuredClone(node));

// This is an editor-only projection; the original provider tree is never replaced by it.
export function projectConfigForVisual(content: string): ConfigDocument {
  const original = parseConfigDocument(content);
  const accessKeys = original.getIn(['access', 'api-keys'], true);
  if (original.hasIn(['access', 'api-keys']) && !isSeq(accessKeys))
    throw new Error('Invalid access.api-keys list');
  const view = original.clone();
  if (isMap(view.get('api-keys', true))) view.delete('api-keys');
  for (const [legacy, canonical] of paths) {
    let source = split(canonical);
    if (!original.hasIn(source) && canonical.startsWith('upstream.')) {
      source = split(canonical.replace('upstream.', 'oauth.providers.'));
    }
    if (original.hasIn(source)) {
      const overlay = (node: unknown, target: string[]) => {
        if (isMap(node)) {
          if (node.items.length === 0) view.setIn(target, node.clone());
          for (const pair of node.items)
            overlay(node.get(String(pair.key), true), [...target, String(pair.key)]);
        } else view.setIn(target, clone(node));
      };
      overlay(original.getIn(source, true), split(legacy));
    }
  }
  return view;
}

const pathsBySpecificity = [...paths].sort((a, b) => b[0].length - a[0].length);

function mappedPath(path: string[]): string[] {
  const key = path.join('.');
  const match = pathsBySpecificity.find(([legacy]) => key === legacy || key.startsWith(`${legacy}.`));
  return match ? split(match[1]).concat(path.slice(split(match[0]).length)) : path;
}

export function canonicalYamlKey(key: string): string {
  return mappedPath(split(key)).join('.');
}

export function applyVisualProjection(
  originalYaml: string,
  before: ConfigDocument,
  after: ConfigDocument
): string {
  const { first, tail } = splitConfigStream(originalYaml);
  const original = parseConfigDocument(originalYaml, { intAsBigInt: true });
  const visit = (a: unknown, b: unknown, path: string[]) => {
    if ((isMap(a) && (isMap(b) || b === undefined)) || (isMap(b) && a === undefined)) {
      const keys = new Set(
        [...(isMap(a) ? a.items : []), ...(isMap(b) ? b.items : [])].map((pair) => String(pair.key))
      );
      for (const key of keys)
        visit(isMap(a) ? a.get(key, true) : undefined, isMap(b) ? b.get(key, true) : undefined, [
          ...path,
          key,
        ]);
      if (b === undefined) {
        const target = mappedPath(path);
        const remaining = original.getIn(target, true);
        if (isMap(remaining) && remaining.items.length === 0) original.deleteIn(target);
      }
      return;
    }
    if (String(a) === String(b) && JSON.stringify(a) === JSON.stringify(b)) return;
    if (path[0] === 'enable-gemini-cli-endpoint')
      throw new Error('Unsupported configuration field');
    const target = mappedPath(path);
    for (let length = 1; length < target.length; length++) {
      const parent = target.slice(0, length);
      const node = original.getIn(parent, true);
      if (node !== undefined && !isMap(node) && !(isScalar(node) && node.value === null)) {
        throw new Error('Unsupported configuration mapping');
      }
    }
    if (b === undefined) {
      if (original.hasIn(target)) original.deleteIn(target);
    } else {
      for (let length = 1; length < target.length; length++) {
        const parent = target.slice(0, length);
        if (!isMap(original.getIn(parent, true))) original.setIn(parent, original.createNode({}));
      }
      original.setIn(target, clone(b));
    }
    // A stale legacy spelling must not override a deliberate canonical deletion.
    if (
      target.join('.') !== path.join('.') &&
      !(path[0] === 'api-keys' && isMap(original.get('api-keys', true)))
    ) {
      if (original.hasIn(path)) original.deleteIn(path);
    }
  };
  visit(before.contents, after.contents, []);
  return joinConfigStream(serializeConfigHead(original, first), tail);
}
