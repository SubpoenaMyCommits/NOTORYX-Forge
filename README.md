# NOTORYX Forge

Offline radio programmer and firmware flasher for **Meshtastic** and **MeshCore**.

Plug a radio in over USB (or point Forge at its IP address) and read, edit and write
every setting with no internet, no account and no cloud. Each change is shown for
review before it is written and read back afterwards to prove the radio kept it.

- Program one radio, or a whole team at once (Team kit: Tech1…Tech5 with shared channels and keys).
- Ships with the latest Meshtastic Beta and MeshCore release firmware for every board, ready offline.
- Snapshots of every radio you read, with compare and restore.
- Mac (Intel + Apple Silicon), Windows, Linux and Raspberry Pi.

Downloads: https://github.com/TheLogsAreScreaming/NOTORYX-Forge-Releases

Status: early development. See [docs/PLAN.md](docs/PLAN.md).

## License

GPL-3.0-only. Forge uses the Meshtastic protobuf definitions (GPL-3.0). Bundled
firmware keeps its own licence: Meshtastic firmware is GPL-3.0, MeshCore firmware is MIT;
see `LICENSES/` in each firmware pack for source links.
