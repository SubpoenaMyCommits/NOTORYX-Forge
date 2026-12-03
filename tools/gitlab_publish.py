#!/usr/bin/env python3
"""Put Forge downloads on GitLab (gitlab.com/notoryx1/notoryx-forge-releases).

The GitHub build mirror builds everything (GitLab's free plan has no Mac or
Windows runners and few CI minutes); this script copies the results to the
GitLab releases project, which is where people and the app download from.

    gitlab_publish.py release TAG DIR [NOTES.md]
        Uploads every file in DIR as the generic package notoryx-forge/TAG,
        creates the release TAG (or adds missing links), keeps the newest 2.
    gitlab_publish.py pack PACK_DIR ZIP
        Uploads a firmware pack as firmware-pack/<pack id>, updates
        firmware/latest/latest.json (what Forge reads), creates the
        "Firmware pack" release, keeps the newest 3 packs.

Needs GITLAB_TOKEN (a GitLab access token with the api scope). Standard library only.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

PROJECT = os.environ.get("GITLAB_PROJECT", "89744506")
API = f"https://gitlab.com/api/v4/projects/{PROJECT}"
PKG = f"{API}/packages/generic"


def call(method: str, url: str, data: bytes | None = None, ctype: str | None = None):
    req = urllib.request.Request(url, data=data, method=method, headers={"PRIVATE-TOKEN": os.environ["GITLAB_TOKEN"]})
    if ctype:
        req.add_header("Content-Type", ctype)
    with urllib.request.urlopen(req, timeout=600) as r:
        body = r.read()
        return json.loads(body) if body[:1] in (b"{", b"[") else body


def upload(path: Path, url: str) -> None:
    # curl streams big files; urllib would read them into memory.
    subprocess.run(["curl", "--fail", "-sS", "--header", f"PRIVATE-TOKEN: {os.environ['GITLAB_TOKEN']}",
                    "--upload-file", str(path), url, "-o", "/dev/null"], check=True)
    print(f"  uploaded {path.name} ({path.stat().st_size} bytes)", flush=True)


def make_release(tag: str, name: str, notes: str, links: list[dict]) -> None:
    body = json.dumps({"tag_name": tag, "ref": "main", "name": name, "description": notes, "assets": {"links": links}}).encode()
    try:
        call("POST", f"{API}/releases", body, "application/json")
        print(f"release {tag} created")
    except urllib.error.HTTPError as e:
        if e.code != 409:
            raise
        have = {l["name"] for l in call("GET", f"{API}/releases/{urllib.parse.quote(tag, safe='')}/assets/links")}
        for l in links:
            if l["name"] not in have:
                call("POST", f"{API}/releases/{urllib.parse.quote(tag, safe='')}/assets/links", json.dumps(l).encode(), "application/json")
        print(f"release {tag} already existed; links checked")


def keep_newest(package: str, n: int) -> None:
    pkgs = call("GET", f"{API}/packages?package_name={package}&package_type=generic&order_by=created_at&sort=desc&per_page=100")
    for p in [p for p in pkgs if p["name"] == package][n:]:
        call("DELETE", f"{API}/packages/{p['id']}")
        print(f"removed old {package} {p['version']}")


def release(tag: str, folder: Path, notes_file: str | None) -> None:
    links = []
    for f in sorted(folder.iterdir()):
        if f.is_file():
            url = f"{PKG}/notoryx-forge/{tag}/{f.name}"
            upload(f, url)
            links.append({"name": f.name, "url": url, "link_type": "other" if f.name == "SHA256SUMS" else "package"})
    notes = Path(notes_file).read_text() if notes_file and Path(notes_file).exists() else f"NOTORYX Forge {tag}"
    make_release(tag, f"NOTORYX Forge {tag.lstrip('v')}", notes, links)
    keep_newest("notoryx-forge", 2)


def pack(pack_dir: Path, zip_path: Path) -> None:
    m = json.loads((pack_dir / "manifest.json").read_text())
    pid = m["id"]
    ver = {s["system"]: s["version"] for s in m["systems"]}
    url = f"{PKG}/firmware-pack/{pid}/{zip_path.name}"
    upload(zip_path, url)
    latest = subprocess.run([sys.executable, "-I", str(Path(__file__).with_name("firmware_watch.py")), "latest", str(pack_dir), str(zip_path), url],
                            check=True, capture_output=True, text=True).stdout
    lj = zip_path.with_name("latest.json")
    lj.write_text(latest)
    upload(lj, f"{PKG}/firmware/latest/latest.json")
    notes = (f"Firmware pack for NOTORYX Forge: Meshtastic {ver.get('meshtastic')} (Beta) and MeshCore {ver.get('meshcore')}, "
             "unchanged copies of the official releases with a checksum for every file. Forge offers this pack by itself when "
             "it's online; to use it offline, download the zip and choose Firmware > Import pack. The pack's LICENSES/SOURCE.md "
             "links the exact firmware source. NOTORYX Forge isn't made by or affiliated with Meshtastic or MeshCore. "
             "Meshtastic® is a registered trademark of Meshtastic LLC.")
    make_release(f"firmware-{pid}", f"Firmware pack: Meshtastic {ver.get('meshtastic')}, MeshCore {ver.get('meshcore')}",
                 notes, [{"name": zip_path.name, "url": url, "link_type": "package"}])
    keep_newest("firmware-pack", 3)


if __name__ == "__main__":
    a = sys.argv[1:]
    if not os.environ.get("GITLAB_TOKEN"):
        sys.exit("GITLAB_TOKEN isn't set: add it as a repository secret on the build mirror.")
    if a[:1] == ["release"] and len(a) in (3, 4):
        release(a[1], Path(a[2]), a[3] if len(a) == 4 else None)
    elif a[:1] == ["pack"] and len(a) == 3:
        pack(Path(a[1]), Path(a[2]))
    else:
        sys.exit(__doc__)
