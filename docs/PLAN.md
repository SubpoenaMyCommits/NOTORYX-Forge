# NOTORYX Forge: build plan (draft, 2026-11-20)

Name: **NOTORYX Forge** (repos TheLogsAreScreaming/NOTORYX-Forge + NOTORYX-Forge-Releases).
Decisions so far: standalone app; Mac + Windows + Linux + Raspberry Pi; Meshtastic + MeshCore in v1.

## What it is
A desktop app you plug a radio into (USB, or point at its IP) to read, edit and write
all of its settings with no internet, no account and no cloud. Every change is
reviewed before it is written and read back afterwards to prove it stuck.

Ideas only from the app in the Facebook post; all code is our own and that app is
never named in the repo, docs, PRs or commits.

## Stack
- **Tauri 2** desktop shell: Rust backend + React/TypeScript/Vite front end.
  Small installers, no Python or Node needed on the user's machine.
- Rust crates: `serialport` + `tokio` (USB serial), `tokio` TCP, `btleplug` (BLE, later),
  `prost` (Meshtastic protobufs, vendored at a pinned tag), `rusqlite` (snapshots),
  `espflash` (ESP32 flashing, later).
- **License: GPL-3.0.** The Meshtastic protobufs are GPL, so the whole app is GPL.
  (Ops kept MIT by splitting Meshtastic into an add-on; a single app can't do that cleanly.)

## The core loop (same for both radio systems)
1. **Connect**: pick a port (auto-detected, with board name) or enter an IP.
2. **Read**: pull everything (device, LoRa, position, power, network, display, Bluetooth,
   security, all module configs, owner, all 8 channels). Saved as a snapshot right away.
3. **Edit**: settings grouped like the radio's own menus, a search box over every field,
   checks on each field (ranges, byte limits on names, region/frequency rules).
4. **Review**: a diff of exactly what will change; nothing is written before this screen.
5. **Write**: one transaction (Meshtastic begin/commit edit settings), hidden fields such
   as Wi-Fi password and private key written back untouched (lesson from Ops).
6. **Verify**: read back and compare; show "Matches device" or list what didn't stick.

## Firmware, ready offline (user request 2026-11-20)
- Every installer carries a firmware pack, and the pack is also published on its own so firmware can be updated without reinstalling.
- Meshtastic: the latest **Beta** (now 2.7.26.54e0d8d, all boards). Alpha builds are left out.
- MeshCore: the latest **release** of companion, repeater and room server (now 1.18.0, all boards).
- Pack = files + manifest.json (board, file, size, SHA-256) + the firmware licences and source links (Meshtastic is GPL-3.0, MeshCore is MIT).
- Built by tools/build_firmware_pack.py at release time.

## Many radios at once (user request 2026-11-20)
- Every USB radio gets its own connection; reads, writes and flashing run side by side.
- **Team kit**: name pattern (Tech{n} -> Tech1..Tech5, short T1..T5), shared channels with freshly made AES-256 keys, shared radio settings, optional team-lead admin key. One press programs every radio, each with its own review + read-back, and a result sheet per radio.
- Channel keys are shared across the team; each radio's own private key (its identity) is NEVER copied between radios.
- Kits are saved so a replacement radio can join later; export as a passphrase-protected file or QR codes.

## Features by release
- **v0.1 Meshtastic**: serial + TCP, the full read/edit/review/write/verify loop.
  Channels and keys (default AQ==, random AES-128/256, open, show/copy each key),
  channel share links and QR codes (they work offline), snapshots with history,
  diff between any two snapshots, restore a snapshot.
- **v0.2 MeshCore**: companion radios (name, frequency/bandwidth/SF/CR, TX power,
  channels and secrets, advert settings) and repeater / room server settings through
  the serial CLI, with the same review + verify flow.
- **v0.3 Fleet + BLE**: profiles (save a setup, apply it to radio after radio: plug the
  next one in, press Apply), profile files to share (keys left out unless you choose to
  include them, then encrypted with a passphrase), BLE connection.
- **v0.4 Firmware + recovery**: a local firmware library you fill while online, offline
  flashing (ESP32 via espflash, nRF52 via UF2 copy / serial DFU) with checksum checks,
  full-flash backup and restore for ESP32 boards.

## Builds and releases
- GitHub Actions builds: macOS (universal Intel + Apple Silicon), Windows x64,
  Linux x64 (AppImage + .deb), Raspberry Pi (Linux arm64 .deb + AppImage, 64-bit Pi OS).
- Source repo private; downloads in a public `-Releases` repo.
  Note: private repos use paid Actions minutes, and four-platform builds are heavy.
- Unsigned at first: macOS needs right-click → Open, Windows shows SmartScreen.

## Testing on hardware
- Meshtastic: the Wi-Fi RAK11200 over TCP/USB. The RAK + Heltec stay on GhostWave
  unless you say otherwise. **The T1000-Es are never touched.**
- MeshCore: needs a MeshCore radio on USB that isn't a T1000-E (to be decided).
- Every write test asks first and restores the original settings afterwards.
