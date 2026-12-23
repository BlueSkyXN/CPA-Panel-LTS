#!/usr/bin/env bash
# Generate a CPA-Panel-LTS Release title and body from an authoritative annotated tag.
set -euo pipefail

DEFAULT_REPO="BlueSkyXN/CPA-Panel-LTS"
COMPANION_LABEL="CPA-Core-LTS"
DEFAULT_COMPANION_REPO="BlueSkyXN/CPA-Core-LTS"
COMPANION_TRAILER="Companion-Core"

usage() {
  cat <<'EOF'
Usage: scripts/generate-lts-release-notes.sh --tag v1-lts-X.Y.Z [options]

The tag must be annotated. Release title is the bare version tag (for example
v1-lts-0.2.20). The tag subject becomes the lead subtitle at the top of the
Release body, optional body paragraphs/sections are preserved, and the tag
must contain exactly one companion trailer.

Because git tag strips lines starting with '#' unless --cleanup=verbatim is
passed, plain section labels such as "升级须知：" and "本版变化：" are converted
to Markdown "##" headings automatically:

  新增可视化配置字段与账号重新登录入口

  本版变化：
  - **新增**：配置面板支持按路径搜索和跳转源码。
  - **改进**：请求明细新增表格视图和按需分析。

  Companion-Core: v1-lts-0.2.22

Markdown "##" headings are also supported when the tag is created with
"git tag -a --cleanup=verbatim".

Options:
  --tag TAG                   Required. Existing annotated v*-lts-* tag.
  --repo OWNER/NAME           Override the Panel repository.
  --companion-repo OWNER/NAME Override the Core repository.
  --notes-file PATH           Write notes to PATH instead of stdout.
  --title-file PATH           Write the release title to PATH.
  -h, --help                  Show this help.
EOF
}

tag=""
repo="${GH_REPO:-$DEFAULT_REPO}"
companion_repo="$DEFAULT_COMPANION_REPO"
notes_file=""
title_file=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --tag)
      tag="${2:-}"
      shift 2
      ;;
    --repo)
      repo="${2:-}"
      shift 2
      ;;
    --companion-repo)
      companion_repo="${2:-}"
      shift 2
      ;;
    --notes-file)
      notes_file="${2:-}"
      shift 2
      ;;
    --title-file)
      title_file="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ -z "$tag" ]]; then
  echo "--tag is required" >&2
  usage >&2
  exit 2
fi

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd)
cd "$REPO_ROOT"

if [[ "$tag" != v*-lts-* ]]; then
  echo "Only Panel LTS release tags matching v*-lts-* are supported: $tag" >&2
  exit 1
fi

tag_ref="refs/tags/${tag}"
if ! git rev-parse -q --verify "$tag_ref" >/dev/null; then
  echo "Release tag ${tag} does not exist in this checkout." >&2
  exit 1
fi
if [[ "$(git cat-file -t "$tag_ref" 2>/dev/null || true)" != "tag" ]]; then
  echo "Release tag ${tag} must be an annotated tag." >&2
  exit 1
fi

previous_lts_tag() {
  local current="$1"
  local candidate
  while IFS= read -r candidate; do
    [[ -z "$candidate" || "$candidate" == "$current" ]] && continue
    if git merge-base --is-ancestor "$candidate" "$current" 2>/dev/null; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done < <(git tag --list 'v*-lts-*' --sort=-v:refname)
  return 1
}

previous=""
if previous="$(previous_lts_tag "$tag")"; then
  :
else
  previous=""
fi

tag_file="$(mktemp)"
generated_file="$(mktemp)"
notes_tmp="$(mktemp)"
trap 'rm -f "$tag_file" "$generated_file" "$notes_tmp"' EXIT

git for-each-ref --format='%(contents)' "$tag_ref" >"$tag_file"

if command -v gh >/dev/null 2>&1; then
  generate_args=(api "repos/${repo}/releases/generate-notes" -f "tag_name=${tag}")
  if [[ -n "$previous" ]]; then
    generate_args+=(-f "previous_tag_name=${previous}")
  fi
  gh "${generate_args[@]}" --jq .body >"$generated_file" 2>/dev/null || true
fi

python3 - \
  "$tag" \
  "$repo" \
  "$COMPANION_LABEL" \
  "$companion_repo" \
  "$COMPANION_TRAILER" \
  "$previous" \
  "$tag_file" \
  "$generated_file" \
  "$notes_tmp" <<'PY'
import re
import sys
from pathlib import Path

(
    tag,
    repo,
    companion_label,
    companion_repo,
    companion_trailer,
    previous_tag,
    tag_file,
    generated_file,
    notes_tmp,
) = sys.argv[1:]

KNOWN_SECTION_LABELS = {
    "升级须知": "升级须知",
    "升级注意": "升级须知",
    "破坏性变更": "破坏性变更",
    "本版变化": "本版变化",
    "本版说明": "本版说明",
    "使用提示": "使用提示",
    "upgrade notes": "Upgrade Notes",
    "breaking changes": "Breaking Changes",
    "highlights": "Highlights",
    "changes": "Changes",
}


def strip_signature(text: str) -> str:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out = []
    for line in lines:
        if re.match(r"^-----BEGIN (PGP|SSH) SIGNATURE-----$", line.strip()):
            break
        out.append(line)
    return "\n".join(out)


def is_placeholder_summary(candidate: str, current_tag: str) -> bool:
    compact = re.sub(r"[\s\W_]+", "", candidate.lower(), flags=re.UNICODE)
    tag_compact = re.sub(r"[\s\W_]+", "", current_tag.lower(), flags=re.UNICODE)
    return (
        not compact
        or compact == tag_compact
        or (len(candidate) <= 48 and tag_compact in compact)
    )


def format_tag_body(lines: list[str]) -> str:
    converted = []
    for line in lines:
        stripped = line.strip()
        m_label = re.fullmatch(r"([^#:\uff1a]+?)[：:]", stripped)
        if m_label:
            key = m_label.group(1).strip().lower()
            if key in KNOWN_SECTION_LABELS:
                if converted and converted[-1] != "":
                    converted.append("")
                converted.append(f"## {KNOWN_SECTION_LABELS[key]}")
                converted.append("")
                continue
        converted.append(line.rstrip())

    while converted and not converted[0].strip():
        converted.pop(0)
    while converted and not converted[-1].strip():
        converted.pop()

    collapsed = []
    blank_run = 0
    for line in converted:
        if not line.strip():
            blank_run += 1
            if blank_run <= 1:
                collapsed.append("")
        else:
            blank_run = 0
            collapsed.append(line)
    return "\n".join(collapsed).strip()


def normalize_generated_notes(raw: str, repo_name: str, prev: str, current_tag: str) -> str:
    text = raw.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        if prev:
            return f"## 变更明细\n\n**完整变更**: https://github.com/{repo_name}/compare/{prev}...{current_tag}"
        return f"## 变更明细\n\n**完整变更**: https://github.com/{repo_name}/commits/{current_tag}"

    lines = text.split("\n")
    normalized = []
    for line in lines:
        stripped = line.strip()
        if stripped == "## What's Changed":
            normalized.append("## 变更明细")
        elif stripped == "## New Contributors":
            normalized.append("## 新贡献者")
        elif stripped.startswith("**Full Changelog**:"):
            normalized.append(line.replace("**Full Changelog**:", "**完整变更**:", 1))
        else:
            normalized.append(line)

    sec_start = None
    for idx, line in enumerate(normalized):
        if line.strip() == "## 变更明细":
            sec_start = idx
            break
    if sec_start is not None:
        sec_end = len(normalized)
        for idx in range(sec_start + 1, len(normalized)):
            s = normalized[idx].strip()
            if s.startswith("## ") or s.startswith("**完整变更**:"):
                sec_end = idx
                break
        subheadings = [
            (idx, normalized[idx].strip())
            for idx in range(sec_start + 1, sec_end)
            if normalized[idx].strip().startswith("### ")
        ]
        if len(subheadings) == 1 and subheadings[0][1] in ("### 变更记录", "### Other Changes"):
            del normalized[subheadings[0][0]]

    spaced = []
    for idx, line in enumerate(normalized):
        spaced.append(line)
        if re.match(r"^#{2,3}\s+\S", line.strip()):
            next_line = normalized[idx + 1] if idx + 1 < len(normalized) else ""
            if next_line.strip():
                spaced.append("")

    cleaned = []
    blank_run = 0
    for line in spaced:
        if line.strip() == "":
            blank_run += 1
            if blank_run <= 1:
                cleaned.append("")
        else:
            blank_run = 0
            cleaned.append(line)
    return "\n".join(cleaned).strip()


raw_tag = strip_signature(Path(tag_file).read_text(encoding="utf-8"))
all_lines = raw_tag.split("\n")

companion_re = re.compile(rf"^{re.escape(companion_trailer)}:\s*(.*?)\s*$")
companion_values = []
content_lines = []
for line in all_lines:
    m_comp = companion_re.match(line)
    if m_comp:
        companion_values.append(m_comp.group(1))
        continue
    content_lines.append(line)

subject_idx = next((i for i, line in enumerate(content_lines) if line.strip()), None)
summary = content_lines[subject_idx].strip() if subject_idx is not None else ""
body_lines = content_lines[subject_idx + 1 :] if subject_idx is not None else []

if is_placeholder_summary(summary, tag):
    sys.stderr.write(f"Release tag {tag} must contain a meaningful user-facing summary.\n")
    raise SystemExit(1)

if len(companion_values) != 1:
    sys.stderr.write(
        f"Release tag {tag} must contain exactly one {companion_trailer}: v*-lts-* trailer.\n"
    )
    raise SystemExit(1)

companion_tag = companion_values[0]
if not re.fullmatch(r"v[^/\s]+-lts-[^/\s]+", companion_tag):
    sys.stderr.write(f"{companion_trailer} value must match v*-lts-*: {companion_tag}\n")
    raise SystemExit(1)

body_text = format_tag_body(body_lines)

sections = [f"> {summary}"]

if body_text:
    first_body_line = body_text.split("\n", 1)[0].lstrip()
    if re.match(r"^#{2,3}\s+\S", first_body_line):
        sections.append(body_text)
    else:
        sections.append(f"## 本版说明\n\n{body_text}")

compat_block = (
    "## 配套版本与资产\n\n"
    "| 项目 | 版本 / 说明 |\n"
    "| --- | --- |\n"
    f"| 配套 {companion_label} | [`{companion_tag}`](https://github.com/{companion_repo}/releases/tag/{companion_tag}) |\n"
    "| 发布资产 | `management.html`（单文件管理面板，供 `CPA-Core-LTS` 按资产名自动下载） |"
)
sections.append(compat_block)

raw_generated = Path(generated_file).read_text(encoding="utf-8") if Path(generated_file).is_file() else ""
sections.append(normalize_generated_notes(raw_generated, repo, previous_tag, tag))

Path(notes_tmp).write_text("\n\n".join(sections) + "\n", encoding="utf-8")
PY

title="${tag}"

if [[ -n "$title_file" ]]; then
  printf '%s\n' "$title" >"$title_file"
fi
if [[ -n "$notes_file" ]]; then
  cat "$notes_tmp" >"$notes_file"
else
  cat "$notes_tmp"
fi
