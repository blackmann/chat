#!/bin/sh
# Builds build/Chat.app with Tauri: the interface (pnpm build, run by Tauri)
# and the Rust side, bundled as an app and signed below.
#   CHAT_BUILD_MODE=release (default) | fast | debug
# `fast` is the root Cargo.toml's profile for quick local installs: release
# optimisations without LTO, built incrementally; the in-app update builds it.
set -eu
cd "$(dirname "$0")/.."

# The in-app update shows the end of this script's output, so what's missing is
# said in a line or two. An app's PATH can lack where these are usually put.
PATH="$PATH:$HOME/Library/pnpm:$HOME/.volta/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin"
export PATH
if ! command -v node >/dev/null 2>&1; then
  printf 'Building Chat needs Node.js. Install it from https://nodejs.org, then try again.\n' >&2
  exit 1
fi
if ! command -v cargo >/dev/null 2>&1; then
  printf 'Building Chat needs Rust. Install it from https://rustup.rs, then try again.\n' >&2
  exit 1
fi
if ! command -v pnpm >/dev/null 2>&1; then
  if ! command -v npx >/dev/null 2>&1; then
    printf 'Building Chat needs pnpm. Install it from https://pnpm.io/installation, then try again.\n' >&2
    exit 1
  fi
  # Node.js comes with npx, which fetches pnpm for this build alone and puts it
  # on the PATH of what it runs, so Tauri's own `pnpm build` finds it too.
  pnpm() { npx --yes pnpm@10 "$@"; }
fi

pnpm install --frozen-lockfile
mode="${CHAT_BUILD_MODE:-release}"
# Tauri's own signing is off; the app is signed below. Cargo's arguments come after `--`.
case "$mode" in
  debug) pnpm tauri build --debug --bundles app --no-sign -- --locked ;;
  release) pnpm tauri build --bundles app --no-sign -- --locked ;;
  fast) pnpm tauri build --bundles app --no-sign -- --locked --profile fast ;;
  *) printf "Unknown build mode: %s\n" "$mode" >&2; exit 1 ;;
esac
app="build/Chat.app"
rm -rf "$app"
mkdir -p build
# The workspace's target folder is at the root, beside src-tauri.
ditto "${CARGO_TARGET_DIR:-target}/$mode/bundle/macos/Chat.app" "$app"
# macOS remembers privacy grants (Documents, Screen Recording, ...) by the
# app's signature. An ad-hoc signature is just a hash of this build, so every
# update would look like a new app and ask again. A real identity keeps the
# grants across builds. In order: CHAT_SIGN_IDENTITY if set, else the identity
# saved by `install-app.sh --choose-identity` (if still in the keychain), else
# the first Developer ID or Apple Development certificate.
saved_identity_file=".signing-identity"
identity="${CHAT_SIGN_IDENTITY:-}"
identities=$(security find-identity -v -p codesigning 2>/dev/null || true)
if [ -z "$identity" ] && [ -f "$saved_identity_file" ]; then
  saved=$(tr -d '[:space:]' < "$saved_identity_file")
  if [ -n "$saved" ] && printf '%s\n' "$identities" | grep -qF "$saved"; then
    identity="$saved"
  else
    printf 'Saved signing identity %s is no longer in the keychain; run install-app.sh --choose-identity to pick another.\n' "$saved" >&2
  fi
fi
if [ -z "$identity" ]; then
  for kind in "Developer ID Application" "Apple Development"; do
    identity=$(printf '%s\n' "$identities" | sed -n "s/.*\"\($kind: .*\)\"/\1/p" | head -n 1)
    [ -n "$identity" ] && break
  done
fi
if [ -z "$identity" ]; then
  identity="-"
  printf 'No signing identity found: signing ad hoc, so macOS will ask for permissions again after each update.\n' >&2
fi
codesign --force --deep --sign "$identity" "$app"
printf 'Built %s (signed by %s)\n' "$app" "$identity"
