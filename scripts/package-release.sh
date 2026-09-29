#!/bin/sh
# Builds the release that `scripts/install.sh` installs:
#
#   scripts/package-release.sh <outdir>
#
# <outdir> receives install.sh, latest, nori-skillsets-<version>.tgz and its .sha256; publish its
# contents at the installer's base URL. The tarball holds package.json, README.md, assets/, dist/
# and the production node_modules. Every dependency is plain JavaScript, so one tarball serves
# every platform. The working tree's own dist/ is left untouched.

set -eu
unset CDPATH

sha256_line() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  else
    shasum -a 256 "$1"
  fi
}

main() {
  if [ $# -ne 1 ]; then
    printf 'usage: %s <outdir>\n' "$0" >&2
    exit 2
  fi
  root=$(cd "$(dirname "$0")/.." && pwd)
  mkdir -p "$1"
  out=$(cd "$1" && pwd)
  version=$(node -p 'require(process.argv[1]).version' "$root/package.json")
  name="nori-skillsets-$version"

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  pkg="$tmp/$name"
  mkdir -p "$pkg"

  "$root/node_modules/.bin/tsc" --project "$root/tsconfig.build.json" --outDir "$pkg/dist"
  cp "$root/package.json" "$root/package-lock.json" "$root/README.md" "$pkg/"
  cp -R "$root/assets" "$pkg/assets"
  # Dependencies' install scripts only write optional Firebase defaults or print notices.
  (cd "$pkg" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund >&2)
  chmod +x "$pkg/dist/cli/bin.js"

  COPYFILE_DISABLE=1 tar -czf "$out/$name.tgz" -C "$tmp" "$name"
  (cd "$out" && sha256_line "$name.tgz") >"$out/$name.tgz.sha256"
  printf '%s\n' "$version" >"$out/latest"
  cp "$root/scripts/install.sh" "$out/install.sh"
  printf '%s\n' "$out"
}

main "$@"
