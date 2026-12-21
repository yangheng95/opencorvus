"""Export only pre-fix work files to a trial. Keep Git objects and tests in the examiner."""
import argparse
import json
from pathlib import Path
import subprocess

SOURCE = "8304981f4cdeace4681413d739b1e86cd98a3bdc"
CASES = {
    "inline-base64": ("cf8dad679", "Allow callers to track positions through redactInlinePayloads. Add an optional onReplacement(start, end, replacement) observer for every replacement, using UTF-16 offsets in the current string just before each replacement, with end exclusive. Preserve the ordinary diagnostic output for all existing payload types."),
    "unicode-search": ("ebef8828e", "Fuzzy search needs case-insensitive Unicode keys without losing ASCII capitals used as word boundaries. Export unicodeFuzzySearchKey(text: string) using the shared simple case folding data, preserving ASCII and matching offsets. Keep literal search semantics intact."),
    "text-mime": ("5be9c735e", "Support JSON Lines and newline-delimited JSON as readable text attachments in isDecodableText, both by declared media type and by filename when only a generic binary media type is supplied. Retain the existing media-type and filename policies."),
    "text-decoding": ("ca46e06c6", "Consumers need to select the original text encoding before decoding. Export textEncoding(bytes: Uint8Array, mime?: string): string, preferring the byte order mark, then the declared MIME charset, then UTF-8. Use this selection in decodeText and preserve bounded decoding behavior."),
    "candlestick-series": ("60c6b9b0b", "Validate that each positive Unix timestamp in seconds is representable by a JavaScript Date. Export CANDLESTICK_MAX_TIME. Return {kind:'time-out-of-range', time, row, maxTime} on overflow with one-based source rows. Report the first source problem in input order including duplicates, and preserve source order in the input."),
    "error": ("fb109e7a2", "NamedError.isInstance should return a boolean on null, primitives, live and serialized errors. Constructing a named error must work for cyclic null-prototype payloads even if both JSON and string coercion fail. Use [Unserializable] as the payload text in that case and retain normal formatting."),
    "changelog": ("03bc8bae0", "Correct the CommonMark fence handling in changelog parsing and standalone heading projection. Inline triple-backtick spans should remain regular prose. A closing fence must use the opening marker, enough characters and only trailing whitespace. Preserve literal headings inside fenced blocks and localized release notes."),
    "node-runtime": ("71c0202f2", "isBunExecutable must correctly recognize Bun executable basenames in both Windows and POSIX paths, independently of the current host. Preserve the existing rules for extension, casing and other executables."),
}
DEPENDENCIES = {
    "unicode-search": ["packages/util/src/unicode-simple-case-fold.generated.ts"],
    "text-mime": ["packages/util/src/mime.ts"],
}
FOLDING = "specs/artifacts/2026-11-29-archive-recovery/CaseFolding-17.0.0.txt"


def git(*args):
    return subprocess.check_output(["git", *args])


def extract(directory, commit, path):
    dest = directory / path
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(git("show", commit + ":" + path))


def export(out):
    out.mkdir(parents=True, exist_ok=False)
    manifest = []
    for family, (short, task) in CASES.items():
        fix = git("rev-parse", short + "^{commit}").decode().strip()
        subprocess.run(["git", "merge-base", "--is-ancestor", fix, SOURCE], check=True)
        parent = git("rev-parse", fix + "^").decode().strip()
        src = ("packages/opencorvus/src/util/" if family == "inline-base64" else "packages/util/src/") + family + ".ts"
        test = src.replace("/src/", "/test/").replace(".ts", ".test.ts")
        base = out / family
        for path in [src, *DEPENDENCIES.get(family, [])]:
            extract(base / "initial", parent, path)
        extract(base / "answer", fix, src)
        extract(base / "judge", fix, test)
        if family == "unicode-search":
            extract(base / "judge", fix, FOLDING)
        manifest.append(dict(family=family, parent=parent, fix=fix, src=src, test=test, task=task,
                             date=git("show", "-s", "--format=%cs", fix).decode().strip()))
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("out", type=Path)
    export(parser.parse_args().out)
