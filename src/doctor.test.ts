import { describe, expect, it } from "vitest";
import { doctorMc, doctorMt } from "./doctor";
import { PUBLIC_KEY, type McDraft } from "./mc";
import type { Plan } from "./types";

const K32 = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 7)));

function healthy(): Plan {
  return {
    owner: { long_name: "Base", short_name: "BASE" },
    config: {
      lora: { region: "US", hop_limit: 3, tx_enabled: true },
      device: { role: "CLIENT", node_info_broadcast_secs: 10800 },
      position: { position_broadcast_secs: 900, gps_mode: "ENABLED" },
      bluetooth: { enabled: true, mode: "RANDOM_PIN" },
    },
    module_config: { mqtt: { enabled: false }, telemetry: { device_update_interval: 1800 } },
    channels: [
      { index: 0, role: "PRIMARY", settings: { name: "", psk: "AQ==", module_settings: { position_precision: 13 } } },
      { index: 1, role: "SECONDARY", settings: { name: "Team", psk: K32 } },
      { index: 2, role: "DISABLED", settings: {} },
    ],
  };
}

const ids = (p: Plan) => doctorMt(p).map((f) => f.id);

describe("doctorMt", () => {
  it("finds nothing wrong with sensible settings", () => {
    expect(doctorMt(healthy())).toEqual([]);
  });
  it("puts an unset region first and explains it", () => {
    const p = healthy();
    p.config.lora.region = "UNSET";
    p.config.lora.hop_limit = 7;
    const f = doctorMt(p);
    expect(f[0]).toMatchObject({ id: "region-unset", level: "danger" });
    expect(f.map((x) => x.id)).toContain("hops");
  });
  it("fixes are applied to the draft only", () => {
    const p = healthy();
    p.config.lora.hop_limit = 7;
    const hop = doctorMt(p).find((f) => f.id === "hops")!;
    hop.fix!.apply(p);
    expect(p.config.lora.hop_limit).toBe(3);
    expect(ids(p)).not.toContain("hops");
  });
  it("flags the EU duty-cycle override but not in the US", () => {
    const p = healthy();
    p.config.lora.override_duty_cycle = true;
    expect(ids(p)).not.toContain("duty-override");
    p.config.lora.region = "EU_868";
    expect(ids(p)).toContain("duty-override");
  });
  it("flags a moving router, chatty timers and the default Bluetooth PIN", () => {
    const p = healthy();
    p.config.device.role = "ROUTER";
    p.config.position.position_broadcast_secs = 30;
    p.config.device.node_info_broadcast_secs = 900;
    p.module_config.telemetry.device_update_interval = 60;
    p.config.bluetooth = { enabled: true, mode: "FIXED_PIN", fixed_pin: 123456 };
    expect(ids(p)).toEqual(expect.arrayContaining(["router-moving", "position-often", "nodeinfo", "telemetry-often", "ble-pin"]));
    p.config.position.fixed_position = true;
    expect(ids(p)).not.toContain("router-moving");
  });
  it("treats 0 as the firmware default, not as zero seconds", () => {
    const p = healthy();
    p.config.position.position_broadcast_secs = 0;
    p.config.device.node_info_broadcast_secs = 0;
    p.module_config.telemetry.device_update_interval = 0;
    expect(doctorMt(p)).toEqual([]);
  });
  it("catches leaks to MQTT and public keys on named channels", () => {
    const p = healthy();
    p.module_config.mqtt = { enabled: true, encryption_enabled: false };
    (p.channels[1].settings as Record<string, unknown>).uplink_enabled = true;
    expect(ids(p)).toEqual(expect.arrayContaining(["uplink-private-1", "uplink-clear-1"]));
    expect(doctorMt(p)[0].level).toBe("danger");
    (p.channels[1].settings as Record<string, unknown>).psk = "AQ==";
    expect(ids(p)).toContain("default-key-1");
  });
  it("flags an exact position on a public channel, an open primary and licensed mode with keys", () => {
    const p = healthy();
    (p.channels[0].settings as Record<string, unknown>).module_settings = { position_precision: 32 };
    expect(ids(p)).toContain("exact-public-0");
    (p.channels[0].settings as Record<string, unknown>).psk = "";
    expect(ids(p)).toContain("primary-open");
    p.owner = { ...p.owner, is_licensed: true };
    expect(ids(p)).toContain("licensed-keys");
  });
  it("ignores empty slots", () => {
    const p = healthy();
    p.channels[2] = { index: 2, role: "DISABLED", settings: { name: "Old", psk: "AQ==" } };
    expect(doctorMt(p)).toEqual([]);
  });
});

function mc(): McDraft {
  return {
    settings: { name: "Hill", radio: "910.525,62.5,7,5", tx: "22", af: "1", "flood.advert.interval": "12" },
    channels: [{ index: 0, name: "Public", secret: PUBLIC_KEY }],
    lat: null, lon: null, ble_pin: null, admin_password: "",
  } as McDraft;
}

describe("doctorMc", () => {
  it("is quiet for the US preset", () => {
    expect(doctorMc(mc(), "repeater")).toEqual([]);
  });
  it("flags frequencies outside the bands and European power limits", () => {
    const d = mc();
    d.settings.radio = "950,62.5,7,5";
    expect(doctorMc(d, "companion").map((f) => f.id)).toContain("freq-band");
    d.settings.radio = "869.618,62.5,8,8";
    d.settings.tx = "30";
    const f = doctorMc(d, "companion").find((x) => x.id === "eu-power-high")!;
    f.fix!.apply(d);
    expect(d.settings.tx).toBe("27");
    d.settings.radio = "868.1,125,9,5";
    d.settings.tx = "20";
    expect(doctorMc(d, "companion").map((x) => x.id)).toContain("eu-power");
  });
  it("flags frequent flood adverts on repeaters only, and public keys on named channels", () => {
    const d = mc();
    d.settings["flood.advert.interval"] = "2";
    expect(doctorMc(d, "repeater").map((x) => x.id)).toContain("flood-advert");
    expect(doctorMc(d, "companion").map((x) => x.id)).not.toContain("flood-advert");
    d.channels.push({ index: 1, name: "Search team", secret: PUBLIC_KEY });
    const f = doctorMc(d, "companion").find((x) => x.id === "mc-public-1")!;
    f.fix!.apply(d);
    expect(d.channels[1].secret).not.toBe(PUBLIC_KEY);
    expect(atob(d.channels[1].secret).length).toBe(16);
  });
});
