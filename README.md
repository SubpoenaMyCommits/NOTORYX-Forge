<p align="center"><img src="docs/images/header.png" alt="NOTORYX Forge" width="900"></p>

# NOTORYX Forge

Offline radio programmer and firmware flasher for **Meshtastic** and **MeshCore** radios.

Plug a radio in over USB (or reach it over Wi-Fi) and read, edit and write every setting with no internet, no account and no cloud. Each change is listed for review before anything is written, and the radio is read back afterwards to prove it kept the new settings.

Downloads: https://github.com/TheLogsAreScreaming/NOTORYX-Forge-Releases

<p align="center"><img src="docs/screenshots/02-program.png" alt="Editing a Meshtastic radio: changed fields show their old values" width="900"></p>

## What it does

- **Read, review, write, verify.** Forge reads every setting and saves a snapshot first. Changed fields show their old values, the review lists exactly what will change, the write goes in one transaction, and Forge reads the radio back and reports whether it matches.
- **Nothing gets lost.** Hidden values such as the Wi-Fi password and the radio's private key go back untouched, and settings newer than Forge knows about survive the round trip.
- **Meshtastic and MeshCore.** Every Meshtastic setting and channel, edited from the radio's own field descriptions. MeshCore companion, repeater and room-server settings, channels and keys, with the MeshCore project's suggested radio settings built in.
- **Team kits.** Give a whole team one kit: names (Tech1, Tech2, …), shared channels with fresh AES keys, and common radio settings. Forge writes and checks one radio at a time. Each radio keeps its own device keys; only channel keys are shared. Kits can be saved to a file and reused. Works for Meshtastic and MeshCore.
- **Firmware ready offline.** Installers carry the official Meshtastic Beta and MeshCore release firmware for every supported board, with a checksum for every file. The same firmware pack can be imported from a USB stick.
- **ESP32 flashing.** Update (keeps settings) or Full install over USB, with checksum, chip and flash-size checks before anything is written. nRF52 boards get a Copy to board button when they are in update mode.
- **Several radios at once.** Each USB radio gets its own connection; switch between them from the top bar.
- **Snapshots.** Every read and every write is saved on your computer, never uploaded.
- **Looks for any light.** BLACKOUT (default), Forge, Daylight, and two night looks (Red night and Night-vision safe) with a brightness dimmer. Ctrl/Cmd+Shift+N switches the night look on and off.
- **Bluetooth (experimental).** Finding and connecting work; pairing with a PIN doesn't finish on every computer yet. USB is the reliable way to program a radio.
- Mac (Intel and Apple Silicon), Windows, Linux and Raspberry Pi.

## Screenshots

All screenshots use the built-in demo radio with example data.

| | |
|---|---|
| <img src="docs/screenshots/01-radios.png" alt="Radios: USB, Wi-Fi and Bluetooth"><br>Find radios on USB, Wi-Fi or Bluetooth | <img src="docs/screenshots/03-review.png" alt="Review before writing"><br>Review exactly what will change |
| <img src="docs/screenshots/04-verified.png" alt="Read back after the write"><br>Read back after every write | <img src="docs/screenshots/05-team-kit.png" alt="Team kit"><br>Team kit for several radios |
| <img src="docs/screenshots/06-esp32-flash.png" alt="ESP32 flashing"><br>ESP32 flashing with chip and flash checks | <img src="docs/screenshots/07-meshcore.png" alt="MeshCore repeater settings"><br>MeshCore repeater settings |
| <img src="docs/screenshots/08-snapshots.png" alt="Snapshots"><br>Snapshots kept on this computer | |

## Status

Early test builds. Checked on real hardware over USB:

- **Meshtastic (firmware 2.7.26):** reading every setting, writing in one transaction, the radio restarting, and the read-back matching with nothing else changed; a team kit write and a full restore afterwards.
- **Heltec V3 (ESP32-S3):** Full install and Update of Meshtastic from the app, and firmware for a bigger board refused with nothing written.
- **MeshCore companion 1.18.0 on a Heltec V3:** reading every setting and channel, writing and reading back, a MeshCore team kit, and restoring the original settings.

Not yet checked: Bluetooth pairing, MeshCore repeater and room-server firmware on a radio, Wi-Fi/TCP radios, UF2 flashing from the app, other ESP32 chips, and every platform's installer on real machines.

## Building

Needs Node.js and Rust (see `rust-version` in `src-tauri/Cargo.toml`).

```bash
npm ci
npm run tauri dev
```

`npm run dev` runs the interface alone in a browser with a demo radio. `npm test` and `cargo test --manifest-path src-tauri/Cargo.toml` run the tests. Release builds run in GitHub Actions; signing is described in `docs/SIGNING.md`.

## License

GPL-3.0-only. Forge uses the Meshtastic protobuf definitions (GPL-3.0). Bundled firmware keeps its own licence: Meshtastic firmware is GPL-3.0, MeshCore firmware is MIT; see `LICENSES/` in each firmware pack for source links. NOTORYX Forge isn't made by or affiliated with Meshtastic or MeshCore. Meshtastic® is a registered trademark of Meshtastic LLC.
