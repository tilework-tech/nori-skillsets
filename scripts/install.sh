#!/bin/sh
# Installs the nori-skillsets CLI without npm:
#
#   curl -fsSL https://dev.v2.noriskillsets.dev/cli/install.sh | sh
#
# Needs curl, tar and Node.js 20.10 or newer. Environment overrides:
#   NORI_SKILLSETS_BASE_URL     where releases are published (default: DEFAULT_BASE_URL below)
#   NORI_SKILLSETS_VERSION      version to install (default: the published `latest`)
#   NORI_SKILLSETS_INSTALL_DIR  where versions are unpacked (default: ~/.nori-skillsets)
#   NORI_SKILLSETS_BIN_DIR      where the commands are linked (default: $XDG_BIN_HOME or ~/.local/bin)
#
# Each version is unpacked into its own directory and never removed: `sks clone --registrar`
# records the Git credential helper of the version that made the clone in the clone's config.
#
# Everything runs from `main`, called on the last line, so a truncated download runs nothing.

set -eu
unset CDPATH

DEFAULT_BASE_URL="https://dev.v2.noriskillsets.dev/cli"
COMMANDS="nori-skillsets nori-skillset sks"

say() {
  printf '%s\n' "$*"
}

die() {
  printf 'nori-skillsets install: %s\n' "$*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is required but was not found on PATH."
}

check_node() {
  command -v node >/dev/null 2>&1 ||
    die "Node.js 20.10 or newer is required (https://nodejs.org), but node was not found on PATH."
  node_version=$(node --version </dev/null 2>/dev/null) || node_version=""
  node_version=${node_version#v}
  major=${node_version%%.*}
  rest=${node_version#*.}
  minor=${rest%%.*}
  case "$major:$minor" in
    :* | *: | *[!0-9:]*) die "Node.js 20.10 or newer is required; could not read the version of node ('$node_version')." ;;
  esac
  if [ "$major" -lt 20 ] || { [ "$major" -eq 20 ] && [ "$minor" -lt 10 ]; }; then
    die "Node.js 20.10 or newer is required; found $node_version."
  fi
}

check_sha256() {
  command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 ||
    die "sha256sum or shasum is required to verify the download."
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

fetch() {
  curl -fsSL --proto '=https,file' "$1" -o "$2" </dev/null
}

cleanup() {
  rm -rf "$tmp"
  if [ -n "${stage:-}" ]; then
    rm -rf "$stage"
  fi
}

main() {
  base=${NORI_SKILLSETS_BASE_URL:-$DEFAULT_BASE_URL}
  base=${base%/}
  install_dir=${NORI_SKILLSETS_INSTALL_DIR:-$HOME/.nori-skillsets}
  bin_dir=${NORI_SKILLSETS_BIN_DIR:-${XDG_BIN_HOME:-$HOME/.local/bin}}

  need curl
  need tar
  need mktemp
  need cut
  check_sha256
  check_node

  tmp=$(mktemp -d)
  stage=""
  trap cleanup EXIT
  trap 'exit 1' INT TERM

  version=${NORI_SKILLSETS_VERSION:-}
  if [ -z "$version" ]; then
    fetch "$base/latest" "$tmp/latest" || die "could not read the latest version from $base/latest."
    version=$(tr -d ' \t\r\n' <"$tmp/latest")
  fi
  case "$version" in
    [!0-9]* | "" | *[!0-9A-Za-z.+-]* | *..*) die "'$version' is not a nori-skillsets version." ;;
  esac

  name="nori-skillsets-$version"
  fetch "$base/$name.tgz" "$tmp/$name.tgz" ||
    die "nori-skillsets $version is not published at $base."
  fetch "$base/$name.tgz.sha256" "$tmp/$name.tgz.sha256" ||
    die "the checksum for nori-skillsets $version is not published at $base."
  expected=$(cut -d' ' -f1 <"$tmp/$name.tgz.sha256")
  actual=$(sha256_of "$tmp/$name.tgz")
  case "$expected" in
    *[!0-9a-f]* | "") die "the published checksum for $name.tgz is not a sha256; nothing was installed." ;;
  esac
  [ "${#expected}" -eq 64 ] && [ "$expected" = "$actual" ] ||
    die "checksum mismatch for $name.tgz (expected $expected, got $actual); nothing was installed."

  mkdir -p "$install_dir/versions"
  install_dir=$(cd "$install_dir" && pwd)
  target="$install_dir/versions/$version"
  if [ ! -d "$target" ]; then
    stage=$(mktemp -d "$install_dir/versions/.tmp.XXXXXX")
    tar -xzf "$tmp/$name.tgz" -C "$stage" --no-same-owner
    [ -f "$stage/$name/dist/cli/bin.js" ] || die "$name.tgz does not contain a nori-skillsets build."
    mv "$stage/$name" "$target"
  fi
  [ -f "$target/dist/cli/bin.js" ] || die "$target does not contain a nori-skillsets build."

  ln -sfn "versions/$version" "$install_dir/current"
  mkdir -p "$bin_dir"
  for command in $COMMANDS; do
    ln -sfn "$install_dir/current/dist/cli/bin.js" "$bin_dir/$command"
  done

  say "Installed nori-skillsets $version into $target."
  say "Commands: $COMMANDS (in $bin_dir)."
  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *)
      say ""
      say "$bin_dir is not on your PATH. Add it for this shell and to your shell profile:"
      say ""
      say "  export PATH=\"$bin_dir:\$PATH\""
      ;;
  esac
  for command in $COMMANDS; do
    found=$(command -v "$command" 2>/dev/null || true)
    if [ -n "$found" ] && [ "$found" != "$bin_dir/$command" ]; then
      say ""
      say "Warning: $found comes earlier on PATH and runs instead of $bin_dir/$command."
      say "Remove it (an npm install: npm uninstall -g nori-skillsets) or put $bin_dir first."
    fi
  done
}

main "$@"
