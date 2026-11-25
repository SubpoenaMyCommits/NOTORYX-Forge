import { describe, expect, it } from "vitest";
import { cloneDraft, cloneDraftMc, restoreDraft, restoreDraftMc } from "./clone";
import { planFor } from "./model";
import { planForMc, type McState } from "./mc";
import type { RadioState } from "./types";

const ch = (index: number, role: string, name: string, psk: string) => ({ index, role, settings: { name, psk } });
const mt = (node: string, name: string, over: Partial<RadioState> = {}): RadioState => ({
  node_num: 1, node_id: node, read_at: "", my_info: {}, metadata: {},
  owner: { long_name: name, short_name: name.slice(0, 4) },
  config: {
    lora: { region: "US", modem_preset: "LONG_FAST", hop_limit: 3 },
    device: { role: "CLIENT" },
    security: { private_key: `key-of-${node}` },
    network: { wifi_ssid: `wifi-${node}`, wifi_psk: "secret" },
    bluetooth: { fixed_pin: 111111 },
  },
  module_config: { telemetry: { device_update_interval: 900 } },
  channels: [ch(0, "PRIMARY", "", "AQ=="), ch(1, "DISABLED", "", ""), ch(2, "DISABLED", "", "")],
  ...over,
});

describe("Meshtastic copy", () => {
  const source = mt("!aaaa0001", "Base", {
    config: {
      lora: { region: "US", modem_preset: "MEDIUM_FAST", hop_limit: 5 },
      device: { role: "ROUTER" },
      security: { private_key: "key-of-source" },
      network: { wifi_ssid: "base-wifi", wifi_psk: "base-pass" },
      bluetooth: { fixed_pin: 222222 },
      newer_section: { x: 1 },
    },
    module_config: { telemetry: { device_update_interval: 1800 }, only_on_newer: { y: 1 } },
    channels: [ch(0, "PRIMARY", "Team", "team-key"), ch(1, "SECONDARY", "Ops", "ops-key"), ch(2, "DISABLED", "", ""), ch(3, "SECONDARY", "Extra", "k")],
  });
  const target = mt("!bbbb0002", "Field 2");

  it("copies radio settings, modules and channels", () => {
    const d = cloneDraft(source, target);
    expect(d.config.lora).toEqual(source.config.lora);
    expect(d.config.device).toEqual({ role: "ROUTER" });
    expect(d.module_config.telemetry).toEqual({ device_update_interval: 1800 });
    expect(d.channels.map((c) => (c.settings as { name: string }).name)).toEqual(["Team", "Ops", ""]);
  });
  it("keeps the target's name, keys, Wi-Fi and Bluetooth pairing", () => {
    const d = cloneDraft(source, target);
    expect(d.owner).toEqual(target.owner);
    expect(d.config.security).toEqual(target.config.security);
    expect(d.config.network).toEqual(target.config.network);
    expect(d.config.bluetooth).toEqual(target.config.bluetooth);
  });
  it("copies Wi-Fi only when asked", () => {
    expect(cloneDraft(source, target, { wifi: true }).config.network).toEqual(source.config.network);
  });
  it("never adds sections or channel slots the target doesn't have", () => {
    const d = cloneDraft(source, target);
    expect(d.config.newer_section).toBeUndefined();
    expect(d.module_config.only_on_newer).toBeUndefined();
    expect(d.channels).toHaveLength(3);
  });
  it("only sends what differs", () => {
    const p = planFor(target, cloneDraft(source, target));
    expect(p.owner).toBeNull();
    expect(Object.keys(p.config).sort()).toEqual(["device", "lora"]);
    expect(p.channels.map((c) => c.index)).toEqual([0, 1]);
  });
});

describe("Meshtastic restore", () => {
  it("puts back everything, including the radio's own keys and name", () => {
    const then = mt("!aaaa0001", "Old name");
    const now = mt("!aaaa0001", "New name", { config: { ...then.config, security: { private_key: "rotated" }, lora: { region: "EU_868" } } });
    const d = restoreDraft(then, now);
    expect(d.owner).toEqual(then.owner);
    expect(d.config.security).toEqual(then.config.security);
    expect(d.config.lora).toEqual(then.config.lora);
  });
  it("refuses a snapshot of another radio", () => {
    expect(() => restoreDraft(mt("!aaaa0001", "A"), mt("!bbbb0002", "B"))).toThrow(/another radio/);
  });
});

const mc = (node: string, name: string, kind = "companion", over: Partial<McState> = {}): McState => ({
  kind, read_at: "", node_id: node, public_key: "", firmware: "v1.18.0", build_date: "", board: "Heltec V3", protocol: 14, max_channels: 3, lat: 1, lon: 2, ble_pin: 123456,
  settings: { name, radio: "910.525,62.5,7,5", tx: "22", "owner.info": `info ${name}` },
  channels: [{ index: 0, name: "Public", secret: "pub" }, { index: 1, name: "", secret: "AAAAAAAAAAAAAAAAAAAAAA==" }, { index: 2, name: "", secret: "AAAAAAAAAAAAAAAAAAAAAA==" }],
  ...over,
});

describe("MeshCore copy and restore", () => {
  const source = mc("aaaa0001", "Base", "companion", {
    settings: { name: "Base", radio: "869.618,62.5,8,8", tx: "14", "owner.info": "base info", "only.newer": "1" },
    channels: [{ index: 0, name: "Public", secret: "pub" }, { index: 1, name: "Team", secret: "team" }, { index: 5, name: "Far", secret: "x" }],
    lat: 50, lon: 5, ble_pin: 999999,
  });
  const target = mc("bbbb0002", "Field 2");

  it("copies radio settings and channels, keeps name, info, location and PIN", () => {
    const d = cloneDraftMc(source, target);
    expect(d.settings).toEqual({ name: "Field 2", radio: "869.618,62.5,8,8", tx: "14", "owner.info": "info Field 2" });
    expect(d.channels.map((c) => c.name)).toEqual(["Public", "Team", ""]);
    expect([d.lat, d.lon, d.ble_pin]).toEqual([1, 2, 123456]);
    expect(Object.keys(planForMc(target, d).settings).sort()).toEqual(["radio", "tx"]);
  });
  it("won't copy a companion onto a repeater", () => {
    expect(() => cloneDraftMc(source, mc("cccc0003", "Rptr", "repeater"))).toThrow(/can't be copied/);
  });
  it("restores the same radio, name included", () => {
    const then = mc("aaaa0001", "Before");
    const d = restoreDraftMc(then, mc("aaaa0001", "After", "companion", { lat: 9 }));
    expect(d.settings.name).toBe("Before");
    expect(d.lat).toBe(1);
  });
});
