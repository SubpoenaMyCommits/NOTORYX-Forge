// Firmware updates: which pack build belongs to an open radio, and whether it's
// newer than what the radio runs. Pure logic, no UI and no radio. Tested in updates.test.ts.
import type { McState } from "./mc";
import type { FirmwareSystem, FirmwareTarget, Pack, RadioState, Target } from "./types";

/** Numeric parts of a firmware version: "2.7.26.54e0d8d" -> [2, 7, 26], "v1.18.0-81dbae5" -> [1, 18, 0]. */
export function versionNums(v: string): number[] {
  const m = v.trim().replace(/^v/i, "").match(/^(\d+(?:\.\d+)*)/);
  return m ? m[1].split(".").map(Number).slice(0, 3) : [];
}

/** -1 if a is older than b, 0 if the same release, 1 if newer. */
export function compareVersions(a: string, b: string): number {
  const x = versionNums(a), y = versionNums(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

export type UpdateStatus = "update" | "current" | "radio-newer" | "unknown";
/** How Forge puts the firmware on: flash over serial (ESP32) or copy to the board's update drive (nRF52, RP2040). */
export type UpdateHow = "esp" | "uf2";

export interface UpdateMatch {
  system: "meshtastic" | "meshcore";
  target: FirmwareTarget;
  installed: string;
  available: string;
  status: UpdateStatus;
  how: UpdateHow;
}

/** Why a radio has no one-click update, in words for the user. */
export interface NoMatch { reason: string; candidates?: FirmwareTarget[] }

export const isMatch = (m: UpdateMatch | NoMatch): m is UpdateMatch => "target" in m;

export function howFor(t: FirmwareTarget): UpdateHow | null {
  const parts = t.files.map((f) => f.part);
  if (parts.includes("uf2")) return "uf2";
  if (parts.includes("app0") || parts.includes("app")) return "esp";
  return null;
}

function statusOf(installed: string, available: string): UpdateStatus {
  if (!versionNums(installed).length) return "unknown";
  const c = compareVersions(installed, available);
  return c < 0 ? "update" : c === 0 ? "current" : "radio-newer";
}

const systemIn = (pack: Pack | null, s: "meshtastic" | "meshcore"): FirmwareSystem | undefined => pack?.manifest.systems.find((x) => x.system === s);

function result(system: "meshtastic" | "meshcore", t: FirmwareTarget, installed: string, available: string): UpdateMatch | NoMatch {
  const how = howFor(t);
  if (!how) return { reason: `Forge can't update the ${t.name ?? t.board} by itself. Use the board maker's tool.` };
  if (t.board.toLowerCase() === "rak11200") return { reason: "Forge doesn't flash the RAK11200 (it needs its case opened and a boot jumper)." };
  return { system, target: t, installed, available, status: statusOf(installed, available), how };
}

/** Meshtastic radios report the exact build they run (pio_env), so the match is exact. */
export function matchMeshtastic(st: RadioState, pack: Pack | null, remembered?: string | null): UpdateMatch | NoMatch {
  const sys = systemIn(pack, "meshtastic");
  if (!sys) return { reason: "No Meshtastic firmware in Forge's pack." };
  const installed = String(st.metadata.firmware_version ?? "");
  const pio = String(st.my_info.pio_env ?? "");
  let t = pio ? sys.targets.find((x) => x.board === pio) : undefined;
  if (!t && remembered) t = sys.targets.find((x) => x.board === remembered.split("|")[0]);
  if (!t) {
    const model = String(st.metadata.hw_model ?? st.owner.hw_model ?? "");
    const same = sys.targets.filter((x) => x.hw_model_slug && x.hw_model_slug === model);
    if (same.length === 1) t = same[0];
    else if (same.length > 1) return { reason: "More than one firmware build fits this radio. Pick one.", candidates: same };
  }
  if (!t) return { reason: pio ? `Forge's pack has no Meshtastic ${sys.version} build for ${pio}.` : "The radio didn't say which board it is." };
  return result("meshtastic", t, installed, sys.version);
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** The firmware variant a MeshCore radio runs, from its kind and how it's connected. */
export function mcVariant(st: McState, via?: Target | null): string | null {
  if (st.kind === "companion") return via?.kind === "ble" ? "companion_radio_ble" : via?.kind === "tcp" ? "companion_radio_wifi" : "companion_radio_usb";
  if (st.kind === "repeater" || st.kind === "room_server") return st.kind;
  return null;
}

const variantFits = (v: string | undefined, want: string) => !!v && (v === want || v.endsWith(`_${want}`));

/** How well a pack board name fits the board name a MeshCore radio reports. */
export function boardScore(packBoard: string, reported: string): number {
  const b = norm(packBoard), r = norm(reported);
  if (!b || !r) return 0;
  if (b === r) return 3;
  if (b.length >= 4 && (r.includes(b) || b.includes(r))) return 2;
  return 0;
}

/**
 * MeshCore radios report a free-text board name, so a match is only taken
 * without asking when exactly one build fits exactly. `remembered` is the
 * build picked for this radio before ("board|variant").
 */
export function matchMeshCore(st: McState, pack: Pack | null, remembered?: string | null): UpdateMatch | NoMatch {
  const sys = systemIn(pack, "meshcore");
  if (!sys) return { reason: "No MeshCore firmware in Forge's pack." };
  const want = mcVariant(st, st.target);
  if (!want) return { reason: `Forge doesn't update MeshCore ${st.kind} firmware yet.` };
  if (remembered) {
    const [board, variant] = remembered.split("|");
    const t = sys.targets.find((x) => x.board === board && x.variant === variant);
    if (t) return result("meshcore", t, st.firmware, sys.version);
  }
  const fits = sys.targets.filter((t) => variantFits(t.variant, want));
  const scored = fits.map((t) => ({ t, s: boardScore(t.board, st.board) })).filter((x) => x.s > 0);
  const best = Math.max(0, ...scored.map((x) => x.s));
  const top = scored.filter((x) => x.s === best).map((x) => x.t);
  // Only skip the question when nothing else fits as well: a board can have
  // special builds (pocket, tft...) that report the same board name.
  if (best === 3 && top.length === 1) return result("meshcore", top[0], st.firmware, sys.version);
  const candidates = (top.length ? top : fits).sort((a, b) => a.board.localeCompare(b.board) || (a.variant ?? "").localeCompare(b.variant ?? ""));
  return { reason: `Pick the firmware build for this ${st.board || "radio"} once; Forge remembers it.`, candidates };
}

/** Where the build picked for a radio is remembered ("board|variant"). */
export const rememberKey = (system: string, nodeId: string) => `forge.build.${system}.${nodeId}`;
export function remembered(system: string, nodeId: string): string | null {
  try { return localStorage.getItem(rememberKey(system, nodeId)); } catch { return null; }
}
export function remember(system: string, nodeId: string, t: FirmwareTarget) {
  try { localStorage.setItem(rememberKey(system, nodeId), `${t.board}|${t.variant ?? ""}`); } catch { /* private window */ }
}

/** What latest.json says about the newest pack. */
export interface Latest {
  format: number;
  pack_id: string;
  created: string;
  systems: { system: string; version: string; channel?: string }[];
  url: string;
  size: number;
  sha256: string;
}

/** Systems whose firmware in `latest` is newer than in the pack Forge has (empty when nothing is new). */
export function newerFirmware(latest: Latest, pack: Pack | null): { system: string; version: string; have?: string }[] {
  return latest.systems
    .map((s) => ({ ...s, have: systemIn(pack, s.system as "meshtastic" | "meshcore")?.version }))
    // A different build of the same release (another commit hash) counts as new too.
    .filter((s) => !s.have || compareVersions(s.version, s.have) > 0 || (compareVersions(s.version, s.have) === 0 && s.version !== s.have))
    .map(({ system, version, have }) => ({ system, version, have }));
}
