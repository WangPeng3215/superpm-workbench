"""Verify a supplied local Skill manifest before using its search engine."""
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import sys


def preflight(local_root, manifest_path):
    root = Path(local_root).resolve(strict=True)
    manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
    files = manifest["files"]
    encoded = json.dumps(files, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    issues = []
    if files != sorted(files, key=lambda item: item["path"]):
        issues.append("manifest paths are not in ordinal order")
    if hashlib.sha256(encoded).hexdigest() != manifest["packageDigest"]:
        issues.append("manifest package digest mismatch")
    if len({item["path"] for item in files}) != len(files):
        issues.append("duplicate manifest paths")
    for entry in files:
        relative = PurePosixPath(entry["path"])
        if relative.is_absolute() or ".." in relative.parts or ":" in entry["path"] or "\\" in entry["path"]:
            issues.append("unsafe resource path: " + entry["path"])
            continue
        target = root.joinpath(*relative.parts).resolve()
        if not target.is_relative_to(root):
            issues.append("resource resolves outside root: " + entry["path"])
            continue
        if not target.is_file():
            issues.append("missing resource: " + entry["path"])
            continue
        body = target.read_bytes()
        if len(body) != entry["bytes"] or hashlib.sha256(body).hexdigest() != entry["sha256"]:
            issues.append("resource digest/size mismatch: " + entry["path"])
    if sys.version_info < (3, 10):
        issues.append("Python 3.10 or later required for this verified preflight")
    if not issues:
        smoke = subprocess.run(
            [sys.executable, "-B", str(root / "scripts" / "search.py"), "dashboard", "--domain", "ux", "-n", "1"],
            cwd=root, capture_output=True, text=True, encoding="utf-8",
            timeout=30, env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
        )
        if smoke.returncode != 0:
            issues.append("search smoke command failed with exit " + str(smoke.returncode))
        elif "Found:" not in smoke.stdout or "Error:" in smoke.stdout:
            issues.append("search smoke command did not return a usable dataset result")
    return {"available": not issues, "root": str(root), "verifiedFiles": len(files), "packageDigest": manifest["packageDigest"], "issues": issues}


if __name__ == "__main__":
    try:
        if len(sys.argv) != 3:
            raise ValueError("usage: python local-preflight.py <local-skill-root> <local-manifest.json>")
        result = preflight(sys.argv[1], sys.argv[2])
    except Exception as error:
        result = {"available": False, "issues": [str(error)]}
    print(json.dumps(result, ensure_ascii=False))
    raise SystemExit(0 if result["available"] else 1)
