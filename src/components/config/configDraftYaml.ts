import { assertConfigListsUnchanged } from '@/utils/configListConflict';
import { configFileApi, type ConfigYamlSnapshot } from '@/services/api/configFile';
import { isConfigRevisionConflict } from '@/services/api/configRevision';
import {
  joinConfigStream,
  parseConfigDocument,
  serializeConfigHead,
  splitConfigStream,
} from '@/utils/v8VisualProjection';

/**
 * Re-serialize server YAML with the same options the visual merge writes, so a
 * diff only shows real value changes instead of formatting noise. Preserves any
 * trailing multi-document YAML stream segments verbatim.
 */
export function normalizeYamlForVisualDiff(yamlContent: string): string {
  try {
    const { first, tail } = splitConfigStream(yamlContent);
    const doc = parseConfigDocument(yamlContent, { intAsBigInt: true });
    return joinConfigStream(serializeConfigHead(doc, first), tail);
  } catch {
    return yamlContent;
  }
}

/** A user-edited source document replaces a broken visual baseline; validate it on save. */
export function blockingVisualParseError(
  tab: 'visual' | 'source',
  sourceDirty: boolean,
  visualParseError: string | null
): string | null {
  return tab === 'source' && sourceDirty ? null : visualParseError;
}

export type ConfigReviewNotice = 'baseline_changed' | 'revision_conflict';

export function configBaselineChanged(previous: ConfigYamlSnapshot | null, latest: ConfigYamlSnapshot) {
  return previous?.content !== latest.content || previous.revision !== latest.revision;
}

// 即使 Core 再次返回相同的 YAML，412/428 后的第一次操作也只允许刷新预览。
export async function saveReviewedConfig(
  draft: string,
  reviewed: ConfigYamlSnapshot | null,
  latest: ConfigYamlSnapshot,
  notice?: ConfigReviewNotice
): Promise<'saved' | ConfigReviewNotice> {
  if (!reviewed || reviewed.generation !== latest.generation)
    throw new Error('Configuration connection changed');
  if (notice === 'revision_conflict' || configBaselineChanged(reviewed, latest))
    return 'baseline_changed';
  try {
    await configFileApi.saveConfigYaml(draft, latest);
    return 'saved';
  } catch (error) {
    if (isConfigRevisionConflict(error)) return 'revision_conflict';
    throw error;
  }
}

// 流控规则按整表写入。原始草稿基线在重新审阅时保持不变，只有加载新草稿时才更新。
export function mergeFlowConfigDraft(
  baseline: ConfigYamlSnapshot | null,
  latest: ConfigYamlSnapshot,
  rulesEdited: boolean,
  apply: (yaml: string) => string
): string {
  if (!baseline || baseline.generation !== latest.generation)
    throw new Error('Configuration connection changed');
  if (rulesEdited && baseline.content !== latest.content) {
    assertConfigListsUnchanged(
      baseline.content,
      apply(baseline.content),
      latest.content,
      ['flow-control', 'rules']
    );
  }
  return apply(latest.content);
}
