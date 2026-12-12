#!/usr/bin/env bash
set -euo pipefail

case "$(uname -m)" in
  arm64) target=aarch64-apple-darwin ;;
  x86_64) target=x86_64-apple-darwin ;;
  *)
    echo "Unsupported macOS architecture for ripgrep: $(uname -m)" >&2
    exit 1
    ;;
esac

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
release="$(
  cd "$script_dir"
  bun -e '
    const [target] = Bun.argv.slice(-1)
    const release = await Bun.file("ripgrep-release.json").json()
    const sha256 = release.sha256[target]
    if (!/^\d+\.\d+\.\d+$/.test(release.version) || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error(`Invalid ripgrep release metadata for ${target}`)
    }
    console.log([release.version, sha256].join(" "))
  ' -- "$target"
)"
read -r version expected_sha256 <<< "$release"

archive_base="ripgrep-$version-$target"
archive="$archive_base.tar.gz"
temp_dir="$(mktemp -d "${RUNNER_TEMP:?}/opencorvus-ripgrep.XXXXXX")"
runtime_tools="$RUNNER_TEMP/opencorvus-runtime-tools"
mkdir -p "$runtime_tools"

(
  cd "$temp_dir"
  curl --fail --location --retry 3 --connect-timeout 10 --max-time 90 \
    --output "$archive" "https://github.com/BurntSushi/ripgrep/releases/download/$version/$archive"
  echo "$expected_sha256  $archive" | shasum -a 256 --check
  tar -xzf "$archive" -C "$runtime_tools" --strip-components 1 "$archive_base/rg"
)

"$runtime_tools/rg" --version
printf '%s\n' "$runtime_tools" >> "${GITHUB_PATH:?}"
