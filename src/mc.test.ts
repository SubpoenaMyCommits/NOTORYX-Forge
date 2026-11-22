import { describe, expect, it } from "vitest";
import { EMPTY_KEY, PRESETS, PUBLIC_KEY, checkMc, checkMcKit, draftOfMc, mcChanges, mcKitDraft, newMcKit, parseMcKit, planForMc, sameValue, splitRadio, type McState } from "./mc";

const companion = (): McState => ({
  kind: "companion", read_at: "", node_id: "d00dfeed", public_key: "d00dfeedaa", firmware: "v1.18.0", build_date: "", board: "Heltec V3", protocol: 14,
  settings: { name: "D00DFEED", radio: "869.6179809,62.5,8,5", tx: "22", af: "1.0", "path.hash.mode": "0" },
  channels: [{ index: 0, name: "Public", secret: PUBLIC_KEY }, ...[1, 2, 3].map((i) => ({ index: i, name: "", secret: EMPTY_KEY }))],
  max_channels: 4, lat: 0, lon: 0, ble_pin: 0, max_tx: 22,
});

describe("MeshCore", () => {
  it("compares radio values the way the radio prints them", () => {
    expect(sameValue("910.5250244,62.5,7,5", "910.525,62.5,7,5")).toBe(true);
    expect(sameValue("910.525,62.5,7,5", "910.525,62.5,8,5")).toBe(false);
    expect(splitRadio("869.6179809,62.5,8,5")).toEqual({ freq: "869.618", bw: "62.5", sf: "8", cr: "5" });
  });

  it("plans only what changed and masks keys", () => {
    const st = companion();
    const d = draftOfMc(st);
    expect(planForMc(st, d)).toEqual({ settings: {}, channels: [] });
    d.settings.name = "Base";
    d.settings.radio = "869.618,62.5,8,5"; // same radio, written differently
    d.channels[1] = { index: 1, name: "Team", secret: btoa("k".repeat(16)) };
    const p = planForMc(st, d);
    expect(p.settings).toEqual({ name: "Base" });
    expect(p.channels.map((c) => c.index)).toEqual([1]);
    const ch = mcChanges(st, d);
    expect(ch.find((c) => c.path === "channel 1 key")?.to).toBe("•••");
    expect(ch.map((c) => c.path)).toContain("Name");
    expect(JSON.stringify(ch)).not.toContain(btoa("k".repeat(16)));
  });

  it("catches bad values before writing", () => {
    const st = companion();
    const d = draftOfMc(st);
    d.settings.tx = "30";
    d.settings.radio = "915,62.5,13,5";
    d.channels[1] = { index: 1, name: "Team", secret: btoa("k".repeat(32)) };
    d.ble_pin = 1234;
    const p = checkMc(st, d);
    expect(p.some((x) => x.includes("at most 22 dBm"))).toBe(true);
    expect(p.some((x) => x.includes("Spreading factor"))).toBe(true);
    expect(p.some((x) => x.includes("128-bit"))).toBe(true);
    expect(p.some((x) => x.includes("PIN"))).toBe(true);
    expect(checkMc(st, draftOfMc(st))).toEqual([]);
  });

  it("builds team kits: names, shared channels, Public kept, old slots cleared", () => {
    const st = companion();
    st.channels[2] = { index: 2, name: "Old", secret: btoa("o".repeat(16)) };
    const k = { ...newMcKit(), radio: PRESETS[0].radio };
    const a = mcKitDraft(st, k, 1);
    const b = mcKitDraft(companion(), k, 2);
    expect(a.settings.name).toBe("Tech1");
    expect(b.settings.name).toBe("Tech2");
    expect(a.settings.radio).toBe("910.525,62.5,7,5");
    expect(a.channels[0]).toEqual({ index: 0, name: "Public", secret: PUBLIC_KEY });
    expect(a.channels[1]).toEqual(b.channels[1]);
    expect(a.channels[1].name).toBe("Team");
    expect(a.channels[2]).toEqual({ index: 2, name: "", secret: EMPTY_KEY });
    expect(checkMcKit(k, [1, 2])).toEqual([]);
    expect(checkMcKit(k, [1, 1]).length).toBe(1);
  });

  it("round-trips kit files and refuses others", () => {
    const k = newMcKit();
    expect(parseMcKit(JSON.stringify(k))).toEqual(k);
    expect(() => parseMcKit('{"kind":"notoryx-forge-kit","version":1}')).toThrow(/MeshCore kit/);
  });
});
