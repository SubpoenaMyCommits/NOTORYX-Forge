// Pure editing logic: no UI, no radio. Tested in model.test.ts.
import type { Change, Json, Obj, Plan, RadioState } from "./types";

export const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** A draft starts as an exact copy of what was read from the radio. */
export function draftOf(st: RadioState): Plan {
  return {
    owner: clone(st.owner),
    config: clone(st.config),
    module_config: clone(st.module_config),
    channels: clone(st.channels),
  };
}

export type Where =
  | { area: "owner"; key?: undefined }
  | { area: "config" | "module_config"; key: string }
  | { area: "channel"; key: number };

export function sectionOf(p: Plan, w: Where): Obj {
  if (w.area === "owner") return (p.owner ??= {});
  if (w.area === "channel") return p.channels[w.key];
  return (p[w.area][w.key] ??= {});
}

export function getPath(o: Json, path: string[]): Json {
  let cur: Json = o;
  for (const k of path) {
    if (cur && typeof cur === "object" && !Array.isArray(cur)) cur = (cur as Obj)[k] ?? null;
    else return null;
  }
  return cur;
}

export function setPath(o: Obj, path: string[], v: Json): void {
  let cur: Obj = o;
  path.slice(0, -1).forEach((k) => {
    if (!cur[k] || typeof cur[k] !== "object" || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k] as Obj;
  });
  cur[path[path.length - 1]] = v;
}

function isDefault(v: Json): boolean {
  if (v === null || v === false || v === 0 || v === "" || v === "0") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.values(v).every(isDefault);
  return false;
}

/** Same rules as the Rust side: a missing field equals its default. */
export function diff(path: string, a: Json, b: Json, out: Change[] = []): Change[] {
  const isObj = (x: Json) => x !== null && typeof x === "object" && !Array.isArray(x);
  if (isObj(a) && isObj(b)) {
    const keys = [...new Set([...Object.keys(a as Obj), ...Object.keys(b as Obj)])].sort();
    keys.forEach((k) => diff(`${path}.${k}`, (a as Obj)[k] ?? null, (b as Obj)[k] ?? null, out));
    return out;
  }
  if (JSON.stringify(a) === JSON.stringify(b)) return out;
  if ((a === null && isDefault(b)) || (b === null && isDefault(a))) return out;
  out.push({ path, from: a, to: b });
  return out;
}

export function changes(st: RadioState, d: Plan): Change[] {
  const out: Change[] = [];
  diff("owner", st.owner, d.owner ?? st.owner, out);
  const keys = (a: object, b: object) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  keys(st.config, d.config).forEach((k) => diff(`config.${k}`, st.config[k] ?? null, d.config[k] ?? null, out));
  keys(st.module_config, d.module_config).forEach((k) =>
    diff(`module_config.${k}`, st.module_config[k] ?? null, d.module_config[k] ?? null, out),
  );
  d.channels.forEach((c, i) => diff(`channel[${i}]`, st.channels[i] ?? null, c, out));
  return out;
}

/** Only the sections that changed go to the radio. */
export function planFor(st: RadioState, d: Plan): Plan {
  const same = (a: Json | undefined, b: Json | undefined) => diff("", a ?? null, b ?? null).length === 0;
  const pick = (a: Record<string, Obj>, b: Record<string, Obj>) =>
    Object.fromEntries(Object.entries(b).filter(([k, v]) => !same(a[k], v)));
  return {
    owner: same(st.owner, d.owner ?? null) ? null : d.owner,
    config: pick(st.config, d.config),
    module_config: pick(st.module_config, d.module_config),
    channels: d.channels.filter((c, i) => !same(st.channels[i], c)),
  };
}

/** A new random channel key (base64), as the radio itself would make. */
export function randomKey(bytes: 16 | 32 = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b));
}

export const DEFAULT_KEY = "AQ==";

export function keyKind(psk: string | null | undefined): "open" | "default" | "aes128" | "aes256" | "short" {
  if (!psk) return "open";
  const n = atob(psk).length;
  if (n === 1) return "default";
  if (n === 16) return "aes128";
  if (n === 32) return "aes256";
  return "short";
}

/** UTF-8 byte length, which is what the radio's name limits count. */
export const bytes = (s: string) => new TextEncoder().encode(s).length;

/** Team names: "Tech{n}" -> Tech1, Tech2...; short names default to T1, T2... */
export function teamNames(pattern: string, count: number, shortPattern = ""): { long: string; short: string }[] {
  const sp = shortPattern || pattern.replace(/\{n\}/, "").slice(0, 1).toUpperCase() + "{n}";
  return Array.from({ length: count }, (_, i) => ({
    long: pattern.includes("{n}") ? pattern.replace("{n}", String(i + 1)) : `${pattern}${i + 1}`,
    short: sp.replace("{n}", String(i + 1)).slice(0, 4),
  }));
}

/** US 915 MHz slot frequency for the LongFast-width channel plan (250 kHz). */
export function usSlotMHz(slot: number): string {
  if (!slot) return "from the channel name";
  return `${(902.125 + 0.25 * (slot - 1)).toFixed(3)} MHz`;
}

export function pretty(v: Json): string {
  if (v === null) return "—";
  if (typeof v === "string") return v === "" ? "(empty)" : v;
  if (typeof v === "boolean") return v ? "on" : "off";
  return JSON.stringify(v);
}

/** Paths that hold secrets: shown masked in the review list. */
export const isSecretPath = (p: string) => /psk|private_key|wifi_psk|password|admin_key/.test(p);
