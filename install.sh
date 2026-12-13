#!/bin/sh
# Install the release for this machine. All writes until activation stay in a private generation directory.
#
#   curl -fsSL https://raw.githubusercontent.com/alizdavoodi/pstack-hc/main/install.sh | sh
#
# Optional environment variables:
#   PSTACK_HC_PREFIX   absolute install prefix (default ~/.local)
#   PSTACK_HC_VERSION  v-prefixed release tag or latest (default latest)
#   PSTACK_HC_NO_LINK  1 skips running `pstack-hc link` after activation
set -eu

SENTINEL=/__PSTACK_HC_TREE__/pstack

die() { printf 'pstack-hc: %s\n' "$*" >&2; exit 1; }

install_release() {
  case $(uname -s) in Darwin) os=darwin;; Linux) os=linux;; *) die 'requires macOS or Linux';; esac
  case $(uname -m) in arm64|aarch64) arch=arm64;; x86_64|amd64) arch=x64;; *) die 'requires arm64 or x64';; esac
  # A shell under Rosetta reports x86_64 on Apple silicon; pick the native arm64 build.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    arch=arm64
  fi
  # Linux release binaries link glibc, which musl systems such as Alpine lack.
  if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
    die 'no release for musl Linux; use the Nix install'
  fi

  version=${PSTACK_HC_VERSION:-latest}
  base=https://github.com/alizdavoodi/pstack-hc/releases
  case $version in
    latest) url=$base/latest/download;;
    *[!A-Za-z0-9._+-]*|'') die 'invalid release tag';;
    v*) url=$base/download/$version;;
    *) die 'use a v-prefixed release tag or latest';;
  esac

  prefix=${PSTACK_HC_PREFIX:-${HOME:?HOME is unset}/.local}
  case $prefix in /*) ;; *) die 'PSTACK_HC_PREFIX must be an absolute path';; esac
  case $prefix in *"
"*) die 'PSTACK_HC_PREFIX must not contain a newline';; esac
  mkdir -p "$prefix"
  prefix=$(CDPATH= cd -P "$prefix" && pwd)
  for tool in curl tar awk sed grep; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool is required"
  done

  store=$prefix/lib/pstack-hc
  mkdir -p "$store" "$prefix/bin" "$prefix/share"
  # The public links never change. Do not take over a source install, Nix profile, or unrelated file.
  for entry in bin/pstack-hc share/pstack-hc; do
    path=$prefix/$entry
    if [ -e "$path" ] || [ -L "$path" ]; then
      [ "$(readlink "$path" || :)" = "../lib/pstack-hc/current/$entry" ] || die "move the existing $path aside first"
    fi
  done
  [ ! -e "$store/current" ] || [ -L "$store/current" ] || die "not an installer symlink: $store/current"

  tmp=$(mktemp -d "$store/.install.XXXXXXXX")
  trap 'rm -rf "$tmp"' 0
  trap 'exit 1' HUP INT TERM

  curl -fsSL --retry 3 "$url/SHA256SUMS" -o "$tmp/sums" || die "download failed: $url/SHA256SUMS"
  # The manifest gives both the latest tag and digest without a GitHub API request.
  row=$(awk -v v="$version" -v suffix="-$os-$arch.tar.gz" '
    NF == 2 && length($1) == 64 && $1 ~ /^[a-fA-F0-9]+$/ && $2 ~ /^pstack-hc-v[A-Za-z0-9._+-]+$/ &&
      substr($2,length($2)-length(suffix)+1) == suffix && (v == "latest" || $2 == "pstack-hc-" v suffix) {print $1, $2; n++}
    END {if (n != 1) exit 1}' "$tmp/sums") || die "no unique $os-$arch checksum for $version"
  digest=${row%% *}; archive=${row#* }

  curl -fsSL --retry 3 "$url/$archive" -o "$tmp/archive" || die "download failed: $url/$archive"
  if command -v sha256sum >/dev/null 2>&1; then
    hash=$(sha256sum < "$tmp/archive")
  elif command -v shasum >/dev/null 2>&1; then
    hash=$(shasum -a 256 < "$tmp/archive")
  else
    die 'need sha256sum or shasum to verify the download'
  fi
  [ "${hash%% *}" = "$digest" ] || die "SHA-256 mismatch for $archive; nothing activated"

  generation=$store/$digest
  if [ ! -d "$generation" ]; then
    mkdir "$tmp/tree"
    tar -xzf "$tmp/archive" -C "$tmp/tree"
    tree=$tmp/tree/share/pstack-hc/pstack
    [ -x "$tmp/tree/bin/pstack-hc" ] && [ -f "$tree/roles.json" ] && [ -f "$tmp/tree/share/pstack-hc/port/manual.mjs" ] || die 'incomplete release'
    grep -rqF "$SENTINEL" "$tree" || die "release tree holds no $SENTINEL; not a relocatable build"
    # Stamp the immutable generation path so in-flight children keep resolving links within their own generation after upgrades.
    # Angle-delimit Markdown link destinations so a prefix containing spaces remains a valid Markdown link.
    replacement=$(printf '%s\n' "$generation/share/pstack-hc/pstack" | sed 's/[\\&|]/\\&/g')
    grep -rlF "$SENTINEL" "$tree" | while IFS= read -r f; do
      case $f in
        *.md)
          sed -e "s|]($SENTINEL\\([^)]*\\))|](<$SENTINEL\\1>)|g" \
              -e "s|$SENTINEL|$replacement|g" "$f" > "$f.new"
          ;;
        *)
          sed -e "s|$SENTINEL|$replacement|g" "$f" > "$f.new"
          ;;
      esac
      cat "$f.new" > "$f"
      rm -f "$f.new"
    done
    ! grep -rqF "$SENTINEL" "$tree" || die "unexpanded $SENTINEL remained in $tree"
    # Verify the staged binary runs on this machine before activating it.
    (unset PSTACK_HC_TREE PSTACK_HC_BIN && "$tmp/tree/bin/pstack-hc" --skill >/dev/null) \
      || die "staged binary failed preflight on $os-$arch; nothing activated"
    mv "$tmp/tree" "$generation"
  else
    (unset PSTACK_HC_TREE PSTACK_HC_BIN && "$generation/bin/pstack-hc" --skill >/dev/null) \
      || die "cached generation failed preflight on $os-$arch; nothing activated"
  fi

  for entry in bin/pstack-hc share/pstack-hc; do
    [ -L "$prefix/$entry" ] || ln -s "../lib/pstack-hc/current/$entry" "$prefix/$entry"
  done
  # Atomically switch the executable and data together. Older generations stay usable by in-flight children.
  ln -s "$digest" "$tmp/current"
  case $os in darwin) mv -fh "$tmp/current" "$store/current";; linux) mv -Tf "$tmp/current" "$store/current";; esac
  printf 'Installed %s in %s\n' "$archive" "$prefix"

  if [ "${PSTACK_HC_NO_LINK:-}" = 1 ]; then
    printf 'Skipped skill linking (PSTACK_HC_NO_LINK=1). Run %s link when ready.\n' "$prefix/bin/pstack-hc"
  else
    if ! (unset PSTACK_HC_TREE PSTACK_HC_BIN && "$prefix/bin/pstack-hc" link "$@"); then
      die "binary activated at $prefix/bin/pstack-hc, but skill linking failed; rerun pstack-hc link"
    fi
  fi

  case ":${PATH:-}:" in
    *":$prefix/bin:"*)
      found=$(command -v pstack-hc 2>/dev/null || true)
      [ "$found" = "$prefix/bin/pstack-hc" ] || printf 'Note: %s comes first on PATH and shadows %s.\n' "$found" "$prefix/bin/pstack-hc"
      ;;
    *) printf 'Add %s to PATH: export PATH="%s:$PATH"\n' "$prefix/bin" "$prefix/bin";;
  esac
}

# Keep the call last: a truncated curl | sh cannot run a partial script.
install_release "$@"
