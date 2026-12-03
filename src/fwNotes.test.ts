import { describe, expect, it } from "vitest";
import { MC_NRF52_POWER_NOTE, atLeast, meshcorePowerNote, versionParts } from "./fwNotes";

describe("firmware notes", () => {
  it("reads versions the way packs and radios print them", () => {
    expect(versionParts("1.18.0")).toEqual([1, 18, 0]);
    expect(versionParts("v1.18.0-81dbae5")).toEqual([1, 18, 0]);
    expect(versionParts("1.19")).toEqual([1, 19, 0]);
    expect(versionParts("dev")).toBeNull();
    expect(atLeast("1.18.0", "1.18.0")).toBe(true);
    expect(atLeast("1.17.1", "1.18.0")).toBe(false);
    expect(atLeast("1.20.0", "1.18.0")).toBe(true);
    expect(atLeast("2.0.0", "1.18.0")).toBe(true);
    expect(atLeast("", "1.18.0")).toBe(false);
  });

  it("warns for nRF52 repeaters and room servers on 1.18.0 and newer", () => {
    expect(meshcorePowerNote("1.18.0", { board: "RAK_4631", role: "repeater" })).toBe(MC_NRF52_POWER_NOTE);
    expect(meshcorePowerNote("1.18.0", { board: "RAK_3401", role: "room_server" })).toBe(MC_NRF52_POWER_NOTE);
    expect(meshcorePowerNote("1.19.2", { board: "Heltec_t114", role: "repeater" })).toBe(MC_NRF52_POWER_NOTE);
    expect(meshcorePowerNote("1.18.0", { board: "SenseCap_Solar", role: "repeater" })).toBe(MC_NRF52_POWER_NOTE);
    expect(meshcorePowerNote("1.19.0", { board: "Heltec_MeshPocket_V2", role: "repeater" })).toBe(MC_NRF52_POWER_NOTE);
  });

  it("stays quiet where nothing changed", () => {
    // Older firmware still has the protection.
    expect(meshcorePowerNote("1.17.1", { board: "RAK_4631", role: "repeater" })).toBeNull();
    // Companions are carried and charged.
    expect(meshcorePowerNote("1.18.0", { board: "RAK_4631", role: "companion" })).toBeNull();
    // Boards that never had the protection lost nothing.
    expect(meshcorePowerNote("1.18.0", { board: "t1000e", role: "repeater" })).toBeNull();
    expect(meshcorePowerNote("1.18.0", { board: "Heltec_v3", role: "repeater" })).toBeNull();
    expect(meshcorePowerNote("1.18.0", { board: "RAK_4631" })).toBeNull();
  });
});
