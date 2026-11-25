import { describe, expect, it } from "vitest";
import { boardScore, compareVersions, isMatch, matchMeshCore, matchMeshtastic, mcVariant, newerFirmware, versionNums, type Latest } from "./updates";
import type { McState } from "./mc";
import type { FirmwareTarget, Pack, RadioState } from "./types";

const f = (part: string) => ({ file: `x/${part}`, part, size: 1, sha256: "0".repeat(64) });
const mt = (board: string, slug: string, parts: string[]): FirmwareTarget => ({ board, hw_model_slug: slug, files: parts.map(f) });
const mc = (board: string, variant: string, parts: string[]): FirmwareTarget => ({ board, variant, role: variant.includes("repeater") ? "repeater" : "companion", files: parts.map(f) });

const pack: Pack = {
  root: "/p", source: "built-in",
  manifest: {
    id: "p", created: "2026-11-23", systems: [
      { system: "meshtastic", channel: "beta", version: "2.7.30.abcdef0", license: "GPL-3.0", source_url: "", targets: [
        mt("tracker-t1000-e", "TRACKER_T1000_E", ["uf2"]),
        mt("heltec-v3", "HELTEC_V3", ["app0", "factory", "spiffs"]),
        mt("rak4631", "RAK4631", ["uf2"]),
        mt("rak4631_eink", "RAK4631", ["uf2"]),
        mt("rak11200", "RAK11200", ["app0", "factory"]),
      ] },
      { system: "meshcore", channel: "release", version: "1.19.0", license: "MIT", source_url: "", targets: [
        mc("Heltec_v3", "companion_radio_usb", ["app", "merged"]),
        mc("Heltec_v3", "companion_radio_ble", ["app", "merged"]),
        mc("Heltec_v3", "repeater", ["app", "merged"]),
        mc("t1000e", "companion_radio_usb", ["uf2", "dfu"]),
        mc("RAK_4631", "companion_radio_usb", ["uf2"]),
        mc("RAK_4631", "pocket_companion_radio_usb", ["uf2"]),
      ] },
    ],
  },
};

const radio = (pio: string, ver: string, hw = ""): RadioState => ({
  node_num: 1, node_id: "!00000001", read_at: "", my_info: pio ? { pio_env: pio } : {}, metadata: { firmware_version: ver, hw_model: hw }, owner: {}, config: {}, module_config: {}, channels: [],
});
const mcRadio = (board: string, firmware: string, kind = "companion", via: "serial" | "ble" = "serial"): McState => ({
  kind, target: via === "serial" ? { kind: "serial", port: "/dev/x" } : { kind: "ble", id: "b", name: "b" }, read_at: "", node_id: "0011aabb", public_key: "", firmware, build_date: "", board, protocol: 14, settings: {}, channels: [], max_channels: 40,
});

describe("versions", () => {
  it("reads the numeric part of both systems' versions", () => {
    expect(versionNums("2.7.26.54e0d8d")).toEqual([2, 7, 26]);
    expect(versionNums("v1.18.0-81dbae5")).toEqual([1, 18, 0]);
    expect(versionNums("")).toEqual([]);
  });
  it("compares releases, ignoring the build hash", () => {
    expect(compareVersions("2.7.26.54e0d8d", "2.7.30.abc")).toBe(-1);
    expect(compareVersions("v1.18.0-81dbae5", "1.18.0")).toBe(0);
    expect(compareVersions("2.10.0", "2.9.9")).toBe(1);
  });
});

describe("Meshtastic matching", () => {
  it("matches the exact build the radio reports and offers the update", () => {
    const m = matchMeshtastic(radio("tracker-t1000-e", "2.7.26.54e0d8d"), pack);
    expect(isMatch(m) && m.target.board).toBe("tracker-t1000-e");
    expect(isMatch(m) && m.how).toBe("uf2");
    expect(isMatch(m) && m.status).toBe("update");
  });
  it("uses Update over serial for ESP32 boards", () => {
    const m = matchMeshtastic(radio("heltec-v3", "2.7.30.abcdef0"), pack);
    expect(isMatch(m) && [m.how, m.status]).toEqual(["esp", "current"]);
  });
  it("falls back to the hardware model when it is unambiguous", () => {
    const m = matchMeshtastic(radio("", "2.7.26.1", "HELTEC_V3"), pack);
    expect(isMatch(m) && m.target.board).toBe("heltec-v3");
  });
  it("asks when the hardware model fits several builds", () => {
    const m = matchMeshtastic(radio("", "2.7.26.1", "RAK4631"), pack);
    expect(isMatch(m)).toBe(false);
    expect(!isMatch(m) && m.candidates?.map((c) => c.board)).toEqual(["rak4631", "rak4631_eink"]);
  });
  it("uses the build picked before when the model fits several", () => {
    const m = matchMeshtastic(radio("", "2.7.26.1", "RAK4631"), pack, "rak4631_eink|");
    expect(isMatch(m) && m.target.board).toBe("rak4631_eink");
  });
  it("never offers the RAK11200", () => {
    const m = matchMeshtastic(radio("rak11200", "2.7.26.1"), pack);
    expect(isMatch(m)).toBe(false);
  });
  it("says when the radio runs something newer than the pack", () => {
    const m = matchMeshtastic(radio("heltec-v3", "2.8.0.1"), pack);
    expect(isMatch(m) && m.status).toBe("radio-newer");
  });
});

describe("MeshCore matching", () => {
  it("picks the variant from the radio's kind and connection", () => {
    expect(mcVariant(mcRadio("x", "v1"), { kind: "serial", port: "p" })).toBe("companion_radio_usb");
    expect(mcVariant(mcRadio("x", "v1"), { kind: "ble", id: "i", name: "n" })).toBe("companion_radio_ble");
    expect(mcVariant(mcRadio("x", "v1", "repeater"), null)).toBe("repeater");
    expect(mcVariant(mcRadio("x", "v1", "sensor"), null)).toBeNull();
  });
  it("scores board names", () => {
    expect(boardScore("Heltec_v3", "Heltec V3")).toBe(3);
    expect(boardScore("t1000e", "Seeed Tracker T1000-E")).toBe(2);
    expect(boardScore("RAK_4631", "Heltec V3")).toBe(0);
  });
  it("matches an exact board name without asking", () => {
    const m = matchMeshCore(mcRadio("Heltec V3", "v1.18.0-81dbae5"), pack);
    expect(isMatch(m) && [m.target.board, m.target.variant, m.how, m.status]).toEqual(["Heltec_v3", "companion_radio_usb", "esp", "update"]);
  });
  it("asks once when the name only partly fits, then uses what was picked", () => {
    const m = matchMeshCore(mcRadio("Seeed Tracker T1000-E", "v1.18.0-1"), pack);
    expect(isMatch(m)).toBe(false);
    expect(!isMatch(m) && m.candidates?.map((c) => c.board)).toEqual(["t1000e"]);
    const again = matchMeshCore(mcRadio("Seeed Tracker T1000-E", "v1.18.0-1"), pack, "t1000e|companion_radio_usb");
    expect(isMatch(again) && again.how).toBe("uf2");
  });
  it("asks when special builds share the board name", () => {
    const m = matchMeshCore(mcRadio("RAK 4631", "v1.18.0-1"), pack);
    expect(!isMatch(m) && m.candidates?.map((c) => c.variant)).toEqual(["companion_radio_usb", "pocket_companion_radio_usb"]);
  });
});

describe("new packs", () => {
  const latest = (mtV: string, mcV: string): Latest => ({ format: 1, pack_id: "x", created: "", url: "", size: 1, sha256: "", systems: [{ system: "meshtastic", version: mtV }, { system: "meshcore", version: mcV }] });
  it("reports only systems that are newer", () => {
    expect(newerFirmware(latest("2.7.30.abcdef0", "1.19.0"), pack)).toEqual([]);
    expect(newerFirmware(latest("2.7.31.1111111", "1.19.0"), pack).map((x) => x.system)).toEqual(["meshtastic"]);
    expect(newerFirmware(latest("2.7.30.abcdef0", "1.20.0"), pack)).toEqual([{ system: "meshcore", version: "1.20.0", have: "1.19.0" }]);
  });
  it("counts a new build of the same release as new", () => {
    expect(newerFirmware(latest("2.7.30.9999999", "1.19.0"), pack).map((x) => x.system)).toEqual(["meshtastic"]);
  });
  it("treats everything as new when Forge has no pack", () => {
    expect(newerFirmware(latest("2.7.30.abcdef0", "1.19.0"), null)).toHaveLength(2);
  });
});
