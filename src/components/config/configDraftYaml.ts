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
    const doc = parseConfigDocument(yamlContent);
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
