import { normalized, validKeyRef, type ResourceRule } from '@/services/api/resourceAccess';

export type RuleMode = 'allow' | 'deny' | 'shared';

export interface RuleDraft extends ResourceRule {
  mode: RuleMode;
  original?: ResourceRule;
}

export function draftRules(rules: ResourceRule[]): RuleDraft[] {
  return rules.map((rule) => ({
    ...rule,
    original: rule,
    mode: rule.refs.length ? 'allow' : 'deny',
  }));
}

export function draftValue(draft: RuleDraft[]): ResourceRule[] | undefined {
  // 清空选择后必须显式指定拒绝所有，不能自动把空选择写成 []。
  if (draft.some((rule) => rule.mode === 'allow' && !rule.refs.length)) return undefined;
  return draft
    .filter((rule) => rule.mode !== 'shared')
    .map(({ kind, name, mode, refs }) => ({
      kind,
      name,
      refs: mode === 'deny' ? [] : refs,
    }));
}

export function keyChoices(keys: { ref: string; label: string }[], rule: RuleDraft) {
  const choices = new Map<string, string>();
  for (const key of keys) {
    if (validKeyRef(key.ref)) choices.set(normalized(key.ref), key.label);
  }
  // 目录不可用或含已轮换的引用时，仍允许取消及重新勾选原引用。
  for (const ref of rule.original?.refs ?? []) {
    if (!choices.has(normalized(ref))) choices.set(normalized(ref), '');
  }
  const selected = new Set(rule.refs.map(normalized));
  for (const ref of selected) {
    if (!choices.has(ref)) choices.set(ref, '');
  }
  return Array.from(choices, ([ref, label]) => ({ ref, label, checked: selected.has(ref) }));
}
