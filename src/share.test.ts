import { describe, expect, it } from "vitest";
import { applyTemplate, cardsHtml, isSealed, joinDraft, makeTemplate, passphraseProblem, qrSvg, seal, unseal } from "./share";
import { draftOf } from "./model";
import type { RadioState } from "./types";

const K32 = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 3)));
const K32b = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 90 - i)));

function radio(name: string, teamKey: string): RadioState {
  return {
    node_num: 1, node_id: "!00000001", read_at: "", my_info: {}, metadata: { firmware_version: "2.7.26", hw_model: "RAK4631" },
    owner: { long_name: name, short_name: name.slice(0, 4), public_key: "PUB" },
    config: {
      lora: { region: "US", modem_preset: "LONG_FAST", hop_limit: 3 },
      device: { role: "CLIENT" },
      security: { private_key: "SECRET", admin_key: ["A"] },
      network: { wifi_ssid: "Home", wifi_psk: "wifipass" },
      bluetooth: { fixed_pin: 111111 },
    },
    module_config: { mqtt: { enabled: true, username: "u", password: "mqttpass" }, telemetry: { device_update_interval: 1800 } },
    channels: [
      { index: 0, role: "PRIMARY", settings: { name: "", psk: "AQ==" } },
      { index: 1, role: "SECONDARY", settings: { name: "Team", psk: teamKey, uplink_enabled: false } },
      { index: 2, role: "DISABLED", settings: {} },
    ],
  };
}

describe("QR codes", () => {
  it("makes an SVG", () => {
    const s = qrSvg("https://meshtastic.org/e/#CgMSAQE");
    expect(s.startsWith("<svg")).toBe(true);
    expect(s).toContain("path");
  });
});

describe("joining from a link", () => {
  it("fills slots in order, empties the rest and keeps the region unless the link has one", () => {
    const d = draftOf(radio("A", K32));
    const out = joinDraft(d, { settings: [{ name: "", psk: "AQ==" }, { name: "Ops", psk: K32b }], lora_config: { region: "UNSET", modem_preset: "MEDIUM_FAST", use_preset: true } }, true);
    expect(out.channels.map((c) => c.role)).toEqual(["PRIMARY", "SECONDARY", "DISABLED"]);
    expect((out.channels[1].settings as Record<string, unknown>).name).toBe("Ops");
    expect(out.config.lora.region).toBe("US");
    expect(out.config.lora.modem_preset).toBe("MEDIUM_FAST");
    expect(d.channels[1].settings).toMatchObject({ name: "Team" });
    const noLora = joinDraft(d, { settings: [{ psk: "AQ==" }], lora_config: { modem_preset: "SHORT_FAST" } }, false);
    expect(noLora.config.lora.modem_preset).toBe("LONG_FAST");
  });
});

describe("passphrase-locked files", () => {
  it("round-trips, and refuses a wrong passphrase or a changed file", async () => {
    const s = await seal('{"kit":1}', "correct horse battery", "kit", 100_000);
    expect(isSealed(s)).toBe(true);
    expect(JSON.stringify(s)).not.toContain("kit\":1");
    expect(await unseal(s, "correct horse battery")).toBe('{"kit":1}');
    await expect(unseal(s, "wrong horse battery")).rejects.toThrow(/Wrong passphrase/);
    await expect(unseal({ ...s, holds: "template" }, "correct horse battery")).rejects.toThrow(/Wrong passphrase/);
  });
  it("advises on weak passphrases", () => {
    expect(passphraseProblem("short")).toBeTruthy();
    expect(passphraseProblem("aaaaaaaaaaaa")).toBeTruthy();
    expect(passphraseProblem("lantern river copper")).toBeNull();
  });
});

describe("templates", () => {
  it("leave out names, keys, passwords, Wi-Fi and pairing", () => {
    const t = makeTemplate(radio("Base", K32), "Hill sites", "2026-12-03T00:00:00Z");
    const text = JSON.stringify(t);
    for (const secret of ["SECRET", "wifipass", "mqttpass", K32, "Base", "PUB", "111111", "Home"]) expect(text).not.toContain(secret);
    expect(t.channels[1].key).toBe("private");
    expect(t.channels[0]).toMatchObject({ key: "default", settings: { psk: "AQ==" } });
    expect(t.module_config.mqtt).toMatchObject({ enabled: true, username: "u" });
  });
  it("apply over another radio, which keeps its own name, keys and Wi-Fi", () => {
    const t = makeTemplate(radio("Base", K32), "Hill sites");
    t.config.lora.hop_limit = 4;
    const target = radio("Truck", K32b);
    const { draft, needKeys } = applyTemplate(t, target);
    expect(draft.config.lora.hop_limit).toBe(4);
    expect(draft.owner).toMatchObject({ long_name: "Truck" });
    expect(draft.config.security).toEqual(target.config.security);
    expect(draft.config.network).toEqual(target.config.network);
    expect(draft.module_config.mqtt.password).toBe("mqttpass");
    expect((draft.channels[1].settings as Record<string, unknown>).psk).toBe(K32b);
    expect(needKeys).toEqual([]);
  });
  it("list private channels that still need a key", () => {
    const t = makeTemplate(radio("Base", K32), "Hill sites");
    const target = radio("Truck", "AQ==");
    expect(applyTemplate(t, target).needKeys).toEqual([1]);
  });
});

describe("radio cards", () => {
  it("escape names and only add a QR when asked", () => {
    const html = cardsHtml([{ name: "<b>Tech1</b>", short: "T1", nodeId: "!a1", hardware: "RAK4631", owner: "Sam", place: "", channels: ["Team"] }]);
    expect(html).toContain("&lt;b&gt;Tech1&lt;/b&gt;");
    expect(html).not.toContain("<svg");
    const withQr = cardsHtml([{ name: "T", short: "T", nodeId: "!a", hardware: "", owner: "", place: "", channels: [], qr: "https://meshtastic.org/e/#CgMSAQE" }]);
    expect(withQr).toContain("<svg");
    expect(withQr).toContain("keep the card safe");
  });
});
