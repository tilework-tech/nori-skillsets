#!/bin/sh
# Fails unless <tag> is `v` followed by the version in package.json, so a
# release can only publish the version its tag names:
#
#   scripts/check-release-tag.sh v0.1.0

set -eu
unset CDPATH

if [ $# -ne 1 ]; then
  printf 'usage: %s <tag>\n' "$0" >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/.." && pwd)
version=$(node -p 'require(process.argv[1]).version' "$root/package.json")
if [ "$1" != "v$version" ]; then
  printf 'release tag %s does not match package.json version %s (expected v%s)\n' "$1" "$version" "$version" >&2
  exit 1
fi
