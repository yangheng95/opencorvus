import json
from pathlib import Path


def project_rpm_version(version):
    upstream, _, _ = version.partition("+")
    core, separator, prerelease = upstream.partition("-")
    return f"{core}~{prerelease.replace('-', '_')}" if separator else core


def current_rpm_version():
    manifest = Path(__file__).resolve().parent.parent / "packages/opencorvus/package.json"
    release_version = json.loads(manifest.read_text(encoding="utf-8"))["version"]
    return project_rpm_version(release_version)
