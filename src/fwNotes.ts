// Firmware notes: known problems with specific official builds that people
// should hear about before they flash. Pure logic, tested in fwNotes.test.ts.
import type { FirmwareTarget } from "./types";

/**
 * MeshCore boards whose official builds had nRF52 power management switched on
 * (the NRF52_POWER_MANAGEMENT build flag) up to v1.17.1. From v1.18.0 the
 * official builds leave it off, so a battery or solar node that runs flat can
 * stay stuck until someone resets it by hand. Names match the pack's `board`.
 */
const MC_NRF52_POWER_BOARDS = new Set([
  "gat562_30s_mesh_kit",
  "gat562_mesh_evb_pro",
  "gat562_mesh_tracker_pro",
  "gat562_mesh_watch13",
  "heltec_meshpocket_v2",
  "heltec_t096",
  "heltec_t1",
  "heltec_t114",
  "heltec_tower_v2",
  "r1neo",
  "rak_3401",
  "rak_4631",
  "sensecap_solar",
  "xiao_nrf52",
]);

/** Roles that usually sit unattended on a battery or solar panel. */
const UNATTENDED_ROLES = new Set(["repeater", "room_server", "sensor"]);

/** Splits "1.18.0" or "v1.18.0-81dbae5" into numbers; null when it isn't a version. */
export function versionParts(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** Whether version `v` is `min` or newer. Unknown versions count as not. */
export function atLeast(v: string, min: string): boolean {
  const a = versionParts(v);
  const b = versionParts(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

export const MC_NRF52_POWER_NOTE =
  "MeshCore 1.18.0 and newer ship with the nRF52 low-battery protection switched off. " +
  "If a battery or solar repeater on this board runs flat, it may not start again by itself when the battery recharges, " +
  "and someone has to reset it by hand. Fine for a node on mains or USB power. For an unattended solar or battery site, " +
  "keep it on 1.17.1 until MeshCore switches the protection back on.";

/** The low-battery warning for one MeshCore target, or null when it doesn't apply. */
export function meshcorePowerNote(version: string, t: Pick<FirmwareTarget, "board" | "role">): string | null {
  if (!atLeast(version, "1.18.0")) return null;
  if (!UNATTENDED_ROLES.has((t.role ?? "").toLowerCase())) return null;
  return MC_NRF52_POWER_BOARDS.has(t.board.toLowerCase()) ? MC_NRF52_POWER_NOTE : null;
}
