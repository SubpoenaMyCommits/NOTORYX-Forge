// Restore a radio from one of its snapshots, or copy one radio's settings onto
// another. Both only make a draft: nothing is written until the user reviews it.
// Pure logic, no UI and no radio. Tested in clone.test.ts.
import { clone, draftOf } from "./model";
import { draftOfMc, type McDraft, type McState } from "./mc";
import type { Plan, RadioState } from "./types";

/**
 * Meshtastic settings that belong to one radio and never travel in a copy:
 * its keys (security), Wi-Fi network and password (network, unless asked),
 * and its Bluetooth pairing. Its name (owner) stays too.
 */
export const KEEP_SECTIONS = ["security", "network", "bluetooth"];

/** MeshCore settings that stay with the radio: its name and contact info. Location and PIN stay too. */
export const MC_KEEP = ["name", "owner.info", "lat", "lon"];

export interface CloneOptions {
  /** Copy the Wi-Fi network and password too (Meshtastic). */
  wifi?: boolean;
}

/**
 * `target`'s own settings with `source`'s laid over them, minus what belongs
 * to the target alone. Only sections and channel slots the target has are used,
 * so a newer source firmware can't add settings the target doesn't know.
 */
export function cloneDraft(source: RadioState, target: RadioState, o: CloneOptions = {}): Plan {
  const d = draftOf(target);
  const keep = KEEP_SECTIONS.filter((s) => !(o.wifi && s === "network"));
  for (const [k, v] of Object.entries(source.config)) {
    if (k in target.config && !keep.includes(k)) d.config[k] = clone(v);
  }
  for (const [k, v] of Object.entries(source.module_config)) {
    if (k in target.module_config) d.module_config[k] = clone(v);
  }
  d.channels = target.channels.map((was, i) => {
    const src = source.channels.find((c) => Number(c.index ?? 0) === Number(was.index ?? i));
    return src ? { ...clone(src), index: was.index ?? i } : clone(was);
  });
  return d;
}

/** The draft that puts a radio back to a snapshot of itself: everything, including its own keys. */
export function restoreDraft(snapshot: RadioState, current: RadioState): Plan {
  if (snapshot.node_id !== current.node_id) throw new Error("That snapshot is of another radio. Use Copy instead.");
  const d = draftOf(current);
  d.owner = clone(snapshot.owner);
  for (const [k, v] of Object.entries(snapshot.config)) if (k in current.config) d.config[k] = clone(v);
  for (const [k, v] of Object.entries(snapshot.module_config)) if (k in current.module_config) d.module_config[k] = clone(v);
  d.channels = current.channels.map((was, i) => clone(snapshot.channels.find((c) => Number(c.index ?? 0) === Number(was.index ?? i)) ?? was));
  return d;
}

/** Why `source` can't be copied onto `target`, or null when it can (MeshCore). */
export function mcCloneProblem(source: McState, target: McState): string | null {
  if (source.kind !== target.kind) return `A ${source.kind.replace("_", " ")} can't be copied onto a ${target.kind.replace("_", " ")}; their settings differ.`;
  return null;
}

/** MeshCore copy: settings and channels the target has, minus its name, info, location and PIN. */
export function cloneDraftMc(source: McState, target: McState): McDraft {
  const problem = mcCloneProblem(source, target);
  if (problem) throw new Error(problem);
  const d = draftOfMc(target);
  for (const [k, v] of Object.entries(source.settings)) {
    if (k in target.settings && !MC_KEEP.includes(k)) d.settings[k] = v;
  }
  d.channels = target.channels.map((was) => ({ ...(source.channels.find((c) => c.index === was.index) ?? was), index: was.index }));
  return d;
}

/** MeshCore restore: everything the radio still has, back as it was in the snapshot. */
export function restoreDraftMc(snapshot: McState, current: McState): McDraft {
  if (snapshot.node_id !== current.node_id) throw new Error("That snapshot is of another radio. Use Copy instead.");
  const d = draftOfMc(current);
  for (const [k, v] of Object.entries(snapshot.settings)) if (k in current.settings) d.settings[k] = v;
  d.channels = current.channels.map((was) => ({ ...(snapshot.channels.find((c) => c.index === was.index) ?? was) }));
  d.lat = snapshot.lat ?? d.lat;
  d.lon = snapshot.lon ?? d.lon;
  d.ble_pin = snapshot.ble_pin ?? d.ble_pin;
  return d;
}
