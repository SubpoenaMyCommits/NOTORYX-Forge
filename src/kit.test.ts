import { describe, expect, it } from "vitest";
import { checkKit, kitDraft, kitPlan, kitText, memberNames, newKit, parseKit, type Kit } from "./kit";
import { changes } from "./model";
import type { RadioState } from "./types";

const radio = (n: number): RadioState => ({
  node_num: n,
  node_id: `!0000000${n}`,
  read_at: "",
  my_info: {},
  metadata: {},
  owner: { long_name: `Meshtastic ${n}`, short_name: `M${n}`, public_key: "secret-device-key" },
  config: { lora: { region: "US", modem_preset: "LONG_FAST", hop_limit: 3, use_preset: true }, device: { role: "CLIENT" }, security: { private_key: "never-touch" } },
  module_config: {},
  channels: [
    { index: 0, role: "PRIMARY", settings: { name: "", psk: "AQ==" } },
    { index: 1, role: "SECONDARY", settings: { name: "OldChat", psk: "AQ==" } },
    ...[2, 3, 4, 5, 6, 7].map((i) => ({ index: i, role: "DISABLED", settings: { name: "", psk: "" } })),
  ],
});

const kit = (): Kit => ({
  ...newKit(),
  channels: [
    { name: "Team", psk: btoa("a".repeat(32)), position_precision: 32 },
    { name: "Ops", psk: btoa("b".repeat(32)) },
  ],
});

describe("team kits", () => {
  it("names members from the pattern", () => {
    expect(memberNames(kit(), 1)).toEqual({ long: "Tech1", short: "T1" });
    expect(memberNames({ ...kit(), namePattern: "Tech" }, 5)).toEqual({ long: "Tech5", short: "T5" });
  });

  it("gives every radio the same channels and keys, and its own name", () => {
    const k = kit();
    const a = kitDraft(radio(1), k, 1);
    const b = kitDraft(radio(2), k, 2);
    expect(a.owner?.long_name).toBe("Tech1");
    expect(b.owner?.long_name).toBe("Tech2");
    expect(a.channels.slice(0, 2)).toEqual(b.channels.slice(0, 2).map((c, i) => ({ ...c, index: i })));
    expect((a.channels[1].settings as any).psk).toBe(k.channels[1].psk);
    expect(a.channels[1].role).toBe("SECONDARY");
  });

  it("never touches device keys", () => {
    const p = kitPlan(radio(1), kit(), 1);
    const paths = changes(radio(1), kitDraft(radio(1), kit(), 1)).map((c) => c.path);
    expect(paths.some((x) => /private_key|public_key/.test(x))).toBe(false);
    expect(p.config.security).toBeUndefined();
  });

  it("turns off old slots the kit doesn't use", () => {
    const st = radio(1);
    st.channels[2] = { index: 2, role: "SECONDARY", settings: { name: "Stale", psk: "AQ==" } };
    const d = kitDraft(st, kit(), 1);
    expect(d.channels[2].role).toBe("DISABLED");
    expect((d.channels[2].settings as any).name).toBe("");
    const keep = kitDraft(st, { ...kit(), clearOtherSlots: false }, 1);
    expect(keep.channels[2].role).toBe("SECONDARY");
  });

  it("only plans what differs", () => {
    const k = { ...kit(), region: "US", hopLimit: 3 };
    const p = kitPlan(radio(1), k, 1);
    expect(Object.keys(p.config)).toEqual([]); // region and hops already match
    expect(p.owner?.long_name).toBe("Tech1");
    const again = kitDraft(radio(1), k, 1);
    const st2 = { ...radio(1), owner: again.owner!, channels: again.channels };
    expect(kitPlan(st2, k, 1).channels).toEqual([]);
  });

  it("catches bad kits before anything is written", () => {
    expect(checkKit(kit(), [1, 2, 3])).toEqual([]);
    expect(checkKit({ ...kit(), shortPattern: "Tech{n}" }, [1]).length).toBe(1);
    expect(checkKit(kit(), [1, 1]).some((p) => p.where === "Numbers")).toBe(true);
    expect(checkKit({ ...kit(), channels: [{ name: "Team", psk: "abc=" }] }, [1]).length).toBe(1);
    expect(checkKit({ ...kit(), channels: [{ name: "Waytoolongname", psk: "AQ==" }] }, [1]).length).toBe(1);
  });

  it("round-trips a kit file and refuses other files", () => {
    const k = kit();
    expect(parseKit(kitText(k))).toEqual({ ...k, channels: k.channels.map((c) => ({ ...c, position_precision: c.position_precision ?? null })) });
    expect(() => parseKit('{"hello":1}')).toThrow(/isn't a NOTORYX Forge kit/);
    expect(() => parseKit(kitText({ ...k, version: 2 as 1 }))).toThrow(/newer Forge/);
  });
});
