#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
GENERATOR="$ROOT_DIR/scripts/generate-lts-release-notes.sh"

fail() {
  printf 'release notes generator test failed: %s\n' "$*" >&2
  exit 1
}

assert_contains() {
  local file="$1"
  local expected="$2"
  if ! grep -Fq -- "$expected" "$file"; then
    printf 'expected %s to contain: %s\n' "$file" "$expected" >&2
    sed -n '1,160p' "$file" >&2
    exit 1
  fi
}

assert_not_contains() {
  local file="$1"
  local unexpected="$2"
  if grep -Fq -- "$unexpected" "$file"; then
    printf 'expected %s not to contain: %s\n' "$file" "$unexpected" >&2
    sed -n '1,160p' "$file" >&2
    exit 1
  fi
}

assert_equals() {
  local file="$1"
  local expected="$2"
  local actual
  actual="$(cat "$file")"
  if [[ "$actual" != "$expected" ]]; then
    printf 'expected %s to equal %q, got %q\n' "$file" "$expected" "$actual" >&2
    exit 1
  fi
}

expect_failure() {
  local expected="$1"
  local tag="$2"
  local stdout_file="$FIXTURE_DIR/stdout"
  local stderr_file="$FIXTURE_DIR/stderr"

  if PATH="$MOCK_BIN:$PATH" GH_MOCK_LOG="$GH_MOCK_LOG" \
    bash "$FIXTURE_DIR/repo/scripts/generate-lts-release-notes.sh" \
      --tag "$tag" >"$stdout_file" 2>"$stderr_file"; then
    fail "$tag unexpectedly succeeded"
  fi
  assert_contains "$stderr_file" "$expected"
}

assert_contains "$ROOT_DIR/.github/workflows/release.yml" '--notes-file "$GITHUB_WORKSPACE/release-notes.md"'
assert_contains "$ROOT_DIR/.github/workflows/release.yml" '--title-file "$GITHUB_WORKSPACE/release-title.txt"'
assert_contains "$ROOT_DIR/.github/release.yml" 'title: 变更记录'

FIXTURE_DIR=$(mktemp -d)
trap 'rm -rf "$FIXTURE_DIR"' EXIT
MOCK_BIN="$FIXTURE_DIR/bin"
GH_MOCK_LOG="$FIXTURE_DIR/gh.log"
mkdir -p "$FIXTURE_DIR/repo/scripts" "$MOCK_BIN"
cp "$GENERATOR" "$FIXTURE_DIR/repo/scripts/"

cat >"$MOCK_BIN/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >>"${GH_MOCK_LOG:?}"
if [[ "${1:-}" == "api" ]]; then
  if [[ "${GH_MOCK_FAIL:-false}" == "true" ]]; then
    exit 1
  fi
  if [[ "${GH_MOCK_MODE:-single}" == "categorized" ]]; then
    cat <<'NOTES'
## What's Changed
### 新增功能
* feat(panel): add config search by @maintainer in https://example.invalid/pull/2
### 问题修复
* fix(panel): keep the final behavior by @maintainer in https://example.invalid/pull/1

## New Contributors
* @contributor made their first contribution in https://example.invalid/pull/2

**Full Changelog**: https://example.invalid/compare
NOTES
    exit 0
  fi
  cat <<'NOTES'
## What's Changed
### 变更记录
* fix(panel): keep the final behavior by @maintainer in https://example.invalid/pull/1

**Full Changelog**: https://example.invalid/compare
NOTES
  exit 0
fi
exit 1
EOF
chmod +x "$MOCK_BIN/gh"

cd "$FIXTURE_DIR/repo"
git init -q
git config user.name fixture
git config user.email fixture@example.invalid

printf 'base\n' >fixture.txt
git add fixture.txt
git commit -qm base
git tag -a v1-lts-0.0.1 \
  -m 'Panel LTS: base release' \
  -m 'Companion-Core: v1-lts-0.0.1'

printf 'upstream\n' >>fixture.txt
git commit -qam upstream
git tag -a v1.99.0 -m 'upstream v1.99.0'

printf 'release\n' >>fixture.txt
git commit -qam release
git tag -a v1-lts-0.0.2 \
  -m 'Panel LTS: explicit summary survives release ordering' \
  -m 'Companion-Core: v1-lts-0.0.2'

output_file="$FIXTURE_DIR/release-notes.md"
title_file="$FIXTURE_DIR/release-title.txt"
PATH="$MOCK_BIN:$PATH" GH_MOCK_LOG="$GH_MOCK_LOG" \
  bash scripts/generate-lts-release-notes.sh \
    --tag v1-lts-0.0.2 \
    --notes-file "$output_file" \
    --title-file "$title_file"

assert_equals "$title_file" 'v1-lts-0.0.2'
assert_contains "$output_file" '> Panel LTS: explicit summary survives release ordering'
assert_not_contains "$output_file" '## 摘要'
assert_not_contains "$output_file" '## 本版要点'
assert_contains "$output_file" '| 配套 CPA-Core-LTS | [`v1-lts-0.0.2`](https://github.com/BlueSkyXN/CPA-Core-LTS/releases/tag/v1-lts-0.0.2) |'
assert_contains "$output_file" '`management.html`'
assert_contains "$output_file" '## 变更明细'
assert_contains "$output_file" '**完整变更**: https://example.invalid/compare'
assert_not_contains "$output_file" '## What'"'"'s Changed'
assert_not_contains "$output_file" '**Full Changelog**:'
assert_not_contains "$output_file" '### 变更记录'
assert_contains "$GH_MOCK_LOG" 'previous_tag_name=v1-lts-0.0.1'
assert_not_contains "$GH_MOCK_LOG" 'previous_tag_name=v1.99.0'

# Structured annotated tag body using git-safe labels + categorized PR notes.
printf 'structured\n' >>fixture.txt
git commit -qam structured
git tag -a v1-lts-0.0.8 \
  -m '新增可视化配置字段与账号重新登录入口' \
  -m $'升级须知：\n- 下载原始 YAML 可能包含密钥，请妥善保管。\n\n本版变化：\n- **新增**：配置面板支持按路径搜索和跳转源码。' \
  -m 'Companion-Core: v1-lts-0.0.8'

structured_file="$FIXTURE_DIR/release-notes-structured.md"
structured_title="$FIXTURE_DIR/release-title-structured.txt"
PATH="$MOCK_BIN:$PATH" GH_MOCK_LOG="$GH_MOCK_LOG" GH_MOCK_MODE=categorized \
  bash scripts/generate-lts-release-notes.sh \
    --tag v1-lts-0.0.8 \
    --notes-file "$structured_file" \
    --title-file "$structured_title"

assert_equals "$structured_title" 'v1-lts-0.0.8'
assert_contains "$structured_file" '> 新增可视化配置字段与账号重新登录入口'
assert_contains "$structured_file" '## 升级须知'
assert_contains "$structured_file" '## 本版变化'
assert_not_contains "$structured_file" '## 本版说明'
assert_not_contains "$structured_file" 'Companion-Core:'
assert_contains "$structured_file" '### 新增功能'
assert_contains "$structured_file" '### 问题修复'
assert_contains "$structured_file" '## 新贡献者'

# Verbatim markdown headings created with --cleanup=verbatim.
printf 'verbatim\n' >>fixture.txt
git commit -qam verbatim
git tag -a --cleanup=verbatim v1-lts-0.0.9 \
  -m '支持直接写入 Markdown 标题的标签' \
  -m $'## 本版变化\n\n- 新增表格视图。' \
  -m 'Companion-Core: v1-lts-0.0.9'

verbatim_file="$FIXTURE_DIR/release-notes-verbatim.md"
PATH="$MOCK_BIN:$PATH" GH_MOCK_LOG="$GH_MOCK_LOG" \
  bash scripts/generate-lts-release-notes.sh \
    --tag v1-lts-0.0.9 \
    --notes-file "$verbatim_file"

assert_contains "$verbatim_file" '## 本版变化'
assert_contains "$verbatim_file" '- 新增表格视图。'
assert_not_contains "$verbatim_file" '## 本版说明'

# Plain prose body paragraphs (legacy annotated tags) are preserved under ## 本版说明.
printf 'prose\n' >>fixture.txt
git commit -qam prose
git tag -a v1-lts-0.0.10 \
  -m '恢复请求明细缓存读取率的分档配色' \
  -m $'恢复底色、数值颜色和状态说明。\n\n字段缺失时的显示语义保持不变。' \
  -m 'Companion-Core: v1-lts-0.0.10'

prose_file="$FIXTURE_DIR/release-notes-prose.md"
PATH="$MOCK_BIN:$PATH" GH_MOCK_LOG="$GH_MOCK_LOG" \
  bash scripts/generate-lts-release-notes.sh \
    --tag v1-lts-0.0.10 \
    --notes-file "$prose_file"

assert_contains "$prose_file" '## 本版说明'
assert_contains "$prose_file" '恢复底色、数值颜色和状态说明。'

fallback_file="$FIXTURE_DIR/release-notes-fallback.md"
PATH="$MOCK_BIN:$PATH" GH_MOCK_LOG="$GH_MOCK_LOG" GH_MOCK_FAIL=true \
  bash scripts/generate-lts-release-notes.sh \
    --tag v1-lts-0.0.2 \
    --notes-file "$fallback_file"
assert_contains "$fallback_file" '> Panel LTS: explicit summary survives release ordering'
assert_contains "$fallback_file" '## 变更明细'
assert_contains "$fallback_file" '**完整变更**: https://github.com/BlueSkyXN/CPA-Panel-LTS/compare/v1-lts-0.0.1...v1-lts-0.0.2'

printf 'lightweight\n' >>fixture.txt
git commit -qam lightweight
git tag v1-lts-0.0.3
expect_failure 'must be an annotated tag' v1-lts-0.0.3

printf 'placeholder\n' >>fixture.txt
git commit -qam placeholder
git tag -a v1-lts-0.0.4 \
  -m 'CPA Panel LTS v1-lts-0.0.4' \
  -m 'Companion-Core: v1-lts-0.0.4'
expect_failure 'meaningful user-facing summary' v1-lts-0.0.4

printf 'missing companion\n' >>fixture.txt
git commit -qam missing-companion
git tag -a v1-lts-0.0.5 -m 'Panel LTS: missing companion fixture'
expect_failure 'exactly one Companion-Core' v1-lts-0.0.5

printf 'invalid companion\n' >>fixture.txt
git commit -qam invalid-companion
git tag -a v1-lts-0.0.6 \
  -m 'Panel LTS: invalid companion fixture' \
  -m 'Companion-Core: core-latest'
expect_failure 'must match v*-lts-*' v1-lts-0.0.6

printf 'duplicate companion\n' >>fixture.txt
git commit -qam duplicate-companion
git tag -a v1-lts-0.0.7 \
  -m 'Panel LTS: duplicate companion fixture' \
  -m $'Companion-Core: v1-lts-0.0.6\nCompanion-Core: v1-lts-0.0.7'
expect_failure 'exactly one Companion-Core' v1-lts-0.0.7

printf 'release notes generator tests passed.\n'
