import { isRecord } from '@/utils/helpers';
import { canonicalYamlKey } from '@/utils/v8VisualProjection';
import { CONFIG_FIELDS, type ConfigFieldId } from './configNavigation';
import { findConfigKey, inspectConfigSource } from './configSourceNavigation';

const diagnostics = [
  'unsupported_config_field',
  'invalid_config_type',
  'invalid_config_value',
  'duplicate_config_key',
  'invalid_yaml',
  'invalid_config',
  'read_only_field',
  'flow_control_update_rejected',
  'write_failed',
] as const;
const expectedTypes = ['boolean', 'integer', 'number', 'string', 'mapping', 'sequence'] as const;

export type ConfigSavePhase = 'check' | 'write' | 'readback';
export type ConfigSaveIssue = {
  kind: (typeof diagnostics)[number] | 'section' | 'check' | 'unknown' | 'readback' | 'rejected';
  status?: number;
  code?: string;
  field?: string;
  visualField?: ConfigFieldId;
  section?: string;
  editedField?: ConfigFieldId;
  line?: number;
  column?: number;
  previousLine?: number;
  expected?: (typeof expectedTypes)[number];
  choices?: string;
};

// 旧 Core 的报错行号来自内部重排后的 YAML。只在提交的草稿中找到同名键时定位；
// 错误正文可能包含配置值，不把它带入通知、技术详情或路由。
export function describeConfigSaveIssue(
  error: unknown,
  phase: ConfigSavePhase,
  draft: string,
  edits?: ReadonlySet<string>
): ConfigSaveIssue {
  const failure = isRecord(error) ? error : {};
  const status = typeof failure.status === 'number' ? failure.status : undefined;
  const transport = ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'].find(
    (item) => item === failure.code
  );
  if (phase !== 'write') return { kind: phase, status, code: transport };
  const data = isRecord(failure.details) ? failure.details : {};
  const code =
    diagnostics.find((key) => key === data.code) ??
    diagnostics.find((key) => key === failure.apiCode);
  if (!code) {
    const uncertain =
      status === 408 ||
      (status !== undefined && status >= 500) ||
      (status === undefined && (failure.name === 'ApiError' || !!transport));
    return { kind: uncertain ? 'unknown' : 'rejected', status, code: transport };
  }
  const fields = Object.keys(CONFIG_FIELDS) as ConfigFieldId[];
  if (code === 'invalid_config' && typeof failure.message === 'string') {
    const section = /\bfield ([a-z][a-z0-9-]*) not found in type config\.legacyConfig\b/.exec(
      failure.message
    )?.[1];
    if (section) {
      const inSection = fields.filter((id) =>
        canonicalYamlKey(CONFIG_FIELDS[id].yamlKey).startsWith(section + '.')
      );
      if (inSection.length) {
        const editedField = edits?.size === 1 ? inSection.find((id) => edits.has(id)) : undefined;
        return { kind: 'section', section, editedField, status, code };
      }
    }
  }
  const issue: ConfigSaveIssue = { kind: code, status, code };
  const path =
    code === 'read_only_field' && typeof data.field === 'string'
      ? data.field.split('/').join('.')
      : data.field;
  if (
    typeof path !== 'string' ||
    path.length > 256 ||
    !/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*$/.test(path)
  )
    return issue;
  const { document } = inspectConfigSource(draft);
  const key = document && findConfigKey(document, path);
  if (!key?.exact) return issue;
  const lines = draft.slice(0, key.from).split(/\r\n?|\n|\u0085|\u2028|\u2029/);
  issue.field = path;
  issue.line = lines.length;
  issue.column = Array.from(lines[lines.length - 1]).length + 1;
  issue.visualField = fields.find((id) => canonicalYamlKey(CONFIG_FIELDS[id].yamlKey) === path);
  if (
    typeof data.previous_line === 'number' &&
    Number.isInteger(data.previous_line) &&
    data.previous_line > 0 &&
    data.previous_line < issue.line
  )
    issue.previousLine = data.previous_line;
  issue.expected = expectedTypes.find((key) => key === data.expected);
  if (
    code === 'invalid_config_value' &&
    typeof data.expected === 'string' &&
    /^(?:[a-z0-9-]+(?:, [a-z0-9-]+)+|\[\d+, \d+\))$/.test(data.expected) &&
    data.expected.length <= 120
  ) {
    issue.choices = data.expected;
  }
  return issue;
}
