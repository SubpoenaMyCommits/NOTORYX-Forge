// Fleet: every radio Forge has read, built from the snapshots on this computer.
// Pure logic, tested in fleet.test.ts.
import type { Change, Json, RadioState, SnapshotEntry } from "./types";
import { changes, draftOf } from "./model";
import { draftOfMc, mcChanges, type McState } from "./mc";
import { compareVersions } from "./updates";

export type System = "meshtastic" | "meshcore";

export interface FleetRow {
  key: string;
  system: System;
  nodeId: string;
  name: string;
  /** The newest snapshot: what the radio was last set to. */
  latest: SnapshotEntry;
  firstSeen: string;
  reads: number;
}

const norm = (n: string) => n.replace(/^!/, "").toLowerCase();
export const fleetKey = (system: System, nodeId: string) => `${system}:${norm(nodeId)}`;

/** One row per radio, newest read first. */
export function buildFleet(entries: SnapshotEntry[]): FleetRow[] {
  const rows = new Map<string, FleetRow>();
  for (const e of entries) {
    const system = (e.system ?? "meshtastic") as System;
    const key = fleetKey(system, e.node_id);
    const r = rows.get(key);
    if (!r) {
      rows.set(key, { key, system, nodeId: e.node_id, name: e.name, latest: e, firstSeen: e.read_at, reads: 1 });
      continue;
    }
    r.reads++;
    if (e.read_at > r.latest.read_at) { r.latest = e; if (e.name) r.name = e.name; }
    if (e.read_at < r.firstSeen) r.firstSeen = e.read_at;
    if (!r.name && e.name) r.name = e.name;
  }
  return [...rows.values()].sort((a, b) => b.latest.read_at.localeCompare(a.latest.read_at));
}

/** What a radio's newest snapshot says about it. */
export interface Details { firmware: string; hardware: string; role: string; region: string }

export function detailsMt(st: RadioState): Details {
  const s = (v: Json | undefined) => (v == null ? "" : String(v));
  return {
    firmware: s(st.metadata?.firmware_version),
    hardware: s(st.metadata?.hw_model ?? st.owner?.hw_model).replace(/_/g, " "),
    role: s(st.config?.device?.role || "CLIENT").replace(/_/g, " ").toLowerCase(),
    region: s(st.config?.lora?.region),
  };
}

export function detailsMc(st: McState): Details {
  return { firmware: st.firmware, hardware: st.board, role: st.kind.replace(/_/g, " "), region: st.settings.radio ?? "" };
}

/** Whether the firmware pack has something newer than this radio runs. */
export function updateDue(radioFw: string, packVersion: string | undefined): boolean {
  if (!radioFw || !packVersion) return false;
  return compareVersions(packVersion, radioFw.replace(/^v/, "")) > 0;
}

/** Every setting that differs between two Meshtastic radios (A's value → B's). */
export const compareMt = (a: RadioState, b: RadioState): Change[] => changes(a, draftOf(b));
/** Every setting that differs between two MeshCore radios (A's value → B's). */
export const compareMc = (a: McState, b: McState): Change[] => mcChanges(a, draftOfMc(b));

/** Your own notes on each radio (who has it, where it lives), kept on this computer. */
export interface Note { owner: string; place: string; notes: string }
const NOTES_KEY = "forge.fleetNotes";
export function loadNotes(): Record<string, Note> {
  try { return JSON.parse(localStorage.getItem(NOTES_KEY) ?? "{}"); } catch { return {}; }
}
export function saveNotes(n: Record<string, Note>) {
  try { localStorage.setItem(NOTES_KEY, JSON.stringify(n)); } catch { /* private window */ }
}

/**
 * One CSV cell. Quotes when needed, and stops a spreadsheet from running a
 * cell that starts like a formula (a radio name like "=HYPERLINK(...)").
 */
export function csvCell(v: string | number): string {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function fleetCsv(rows: { row: FleetRow; d?: Details; note?: Note; due?: boolean }[]): string {
  const head = ["Name", "System", "Node", "Hardware", "Firmware", "Update available", "Role", "Region or radio", "Last read", "First read", "Reads", "Owner", "Place", "Notes"];
  const lines = rows.map(({ row, d, note, due }) => [
    row.name, row.system === "meshcore" ? "MeshCore" : "Meshtastic", row.nodeId, d?.hardware ?? "", d?.firmware ?? "", due ? "yes" : "no",
    d?.role ?? "", d?.region ?? "", row.latest.read_at, row.firstSeen, row.reads, note?.owner ?? "", note?.place ?? "", note?.notes ?? "",
  ].map(csvCell).join(","));
  return [head.join(","), ...lines].join("\r\n") + "\r\n";
}
