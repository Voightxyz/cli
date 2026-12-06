#!/bin/sh
# Installs the voight launcher:
#
#   curl -fsSL https://voight.xyz/install | sh
#
# Downloads the voight binary for this machine from the GitHub releases of
# github.com/Voightxyz/cli, checks its SHA-256 against the release's
# SHA256SUMS, and puts it in ~/.local/bin. No sudo, and no file of yours is
# edited: if that folder is not on your PATH, the line to add is printed.
#
# Options (environment variables):
#   VOIGHT_VERSION       a specific version, e.g. 0.1.0 (default: the latest)
#   VOIGHT_INSTALL_DIR   where to put the binary (default: ~/.local/bin)

set -eu

REPO="Voightxyz/cli"
INSTALL_DIR="${VOIGHT_INSTALL_DIR:-$HOME/.local/bin}"
DOWNLOAD_URL="${VOIGHT_DOWNLOAD_URL:-https://github.com/$REPO/releases/download}"
RELEASES_API="${VOIGHT_RELEASES_API:-https://api.github.com/repos/$REPO/releases?per_page=30}"

say() { printf '%s\n' "$*"; }
fail() {
  printf 'voight install: %s\n' "$*" >&2
  exit 1
}

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$1" -o "$2"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    fail "curl or wget is needed"
  fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    fail "sha256sum or shasum is needed to check the download"
  fi
}

os=$(uname -s)
arch=$(uname -m)
case "$os" in
  Darwin) os=macos ;;
  Linux) os=linux ;;
  MINGW* | MSYS* | CYGWIN*) fail "on Windows, run this in PowerShell instead: irm https://voight.xyz/install.ps1 | iex" ;;
  *) fail "this installer supports macOS and Linux (found $os)" ;;
esac
case "$arch" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "unsupported processor: $arch" ;;
esac
# An Intel shell on Apple Silicon (Rosetta) still gets the native binary.
if [ "$os" = macos ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi
if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
  fail "musl-based Linux (Alpine) is not supported yet"
fi

tmp=$(mktemp -d 2>/dev/null || mktemp -d -t voight)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

version="${VOIGHT_VERSION:-}"
if [ -z "$version" ]; then
  fetch "$RELEASES_API" "$tmp/releases.json" || fail "could not reach GitHub to find the latest version (set VOIGHT_VERSION to choose one)"
  # Newest first. Pre-releases (v0.2.0-rc.1) do not match the pattern.
  version=$(grep -o '"tag_name": *"v[0-9][0-9.]*"' "$tmp/releases.json" | head -n 1 | sed 's/.*"v//; s/"$//')
  [ -n "$version" ] || fail "no voight release found"
fi
version=${version#v}

asset="voight-$os-$arch.tar.gz"
base="$DOWNLOAD_URL/v$version"

say "Installing voight $version for $os-$arch"
fetch "$base/$asset" "$tmp/$asset" || fail "download failed: $base/$asset"
fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "download failed: $base/SHA256SUMS"

expected=$(awk -v f="$asset" '$2 == f || $2 == "*" f {print $1}' "$tmp/SHA256SUMS")
[ -n "$expected" ] || fail "no checksum published for $asset"
actual=$(sha256 "$tmp/$asset")
[ "$actual" = "$expected" ] || fail "checksum mismatch: the download is not the published file"

tar -xzf "$tmp/$asset" -C "$tmp"
[ -f "$tmp/voight" ] || fail "the archive does not hold the voight binary"
chmod 755 "$tmp/voight"
mkdir -p "$INSTALL_DIR"
mv -f "$tmp/voight" "$INSTALL_DIR/voight"

say "Installed $INSTALL_DIR/voight"
say ""
case ":$PATH:" in
  *":$INSTALL_DIR:"*)
    say "Run: voight run"
    ;;
  *)
    say "$INSTALL_DIR is not on your PATH. To add it:"
    case "${SHELL:-}" in
      */fish) say "  fish_add_path $INSTALL_DIR" ;;
      */zsh) say "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.zshrc" ;;
      */bash) say "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.bashrc" ;;
      *) say "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.profile" ;;
    esac
    say "Then open a new terminal and run: voight run"
    say "Or run it now: $INSTALL_DIR/voight run"
    ;;
esac
