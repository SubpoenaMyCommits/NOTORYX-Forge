// Settings Doctor: looks over what a radio will be set to and explains anything
// illegal, leaky, wasteful or likely to cause trouble, with a fix where there's
// a safe one. Fixes only change the draft, so they're reviewed like any edit.
// Pure logic, tested in doctor.test.ts.
import type { Json, Obj, Plan } from "./types";
import { getPath, keyKind, randomKey, setPath, DEFAULT_KEY } from "./model";
import { PUBLIC_KEY, splitRadio, type McDraft } from "./mc";

export type Level = "danger" | "warn" | "tip";

export interface Finding<D> {
  id: string;
  level: Level;
  title: string;
  detail: string;
  /** Where to look, in words: "Radio and region", "Channel 1". */
  where: string;
  fix?: { label: string; apply: (d: D) => void };
}

const num = (v: Json, dflt: number) => (typeof v === "number" ? v : dflt);
const str = (v: Json, dflt = "") => (typeof v === "string" ? v : dflt);
const on = (v: Json) => v === true;
const cfg = (d: Plan, sec: string, field: string) => getPath((d.config[sec] ?? {}) as Obj, [field]);
const mod = (d: Plan, sec: string, field: string) => getPath((d.module_config[sec] ?? {}) as Obj, [field]);
const setCfg = (d: Plan, sec: string, field: string, v: Json) => setPath((d.config[sec] ??= {}) as Obj, [field], v);
const setMod = (d: Plan, sec: string, field: string, v: Json) => setPath((d.module_config[sec] ??= {}) as Obj, [field], v);

/** Regions where the duty-cycle limit is law (Europe and others using ETSI rules). */
const DUTY_CYCLE_REGIONS = new Set(["EU_433", "EU_868", "UA_433", "UA_868", "NZ_865", "RU", "MY_433", "EU_866", "NARROW_868"]);

const ORDER: Record<Level, number> = { danger: 0, warn: 1, tip: 2 };
const sorted = <T extends { level: Level }>(xs: T[]) => xs.sort((a, b) => ORDER[a.level] - ORDER[b.level]);

/** Everything worth knowing about a Meshtastic radio's settings, worst first. */
export function doctorMt(d: Plan): Finding<Plan>[] {
  const out: Finding<Plan>[] = [];
  const has = (sec: string) => !!d.config[sec];
  const region = str(cfg(d, "lora", "region"), "UNSET");

  if (has("lora")) {
    if (region === "UNSET") out.push({ id: "region-unset", level: "danger", where: "Radio and region", title: "No region set",
      detail: "The radio won't transmit until a region is set. Pick the one you're in: it sets the legal frequencies and power." });
    if (cfg(d, "lora", "tx_enabled") === false) out.push({ id: "tx-off", level: "warn", where: "Radio and region", title: "Transmitting is switched off",
      detail: "This radio only listens. That's right while you swap antennas on the bench, but nobody will hear it.",
      fix: { label: "Turn transmitting on", apply: (x) => setCfg(x, "lora", "tx_enabled", true) } });
    if (on(cfg(d, "lora", "override_duty_cycle")) && DUTY_CYCLE_REGIONS.has(region)) out.push({ id: "duty-override", level: "danger", where: "Radio and region",
      title: "Duty-cycle limit overridden", detail: `In ${region.replace(/_/g, " ")} the limit on time spent transmitting is a legal requirement. Overriding it can break the law and crowds everyone else off the air.`,
      fix: { label: "Keep to the legal limit", apply: (x) => setCfg(x, "lora", "override_duty_cycle", false) } });
    const hops = num(cfg(d, "lora", "hop_limit"), 3);
    if (hops > 4) out.push({ id: "hops", level: "warn", where: "Radio and region", title: `Hop limit is ${hops}`,
      detail: "Every extra hop lets your messages be repeated again across the whole mesh, using everyone's airtime. 3 reaches most places; more rarely helps and often makes a busy mesh worse.",
      fix: { label: "Set hop limit to 3", apply: (x) => setCfg(x, "lora", "hop_limit", 3) } });
  }

  if (has("device")) {
    const role = str(cfg(d, "device", "role"), "CLIENT");
    const gps = str(cfg(d, "position", "gps_mode"), "ENABLED");
    const fixed = on(cfg(d, "position", "fixed_position"));
    if (["ROUTER", "ROUTER_LATE", "REPEATER"].includes(role) && gps === "ENABLED" && !fixed) out.push({ id: "router-moving", level: "warn", where: "Device",
      title: `${role.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())} role with a working GPS`,
      detail: "Router and repeater roles are meant for radios that stay in one high spot. On a radio that moves, they make the mesh route through a node that may not be there. Client is right for most radios.",
      fix: { label: "Use the Client role", apply: (x) => setCfg(x, "device", "role", "CLIENT") } });
    const ni = num(cfg(d, "device", "node_info_broadcast_secs"), 0) || 10800;
    if (ni < 3600) out.push({ id: "nodeinfo", level: "warn", where: "Device", title: `Sends its name every ${Math.round(ni / 60)} minutes`,
      detail: "Other radios keep your name once they've heard it. More often than hourly mostly uses airtime.",
      fix: { label: "Every 3 hours", apply: (x) => setCfg(x, "device", "node_info_broadcast_secs", 10800) } });
  }

  if (has("position")) {
    const secs = num(cfg(d, "position", "position_broadcast_secs"), 0) || 900;
    const gps = str(cfg(d, "position", "gps_mode"), "ENABLED");
    if (secs < 300 && gps !== "DISABLED") out.push({ id: "position-often", level: "warn", where: "Position", title: `Sends its position every ${secs < 60 ? `${secs} seconds` : `${Math.round(secs / 60)} minutes`}`,
      detail: "Frequent positions fill the mesh for everyone and drain the battery. Smart position sends early when the radio actually moves.",
      fix: { label: "Every 15 minutes, smart", apply: (x) => { setCfg(x, "position", "position_broadcast_secs", 900); setCfg(x, "position", "position_broadcast_smart_enabled", true); } } });
  }

  if (d.module_config.telemetry) {
    const t = num(mod(d, "telemetry", "device_update_interval"), 0) || 1800;
    if (t < 900) out.push({ id: "telemetry-often", level: "warn", where: "Telemetry", title: `Sends battery and device stats every ${Math.round(t / 60)} minutes`,
      detail: "Device stats rarely change that fast. Every 30 minutes is the usual setting.",
      fix: { label: "Every 30 minutes", apply: (x) => setMod(x, "telemetry", "device_update_interval", 1800) } });
  }

  if (has("bluetooth") && on(cfg(d, "bluetooth", "enabled")) && str(cfg(d, "bluetooth", "mode")) === "FIXED_PIN" && num(cfg(d, "bluetooth", "fixed_pin"), 0) === 123456)
    out.push({ id: "ble-pin", level: "tip", where: "Bluetooth", title: "Bluetooth PIN is the well-known 123456",
      detail: "Anyone nearby who knows the default can pair with this radio and change it. Pick your own six digits.",
      fix: { label: "Set a random PIN", apply: (x) => setCfg(x, "bluetooth", "fixed_pin", 100000 + Math.floor(Math.random() * 900000)) } });

  const mqttOn = on(mod(d, "mqtt", "enabled"));
  const mqttEncrypted = mod(d, "mqtt", "encryption_enabled") !== false;
  const licensed = on(getPath((d.owner ?? {}) as Obj, ["is_licensed"]));
  let privateKeys = 0;
  d.channels.forEach((c, i) => {
    if (str(c.role as Json) === "DISABLED") return;
    const s = (c.settings ?? {}) as Obj;
    const kind = keyKind(str(s.psk as Json));
    const name = str(s.name as Json);
    const where = `Channel ${i}${name ? ` (${name})` : ""}`;
    if (kind === "aes128" || kind === "aes256") privateKeys++;
    if (mqttOn && on(s.uplink_enabled as Json)) {
      if (kind === "aes128" || kind === "aes256") out.push({ id: `uplink-private-${i}`, level: "warn", where, title: "Private channel sent to an MQTT server",
        detail: "Messages on this channel are copied to the internet. They stay encrypted only if the server and everyone who reads it can't get the key; most private groups want this off.",
        fix: { label: "Keep it off the internet", apply: (x) => setPath(x.channels[i], ["settings", "uplink_enabled"], false) } });
      if (!mqttEncrypted) out.push({ id: `uplink-clear-${i}`, level: "danger", where, title: "Sent to MQTT without encryption",
        detail: "MQTT encryption is off, so this channel's messages reach the server as plain text that anyone there can read.",
        fix: { label: "Encrypt MQTT", apply: (x) => setMod(x, "mqtt", "encryption_enabled", true) } });
    }
    if (kind === "default" && name && i > 0) out.push({ id: `default-key-${i}`, level: "warn", where, title: "Named like a private channel, but uses the public key",
      detail: "The default key is published, so anyone using the same channel name can read it. For a private group, give it a new key and share it with your group.",
      fix: { label: "Give it a new AES-256 key", apply: (x) => setPath(x.channels[i], ["settings", "psk"], randomKey(32)) } });
    if (kind === "open" && i === 0) out.push({ id: "primary-open", level: "warn", where, title: "Primary channel has no encryption",
      detail: "Everything sent on it, including positions, can be read by anyone. The default key is the usual choice for a public channel.",
      fix: { label: "Use the default key", apply: (x) => setPath(x.channels[0], ["settings", "psk"], DEFAULT_KEY) } });
    const prec = num(getPath(s, ["module_settings", "position_precision"]), 0);
    if ((kind === "default" || kind === "open") && prec >= 32) out.push({ id: `exact-public-${i}`, level: "warn", where, title: "Exact position shared on a public channel",
      detail: "Anyone on this channel sees exactly where this radio is. About 2.9 km is the usual public setting; share exact positions on a private channel.",
      fix: { label: "Share about 2.9 km", apply: (x) => setPath(x.channels[i], ["settings", "module_settings", "position_precision"], 13) } });
  });
  if (licensed && privateKeys) out.push({ id: "licensed-keys", level: "warn", where: "Owner", title: "Licensed (amateur) mode with private channels",
    detail: "Licensed mode turns encryption off, as amateur rules require, so the private keys on this radio won't protect anything." });

  return sorted(out);
}

/** Known licence-free LoRa bands, in MHz. */
const BANDS: [number, number, string][] = [[433.05, 434.79, "433 MHz"], [863, 870, "868 MHz"], [902, 928, "915 MHz"], [915, 928, "Australia and New Zealand"], [920, 925, "920 MHz Asia"], [864, 868, "India 865 MHz"]];

/** Everything worth knowing about a MeshCore radio's settings, worst first. */
export function doctorMc(d: McDraft, kind: string): Finding<McDraft>[] {
  const out: Finding<McDraft>[] = [];
  const r = splitRadio(d.settings.radio);
  const f = Number(r.freq);
  const tx = Number(d.settings.tx);
  if (r.freq && Number.isFinite(f)) {
    if (!BANDS.some(([a, b]) => f >= a && f <= b)) out.push({ id: "freq-band", level: "danger", where: "Radio", title: `${f} MHz is outside the licence-free bands`,
      detail: "LoRa radios without an amateur licence must stay in a licence-free band (433, 868 or 915 MHz depending on country). Pick your country's preset." });
    if (Number.isFinite(tx)) {
      if (f >= 869.4 && f <= 869.65 && tx > 27) out.push({ id: "eu-power-high", level: "danger", where: "Radio", title: `${tx} dBm is over the limit for ${f} MHz`,
        detail: "In Europe the 869.4 to 869.65 MHz band allows up to 500 mW (27 dBm) including the antenna's gain.",
        fix: { label: "Set 27 dBm", apply: (x) => { x.settings.tx = "27"; } } });
      else if (f >= 863 && f <= 870 && !(f >= 869.4 && f <= 869.65) && tx > 14) out.push({ id: "eu-power", level: "warn", where: "Radio", title: `${tx} dBm is high for ${f} MHz`,
        detail: "In most of the European 868 MHz band the limit is 25 mW (14 dBm). The common MeshCore EU setting, 869.618 MHz, allows more.",
        fix: { label: "Set 14 dBm", apply: (x) => { x.settings.tx = "14"; } } });
    }
  }
  const flood = Number(d.settings["flood.advert.interval"]);
  if (kind !== "companion" && Number.isFinite(flood) && flood > 0 && flood < 12) out.push({ id: "flood-advert", level: "warn", where: "Repeater", title: `Floods an advert every ${flood} hour${flood === 1 ? "" : "s"}`,
    detail: "A flood advert crosses the whole mesh. Every 12 hours or more is plenty for a repeater that doesn't move.",
    fix: { label: "Every 12 hours", apply: (x) => { x.settings["flood.advert.interval"] = "12"; } } });
  const af = Number(d.settings.af);
  if (kind !== "companion" && d.settings.af !== undefined && Number.isFinite(af) && af < 1) out.push({ id: "airtime", level: "tip", where: "Timing", title: "Airtime factor below 1",
    detail: "The radio waits less than the time it just spent sending before sending again, which can crowd a busy channel." });
  d.channels.forEach((c, i) => {
    if (c.secret === PUBLIC_KEY && c.name && c.name.toLowerCase() !== "public") out.push({ id: `mc-public-${i}`, level: "warn", where: `Channel ${i} (${c.name})`, title: "Named like a private channel, but uses the public key",
      detail: "The public key is published, so anyone can read this channel. Give it its own key and share it with your group.",
      fix: { label: "Give it a new key", apply: (x) => { x.channels[i] = { ...x.channels[i], secret: randomKey(16) }; } } });
  });
  if (d.ble_pin === 123456) out.push({ id: "mc-ble-pin", level: "tip", where: "Bluetooth", title: "Bluetooth PIN is the well-known 123456",
    detail: "Anyone nearby who knows the default can pair with this radio. Pick your own six digits.",
    fix: { label: "Set a random PIN", apply: (x) => { x.ble_pin = 100000 + Math.floor(Math.random() * 900000); } } });
  return sorted(out);
}
