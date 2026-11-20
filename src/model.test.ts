import { describe, expect, it } from "vitest";
import { changes, diff, draftOf, keyKind, planFor, teamNames, usSlotMHz } from "./model";
import type { RadioState } from "./types";

const st: RadioState = {
  node_num: 1,
  node_id: "!00000001",
  read_at: "",
  my_info: {},
  metadata: {},
  owner: { long_name: "Base Camp 1", short_name: "BC1" },
  config: { lora: { hop_limit: 7, tx_power: 30, region: "US" }, device: { role: "CLIENT" } },
  module_config: { mqtt: { enabled: false } },
  channels: [
    { index: 0, role: "PRIMARY", settings: { name: "Home", psk: "AQ==" } },
    { index: 1, role: "DISABLED", settings: { name: "", psk: "" } },
  ],
};

describe("draft and plan", () => {
  it("an untouched draft has no changes and an empty plan", () => {
    const d = draftOf(st);
    expect(changes(st, d)).toEqual([]);
    const p = planFor(st, d);
    expect(p.owner).toBeNull();
    expect(p.config).toEqual({});
    expect(p.channels).toEqual([]);
  });

  it("plans only the sections that changed", () => {
    const d = draftOf(st);
    (d.config.lora as any).hop_limit = 3;
    (d.channels[0].settings as any).name = "Ops";
    expect(changes(st, d).map((c) => c.path)).toEqual(["config.lora.hop_limit", "channel[0].settings.name"]);
    const p = planFor(st, d);
    expect(Object.keys(p.config)).toEqual(["lora"]);
    expect(p.channels).toHaveLength(1);
    expect(p.channels[0].index).toBe(0);
  });

  it("treats a missing field like its default", () => {
    expect(diff("x", { a: 0, b: false, c: "" }, {})).toEqual([]);
    expect(diff("x", { a: 1 }, {})).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("names a team", () => {
    expect(teamNames("Tech{n}", 3)).toEqual([
      { long: "Tech1", short: "T1" },
      { long: "Tech2", short: "T2" },
      { long: "Tech3", short: "T3" },
    ]);
  });
  it("knows key sizes", () => {
    expect(keyKind("AQ==")).toBe("default");
    expect(keyKind("")).toBe("open");
    expect(keyKind(btoa("x".repeat(32)))).toBe("aes256");
  });
  it("matches slot 20 to 906.875 MHz", () => {
    expect(usSlotMHz(20)).toBe("906.875 MHz");
  });
});
