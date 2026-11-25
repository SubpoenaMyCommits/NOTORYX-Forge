// MeshCore: settings, drafts, plans and team kits. Pure logic, tested in mc.test.ts.
import { bytes, randomKey } from "./model";
import type { Change, Target } from "./types";

export interface McChannel { index: number; name: string; secret: string }

export interface McState {
  kind: string; // "companion", "repeater", "room_server", "sensor"
  target?: Target | null;
  read_at: string;
  node_id: string;
  public_key: string;
  firmware: string;
  build_date: string;
  board: string;
  protocol: number;
  settings: Record<string, string>;
  channels: McChannel[];
  max_channels: number;
  lat?: number | null;
  lon?: number | null;
  ble_pin?: number | null;
  max_tx?: number | null;
}

export interface McPlan {
  settings: Record<string, string>;
  channels: McChannel[];
  lat?: number | null;
  lon?: number | null;
  ble_pin?: number | null;
  admin_password?: string | null;
}

export interface McWriteResult { written: number; verified: boolean; mismatches: Change[]; after?: McState | null; restarted: boolean }

/** What you edit: every value as the radio reports it, plus write-only extras. */
export interface McDraft {
  settings: Record<string, string>;
  channels: McChannel[];
  lat: number | null;
  lon: number | null;
  ble_pin: number | null;
  admin_password: string;
}

export const PUBLIC_KEY = "izOH6cXN6mrJ5e26oRXNcg==";
export const EMPTY_KEY = "AAAAAAAAAAAAAAAAAAAAAA==";
export const LIMITS = { name: 31, channelName: 31, password: 15 };

export type FieldKind = "text" | "int" | "float" | "onoff" | "choice";
export interface McField {
  key: string;
  label: string;
  hint?: string;
  kind: FieldKind;
  min?: number;
  max?: number;
  choices?: [string, string][];
  unit?: string;
  secret?: boolean;
  readOnly?: boolean;
  companion: boolean;
  cli: boolean;
  group: "identity" | "radio" | "timing" | "repeater" | "advanced";
}

const both = { companion: true, cli: true };
const cliOnly = { companion: false, cli: true };

export const FIELDS: McField[] = [
  { key: "name", label: "Name", hint: "Shown to everyone who hears this radio. Up to 31 bytes.", kind: "text", group: "identity", ...both },
  { key: "owner.info", label: "Owner info", hint: "Contact or notes for people who look this radio up. Use | for a new line.", kind: "text", group: "identity", ...cliOnly },
  { key: "role", label: "Role", kind: "text", readOnly: true, group: "identity", ...cliOnly },
  { key: "tx", label: "Transmit power", unit: "dBm", kind: "int", min: -9, max: 30, group: "radio", ...both },
  { key: "af", label: "Airtime factor", hint: "How long to stay quiet after sending, as a multiple of the airtime used. 0 to 9.", kind: "float", min: 0, max: 9, group: "timing", ...both },
  { key: "rxdelay", label: "Receive delay base", hint: "Spreads out repeats of the same packet. 0 turns it off.", kind: "float", min: 0, max: 20, group: "timing", ...both },
  { key: "txdelay", label: "Flood transmit delay", hint: "Random wait before repeating a flood packet, as a factor.", kind: "float", min: 0, max: 2, group: "timing", ...both },
  { key: "direct.txdelay", label: "Direct transmit delay", hint: "Random wait before repeating a direct packet, as a factor.", kind: "float", min: 0, max: 2, group: "timing", ...both },
  { key: "multi.acks", label: "Extra acknowledgements", hint: "Send extra acks so senders hear back more reliably.", kind: "int", min: 0, max: 3, group: "timing", ...both },
  { key: "path.hash.mode", label: "Path hash size", hint: "Must match your local mesh. Bigger hashes tell repeaters apart better.", kind: "choice", choices: [["0", "1 byte"], ["1", "2 bytes"], ["2", "3 bytes"]], group: "radio", ...both },
  { key: "int.thresh", label: "Interference threshold", hint: "0 turns interference detection off.", kind: "int", min: 0, max: 50, group: "advanced", ...both },
  { key: "agc.reset.interval", label: "Receiver gain reset", unit: "seconds", hint: "0 turns it off.", kind: "int", min: 0, max: 1000, group: "advanced", ...both },
  { key: "tz.offset", label: "Time zone offset", unit: "hours", kind: "int", min: -12, max: 14, group: "identity", companion: true, cli: false },
  { key: "repeat", label: "Repeat packets", hint: "Off makes this radio listen only.", kind: "onoff", group: "repeater", ...cliOnly },
  { key: "advert.interval", label: "Local advert every", unit: "minutes", hint: "Zero-hop advert. 0 turns it off.", kind: "int", min: 0, max: 240, group: "repeater", ...cliOnly },
  { key: "flood.advert.interval", label: "Flood advert every", unit: "hours", hint: "0 turns it off.", kind: "int", min: 0, max: 168, group: "repeater", ...cliOnly },
  { key: "flood.max", label: "Max flood hops", kind: "int", min: 0, max: 64, group: "repeater", ...cliOnly },
  { key: "loop.detect", label: "Loop detection", kind: "choice", choices: [["off", "Off"], ["minimal", "Minimal"], ["moderate", "Moderate"], ["strict", "Strict"]], group: "repeater", ...cliOnly },
  { key: "allow.read.only", label: "Allow read-only logins", kind: "onoff", group: "repeater", ...cliOnly },
  { key: "guest.password", label: "Guest password", hint: "Lets people log in without admin rights. Up to 15 characters.", kind: "text", secret: true, group: "repeater", ...cliOnly },
  { key: "lat", label: "Latitude", kind: "float", min: -90, max: 90, group: "identity", ...cliOnly },
  { key: "lon", label: "Longitude", kind: "float", min: -180, max: 180, group: "identity", ...cliOnly },
];

export const fieldsFor = (st: McState) => FIELDS.filter((f) => (st.kind === "companion" ? f.companion : f.cli) && f.key in st.settings);

/** Suggested radio settings published by the MeshCore project (offline copy, 2026-11-21). */
export const PRESETS: { title: string; radio: string; hashMode?: string }[] = [
  ["USA", "910.525,62.5,7,5"], ["USA - Southern California", "927.875,62.5,7,5", "2"], ["Canada", "910.525,62.5,7,5", "2"],
  ["EU/UK (Narrow)", "869.618,62.5,8,8"], ["EU 433MHz (Narrow)", "433.650,62.5,8,8"], ["EU 433MHz (Long Range)", "433.650,250,11,5"],
  ["Australia", "915.800,250,10,5", "1"], ["Australia (Narrow)", "916.575,62.5,7,7", "1"], ["Australia (Mid)", "915.075,125,9,5", "1"],
  ["Australia: SA, WA", "923.125,62.5,8,8", "1"], ["Australia: QLD", "923.125,62.5,8,5", "1"], ["Brazil", "923.125,62.5,8,8"],
  ["Costa Rica", "910.525,125,11,5"], ["Czech Republic (Narrow)", "869.432,62.5,7,5", "1"], ["Hungary", "869.618,62.5,7,5", "1"],
  ["Netherlands", "869.618,62.5,7,5"], ["Netherlands (Limburg)", "869.618,62.5,8,8", "1"], ["New Zealand (Narrow)", "917.375,62.5,7,5", "1"],
  ["New Zealand (Gisborne)", "917.375,250,11,5", "0"], ["Portugal 433", "433.375,62.5,9,6"], ["Portugal 868", "869.618,62.5,7,6"],
  ["Slovakia", "869.618,62.5,7,5", "1"], ["Switzerland", "869.618,62.5,8,8"], ["Thailand", "921,62.5,7,5"], ["Vietnam (Narrow)", "920.250,62.5,8,5"],
].map(([title, radio, hashMode]) => ({ title, radio, hashMode }));

export const BANDWIDTHS = ["7.8", "10.4", "15.6", "20.8", "31.25", "41.7", "62.5", "125", "250", "500"];

export interface Radio { freq: string; bw: string; sf: string; cr: string }
export const splitRadio = (s: string | undefined): Radio => {
  const [freq = "", bw = "", sf = "", cr = ""] = (s ?? "").split(",").map((x) => x.trim());
  const n = (x: string) => (x && Number.isFinite(Number(x)) ? String(Number(Number(x).toFixed(3))) : x);
  return { freq: n(freq), bw: n(bw), sf, cr };
};
export const joinRadio = (r: Radio) => [r.freq, r.bw, r.sf, r.cr].join(",");

/** Same meaning? Numbers (and lists of them) by value, words ignoring case. */
export function sameValue(a: string | undefined, b: string | undefined): boolean {
  const x = (a ?? "").trim(), y = (b ?? "").trim();
  if (x.toLowerCase() === y.toLowerCase()) return true;
  const nums = (s: string) => s.split(",").map((p) => (p.trim() === "" ? NaN : Number(p)));
  const p = nums(x), q = nums(y);
  return p.length === q.length && p.every((v, i) => Number.isFinite(v) && Number.isFinite(q[i]) && Math.abs(v - q[i]) < 0.0015);
}

export function draftOfMc(st: McState): McDraft {
  return {
    settings: { ...st.settings },
    channels: st.channels.map((c) => ({ ...c })),
    lat: st.lat ?? null,
    lon: st.lon ?? null,
    ble_pin: st.ble_pin ?? null,
    admin_password: "",
  };
}

/** The readable name a change list shows for a setting. */
export const labelOf = (k: string) => (k === "radio" ? "Radio settings" : FIELDS.find((f) => f.key === k)?.label ?? k);

const usedChannel = (c: McChannel) => c.name.trim() !== "" || c.secret !== EMPTY_KEY;

/** Only what differs from the radio, ready to send. */
export function planForMc(st: McState, d: McDraft): McPlan {
  const p: McPlan = { settings: {}, channels: [] };
  const ro = new Set(FIELDS.filter((f) => f.readOnly).map((f) => f.key));
  for (const [k, v] of Object.entries(d.settings)) if (!ro.has(k) && !sameValue(st.settings[k], v)) p.settings[k] = v.trim();
  for (const c of d.channels) {
    const was = st.channels.find((b) => b.index === c.index);
    if (!was || was.name !== c.name || was.secret !== c.secret) p.channels.push({ ...c });
  }
  if (st.kind === "companion" && d.lat !== null && d.lon !== null && (d.lat !== st.lat || d.lon !== st.lon)) { p.lat = d.lat; p.lon = d.lon; }
  if (st.kind === "companion" && d.ble_pin !== null && d.ble_pin !== st.ble_pin) p.ble_pin = d.ble_pin;
  if (st.kind !== "companion" && d.admin_password) p.admin_password = d.admin_password;
  return p;
}

/** The plan as a change list, secrets masked. */
export function mcChanges(st: McState, d: McDraft): Change[] {
  const p = planForMc(st, d);
  const out: Change[] = [];
  const secret = new Set(FIELDS.filter((f) => f.secret).map((f) => f.key));
  for (const [k, v] of Object.entries(p.settings)) out.push({ path: labelOf(k), from: secret.has(k) ? "•••" : st.settings[k] ?? "", to: secret.has(k) ? "•••" : v });
  for (const c of p.channels) {
    const was = st.channels.find((b) => b.index === c.index);
    if (!usedChannel(c)) { out.push({ path: `channel ${c.index}`, from: was?.name || "(empty)", to: "(removed)" }); continue; }
    if (was?.name !== c.name) out.push({ path: `channel ${c.index} name`, from: was?.name ?? "", to: c.name });
    if (was?.secret !== c.secret) out.push({ path: `channel ${c.index} key`, from: "•••", to: "•••" });
  }
  if (p.lat !== undefined) out.push({ path: "location", from: `${st.lat ?? "—"}, ${st.lon ?? "—"}`, to: `${p.lat}, ${p.lon}` });
  if (p.ble_pin !== undefined) out.push({ path: "Bluetooth PIN", from: "•••", to: "•••" });
  if (p.admin_password) out.push({ path: "admin password", from: "•••", to: "•••" });
  return out;
}

const b64len = (s: string) => { try { return atob(s.trim()).length; } catch { return -1; } };

/** Problems that stop a write. */
export function checkMc(st: McState, d: McDraft): string[] {
  const out: string[] = [];
  const fields = fieldsFor(st);
  for (const f of fields) {
    const v = d.settings[f.key];
    if (v === undefined || f.readOnly || sameValue(st.settings[f.key], v)) continue;
    if (/[\r\n]/.test(v)) out.push(`${f.label} can't contain line breaks.`);
    if (f.kind === "int" || f.kind === "float") {
      const n = Number(v);
      if (v.trim() === "" || !Number.isFinite(n) || (f.kind === "int" && !Number.isInteger(n))) out.push(`${f.label} must be a ${f.kind === "int" ? "whole " : ""}number.`);
      else if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) out.push(`${f.label} must be from ${f.min} to ${f.max}.`);
    }
    if (f.key === "tx" && st.max_tx && Number(v) > st.max_tx) out.push(`This radio can transmit at most ${st.max_tx} dBm.`);
    if (f.key === "name" && (bytes(v) > LIMITS.name || !v.trim())) out.push(`The name must be 1 to ${LIMITS.name} bytes.`);
    if (f.key === "guest.password" && v.length > LIMITS.password) out.push(`The guest password can be at most ${LIMITS.password} characters.`);
  }
  const r = splitRadio(d.settings.radio);
  if (d.settings.radio !== undefined && !sameValue(st.settings.radio, d.settings.radio)) {
    const f = Number(r.freq), bw = Number(r.bw), sf = Number(r.sf), cr = Number(r.cr);
    if (!(f >= 150 && f <= 2500)) out.push("Frequency must be from 150 to 2500 MHz.");
    if (!(bw >= 7 && bw <= 500)) out.push("Bandwidth must be from 7.8 to 500 kHz.");
    if (!(Number.isInteger(sf) && sf >= 5 && sf <= 12)) out.push("Spreading factor must be 5 to 12.");
    if (!(Number.isInteger(cr) && cr >= 5 && cr <= 8)) out.push("Coding rate must be 5 to 8.");
  }
  const names = new Set<string>();
  for (const c of d.channels) {
    if (!usedChannel(c)) continue;
    if (bytes(c.name) > LIMITS.channelName) out.push(`Channel ${c.index}'s name is longer than ${LIMITS.channelName} bytes.`);
    if (!c.name.trim()) out.push(`Channel ${c.index} needs a name.`);
    if (b64len(c.secret) !== 16) out.push(`Channel ${c.index}'s key must be 128-bit (MeshCore channels use 16-byte keys).`);
    const n = c.name.trim().toLowerCase();
    if (n && names.has(n)) out.push(`Two channels are called "${c.name}".`);
    names.add(n);
  }
  if (d.ble_pin !== null && d.ble_pin !== st.ble_pin && d.ble_pin !== 0 && !(d.ble_pin >= 100000 && d.ble_pin <= 999999)) out.push("The Bluetooth PIN must be six digits, or 0 for a random PIN each time.");
  if (d.admin_password && (d.admin_password.length > LIMITS.password || /\s/.test(d.admin_password))) out.push(`The admin password must be up to ${LIMITS.password} characters with no spaces.`);
  if (d.lat !== null && (d.lat < -90 || d.lat > 90)) out.push("Latitude must be from -90 to 90.");
  if (d.lon !== null && (d.lon < -180 || d.lon > 180)) out.push("Longitude must be from -180 to 180.");
  return out;
}

export const newMcKey = () => randomKey(16);

// ---------- Team kits for MeshCore ----------

export interface McKit {
  kind: "notoryx-forge-mc-kit";
  version: 1;
  name: string;
  namePattern: string;
  radio: string | null;
  hashMode: string | null;
  tx: string | null;
  /** Companion radios: channels from slot 1 up (slot 0 stays Public unless replaced). */
  channels: { name: string; secret: string }[];
  keepPublic: boolean;
  clearOtherSlots: boolean;
}

export function newMcKit(): McKit {
  return { kind: "notoryx-forge-mc-kit", version: 1, name: "Team kit", namePattern: "Tech{n}", radio: null, hashMode: null, tx: null, channels: [{ name: "Team", secret: newMcKey() }], keepPublic: true, clearOtherSlots: true };
}

export const mcMemberName = (k: McKit, n: number) => (k.namePattern.includes("{n}") ? k.namePattern.split("{n}").join(String(n)) : `${k.namePattern}${n}`);

export function mcKitDraft(st: McState, k: McKit, n: number): McDraft {
  const d = draftOfMc(st);
  d.settings.name = mcMemberName(k, n);
  if (k.radio) d.settings.radio = k.radio;
  if (k.hashMode !== null && "path.hash.mode" in st.settings) d.settings["path.hash.mode"] = k.hashMode;
  if (k.tx !== null && "tx" in st.settings) d.settings.tx = k.tx;
  if (st.kind === "companion") {
    const first = k.keepPublic ? 1 : 0;
    const wanted = new Map<number, McChannel>();
    if (k.keepPublic) wanted.set(0, { index: 0, name: "Public", secret: PUBLIC_KEY });
    k.channels.forEach((c, i) => wanted.set(first + i, { index: first + i, name: c.name, secret: c.secret }));
    d.channels = d.channels.map((c) => wanted.get(c.index) ?? (k.clearOtherSlots ? { index: c.index, name: "", secret: EMPTY_KEY } : c));
  }
  return d;
}

export function checkMcKit(k: McKit, nums: number[], maxChannels = 40): string[] {
  const out: string[] = [];
  if (!k.namePattern.trim()) out.push("Give the radios a name pattern, like Tech{n}.");
  for (const n of nums) if (bytes(mcMemberName(k, n)) > LIMITS.name) out.push(`"${mcMemberName(k, n)}" is longer than ${LIMITS.name} bytes.`);
  const dup = nums.filter((n, i) => nums.indexOf(n) !== i);
  if (dup.length) out.push(`Two radios would both be number ${dup[0]}.`);
  if (k.channels.length + (k.keepPublic ? 1 : 0) > maxChannels) out.push(`These radios have ${maxChannels} channel slots.`);
  k.channels.forEach((c, i) => {
    if (!c.name.trim()) out.push(`Channel ${i + 1} needs a name.`);
    if (bytes(c.name) > LIMITS.channelName) out.push(`"${c.name}" is longer than ${LIMITS.channelName} bytes.`);
    if (b64len(c.secret) !== 16) out.push(`"${c.name}" needs a 128-bit key.`);
  });
  if (k.radio) {
    const r = splitRadio(k.radio);
    if (!(Number(r.freq) >= 150 && Number(r.freq) <= 2500 && Number(r.sf) >= 5 && Number(r.sf) <= 12 && Number(r.cr) >= 5 && Number(r.cr) <= 8)) out.push("The kit's radio settings aren't valid.");
  }
  return out;
}

export function parseMcKit(text: string): McKit {
  const v = JSON.parse(text);
  if (!v || typeof v !== "object" || v.kind !== "notoryx-forge-mc-kit") throw new Error("This isn't a NOTORYX Forge MeshCore kit file.");
  if (v.version !== 1) throw new Error("This kit file is from a newer Forge. Update Forge to open it.");
  const base = newMcKit();
  const s = (x: unknown, d: string) => (typeof x === "string" ? x : d);
  const sn = (x: unknown) => (typeof x === "string" ? x : null);
  return {
    ...base,
    name: s(v.name, base.name),
    namePattern: s(v.namePattern, base.namePattern),
    radio: sn(v.radio),
    hashMode: sn(v.hashMode),
    tx: sn(v.tx),
    keepPublic: v.keepPublic !== false,
    clearOtherSlots: v.clearOtherSlots !== false,
    channels: (Array.isArray(v.channels) ? v.channels : []).slice(0, 39).map((c: { name?: unknown; secret?: unknown }) => ({ name: s(c?.name, ""), secret: s(c?.secret, "") })),
  };
}
