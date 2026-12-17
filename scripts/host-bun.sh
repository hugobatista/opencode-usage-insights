#!/usr/bin/env bash
set -euo pipefail

repo="${OPENCODE_REPO:-sst/opencode}"

# The repo also publishes companion packages (`process-daemon-v…`,
# `cli-rs-v…`), which can become the newest release: pick the newest stable
# OpenCode version tag instead of whatever `releases/latest` points at.
tag=$(gh api "repos/$repo/releases?per_page=100" --jq '
  [.[] | select((.draft | not) and (.prerelease | not)) | .tag_name
      | select(test("^v?[0-9]+\\.[0-9]+\\.[0-9]+$"))][0] // empty
')
[[ "$tag" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "invalid tag: $tag" >&2; exit 1; }

pkg=$(curl -fsSL --retry 3 "https://raw.githubusercontent.com/$repo/$tag/package.json")
bun_version=$(printf '%s' "$pkg" | jq -r '.packageManager // empty' | sed -n 's/^bun@//p')

[[ "$bun_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "could not resolve Bun for $tag" >&2; exit 1; }

echo "OpenCode $tag -> Bun $bun_version" >&2

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'opencode=%s\nbun=%s\n' "$tag" "$bun_version" >> "$GITHUB_OUTPUT"
else
  printf 'opencode=%s\nbun=%s\n' "$tag" "$bun_version"
fi
