// Team kits: one set of names, channels and keys, applied to many radios.
// Pure logic, no UI and no radio. Tested in kit.test.ts.
import { bytes, clone, draftOf, keyKind, planFor, randomKey } from "./model";
import type { Json, Obj, Plan, RadioState } from "./types";

export interface KitChannel {
  name: string;
  psk: string;
  /** How precisely position is shared on this channel (Meshtastic bits, 0 = never). */
  position_precision?: number | null;
}

export interface Kit {
  kind: "notoryx-forge-kit";
  version: 1;
  name: string;
  /** Long-name pattern; {n} is the radio's number. "Tech{n}" -> Tech1, Tech2... */
  namePattern: string;
  /** Short-name pattern, at most 4 bytes once filled in. "T{n}" -> T1, T2... */
  shortPattern: string;
  /** Radio settings every member shares. null leaves the radio's own value alone. */
  region: string | null;
  modemPreset: string | null;
  channelNum: number | null;
  hopLimit: number | null;
  role: string | null;
  /** Slot 0 is primary; the rest are secondary. */
  channels: KitChannel[];
  /** Turn off every slot the kit doesn't use, so no old channel lingers. */
  clearOtherSlots: boolean;
}

export const LIMITS = { longName: 39, shortName: 4, channelName: 11, slots: 8 };

export function newKit(): Kit {
  return {
    kind: "notoryx-forge-kit",
    version: 1,
    name: "Team kit",
    namePattern: "Tech{n}",
    shortPattern: "T{n}",
    region: null,
    modemPreset: null,
    channelNum: null,
    hopLimit: null,
    role: null,
    channels: [{ name: "Team", psk: randomKey(32), position_precision: 32 }],
    clearOtherSlots: true,
  };
}

const fill = (pattern: string, n: number) => (pattern.includes("{n}") ? pattern.split("{n}").join(String(n)) : `${pattern}${n}`);

export function memberNames(kit: Kit, n: number): { long: string; short: string } {
  return { long: fill(kit.namePattern, n), short: fill(kit.shortPattern || "T{n}", n) };
}

export interface KitProblem { where: string; msg: string }

/** Everything wrong with a kit, for numbers 1..count. Empty means it can be written. */
export function checkKit(kit: Kit, numbers: number[]): KitProblem[] {
  const out: KitProblem[] = [];
  if (!kit.namePattern.trim()) out.push({ where: "Names", msg: "Give the radios a name pattern, like Tech{n}." });
  for (const n of numbers) {
    const { long, short } = memberNames(kit, n);
    if (bytes(long) > LIMITS.longName) out.push({ where: `Radio ${n}`, msg: `"${long}" is longer than ${LIMITS.longName} bytes.` });
    if (bytes(short) > LIMITS.shortName) out.push({ where: `Radio ${n}`, msg: `Short name "${short}" is longer than ${LIMITS.shortName} bytes.` });
  }
  const dup = numbers.filter((n, i) => numbers.indexOf(n) !== i);
  if (dup.length) out.push({ where: "Numbers", msg: `Two radios would both be number ${dup[0]}.` });
  if (!kit.channels.length) out.push({ where: "Channels", msg: "A kit needs at least one channel." });
  if (kit.channels.length > LIMITS.slots) out.push({ where: "Channels", msg: `Radios have ${LIMITS.slots} channel slots.` });
  kit.channels.forEach((c, i) => {
    if (bytes(c.name) > LIMITS.channelName) out.push({ where: `Channel ${i}`, msg: `"${c.name}" is longer than ${LIMITS.channelName} bytes.` });
    let kind: string;
    try { kind = keyKind(c.psk); } catch { kind = "bad"; }
    if (kind === "short" || kind === "bad") out.push({ where: `Channel ${i}`, msg: "The key isn't a valid 128- or 256-bit key." });
    if (i > 0 && !c.name.trim()) out.push({ where: `Channel ${i}`, msg: "Secondary channels need a name." });
  });
  const names = kit.channels.map((c) => c.name.trim().toLowerCase()).filter(Boolean);
  if (new Set(names).size !== names.length) out.push({ where: "Channels", msg: "Two channels have the same name." });
  return out;
}

/** The draft for one member: the radio's own settings with the kit laid over them. */
export function kitDraft(st: RadioState, kit: Kit, n: number): Plan {
  const d = draftOf(st);
  const { long, short } = memberNames(kit, n);
  d.owner = { ...(d.owner ?? {}), long_name: long, short_name: short };
  // Licensed (ham) mode turns encryption off, which would defeat the kit's keys.
  if (d.owner.is_licensed) d.owner.is_licensed = false;

  const lora: Obj = { ...(d.config.lora ?? {}) };
  if (kit.region) lora.region = kit.region;
  if (kit.modemPreset) { lora.modem_preset = kit.modemPreset; lora.use_preset = true; }
  if (kit.channelNum !== null) lora.channel_num = kit.channelNum;
  if (kit.hopLimit !== null) lora.hop_limit = kit.hopLimit;
  d.config.lora = lora;
  if (kit.role) d.config.device = { ...(d.config.device ?? {}), role: kit.role };

  const slots = Math.max(d.channels.length, LIMITS.slots);
  const byIndex = new Map<number, Obj>(d.channels.map((c) => [Number(c.index ?? 0), c]));
  const channels: Obj[] = [];
  for (let i = 0; i < slots; i++) {
    const was = byIndex.get(i) ?? { index: i, role: "DISABLED", settings: {} };
    const k = kit.channels[i];
    if (k) {
      // Team channels stay off MQTT: a private kit's traffic never leaves the radios.
      const settings: Obj = { ...((was.settings as Obj) ?? {}), name: k.name, psk: k.psk, uplink_enabled: false, downlink_enabled: false };
      if (k.position_precision !== undefined && k.position_precision !== null) {
        settings.module_settings = { ...((settings.module_settings as Obj) ?? {}), position_precision: k.position_precision };
      }
      channels.push({ ...was, index: i, role: i === 0 ? "PRIMARY" : "SECONDARY", settings });
    } else if (kit.clearOtherSlots && i > 0) {
      channels.push({ ...was, index: i, role: "DISABLED", settings: { ...((was.settings as Obj) ?? {}), name: "", psk: "" } });
    } else {
      channels.push(clone(was));
    }
  }
  d.channels = channels;
  return d;
}

/** Only what has to change on this radio. */
export const kitPlan = (st: RadioState, kit: Kit, n: number): Plan => planFor(st, kitDraft(st, kit, n));

/** A kit file holds channel keys: parse it carefully and refuse anything odd. */
export function parseKit(text: string): Kit {
  const v = JSON.parse(text) as Json;
  if (!v || typeof v !== "object" || Array.isArray(v) || (v as Obj).kind !== "notoryx-forge-kit") {
    throw new Error("This isn't a NOTORYX Forge kit file.");
  }
  const o = v as Obj;
  if (o.version !== 1) throw new Error("This kit file is from a newer Forge. Update Forge to open it.");
  const base = newKit();
  const str = (x: Json, d: string) => (typeof x === "string" ? x : d);
  const numOrNull = (x: Json) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const chans = Array.isArray(o.channels) ? o.channels : [];
  return {
    ...base,
    name: str(o.name, base.name),
    namePattern: str(o.namePattern, base.namePattern),
    shortPattern: str(o.shortPattern, base.shortPattern),
    region: typeof o.region === "string" ? o.region : null,
    modemPreset: typeof o.modemPreset === "string" ? o.modemPreset : null,
    channelNum: numOrNull(o.channelNum),
    hopLimit: numOrNull(o.hopLimit),
    role: typeof o.role === "string" ? o.role : null,
    clearOtherSlots: o.clearOtherSlots !== false,
    channels: chans.slice(0, LIMITS.slots).map((c) => {
      const co = (c ?? {}) as Obj;
      return { name: str(co.name, ""), psk: str(co.psk, ""), position_precision: numOrNull(co.position_precision ?? null) };
    }),
  };
}

export const kitText = (kit: Kit) => JSON.stringify(kit, null, 2);
