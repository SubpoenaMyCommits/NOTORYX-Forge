# NOTORYX Forge

Offline radio programmer and firmware flasher for **Meshtastic** and **MeshCore**.

Plug a radio in over USB (or point Forge at its IP address) and read, edit and write
every setting with no internet, no account and no cloud. Each change is shown for
review before it is written and read back afterwards to prove the radio kept it.

- Program one radio at a time, with each USB radio on its own connection.
- Team kits: set up Tech1…Tech5 with the same channels, fresh shared keys and the same radio settings, each radio reviewed and read back. In main and checked on hardware (write and restore); it ships in test.2.
- Ships with the latest Meshtastic Beta and MeshCore release firmware for every board, ready offline.
- Snapshots of every radio you read, with compare and restore.
- Mac (Intel + Apple Silicon), Windows, Linux and Raspberry Pi.

Downloads: https://github.com/TheLogsAreScreaming/NOTORYX-Forge-Releases

Status: early test builds. Checked on real hardware: reading, writing and reading back every setting on a Meshtastic T1000-E (firmware 2.7.26) over USB. Not yet checked: Wi-Fi/TCP radios, flashing from the app, MeshCore radios and the installers on every platform. 

## License

GPL-3.0-only. Forge uses the Meshtastic protobuf definitions (GPL-3.0). Bundled
firmware keeps its own licence: Meshtastic firmware is GPL-3.0, MeshCore firmware is MIT;
see `LICENSES/` in each firmware pack for source links.
