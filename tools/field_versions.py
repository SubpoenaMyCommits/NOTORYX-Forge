#!/usr/bin/env python3
"""Work out which Meshtastic firmware version first has each setting.

Reads the official protobuf files at every release tag from 2.5.0 up and writes
src/fieldSince.json: {"Message.Nested.field": "2.8.0", ...} for fields that
didn't exist at the oldest tag checked. The editor uses it to mark settings a
radio's firmware is too old to understand.

    python3 -I tools/field_versions.py

Uses only the Python standard library. Set GITHUB_TOKEN to avoid rate limits.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import urllib.request
from pathlib import Path

REPO = "https://github.com/meshtastic/protobufs"
RAW = "https://raw.githubusercontent.com/meshtastic/protobufs/{tag}/meshtastic/{file}"
FILES = ["config.proto", "module_config.proto", "mesh.proto", "channel.proto"]
OLDEST = (2, 5, 0)
OUT = Path(__file__).resolve().parent.parent / "src" / "fieldSince.json"

FIELD = re.compile(r"^\s*(?:repeated\s+|optional\s+)?[\w.]+\s+(\w+)\s*=\s*\d+")


def tags() -> list[tuple[tuple[int, ...], str]]:
    out = subprocess.run(["git", "ls-remote", "--tags", REPO], capture_output=True, text=True, check=True).stdout
    found = {}
    for line in out.splitlines():
        m = re.search(r"refs/tags/(v(\d+)\.(\d+)\.(\d+))$", line)
        if m:
            v = tuple(int(x) for x in m.groups()[1:])
            if v >= OLDEST:
                found[v] = m.group(1)
    return sorted(found.items())


def fetch(tag: str, file: str) -> str:
    req = urllib.request.Request(RAW.format(tag=tag, file=file), headers={"User-Agent": "notoryx-forge-tools"})
    tok = os.environ.get("GITHUB_TOKEN")
    if tok:
        req.add_header("Authorization", f"Bearer {tok}")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read().decode()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return ""
        raise


def fields(src: str) -> set[str]:
    """Every Message.Nested.field name in one .proto file."""
    src = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
    names: set[str] = set()
    stack: list[str | None] = []
    for raw in src.splitlines():
        line = raw.split("//", 1)[0]
        m = re.match(r"^\s*(message|enum|oneof)\s+(\w+)\s*\{", line)
        if m:
            stack.append(m.group(2) if m.group(1) == "message" else None if m.group(1) == "enum" else "")
        elif stack and stack[-1] is not None:
            f = FIELD.match(line)
            if f and not line.strip().startswith(("reserved", "option")):
                path = [s for s in stack if s]
                names.add(".".join(path + [f.group(1)]))
        depth_change = line.count("{") - line.count("}") - (1 if m else 0)
        for _ in range(-depth_change if depth_change < 0 else 0):
            if stack:
                stack.pop()
        for _ in range(depth_change if depth_change > 0 else 0):
            stack.append(None)  # a block that isn't a message, e.g. an option body
    return names


def main() -> None:
    since: dict[str, str] = {}
    first = True
    for v, tag in tags():
        now: set[str] = set()
        for f in FILES:
            now |= fields(fetch(tag, f))
        ver = ".".join(map(str, v))
        if first:
            seen = set(now)
            first = False
            print(f"{ver}: {len(now)} fields (baseline)")
            continue
        new = now - seen
        for n in sorted(new):
            since[n] = ver
        seen |= now
        if new:
            print(f"{ver}: {len(new)} new: {', '.join(sorted(new))}")
    OUT.write_text(json.dumps(dict(sorted(since.items())), indent=1) + "\n")
    print(f"Wrote {OUT} ({len(since)} fields)")


if __name__ == "__main__":
    main()
