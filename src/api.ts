// Talks to the Rust side inside the app. In a plain browser (design work,
// screenshots) it runs a demo radio instead, clearly marked as a demo.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  BleRadio, Change, EspMode, EspPlan, EspProgress, EspResult, FirmwareTarget, LogLine, Obj, Pack, Plan, PortInfo, RadioState, Schema, SnapshotEntry, Target, Uf2Drive, WriteResult,
} from "./types";
import * as demo from "./demo/demo";
import type { McPlan, McState, McWriteResult } from "./mc";
import type { Latest } from "./updates";
import type { ChannelSet } from "./share";

export interface UpdateStarted { method: "esp" | "uf2" | "needs_reset"; port: string }
export interface PackDownload { done: number; total: number; stage: "downloading" | "checking" | "done" }

export const inApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const api = {
  schema: (): Promise<Schema> => (inApp ? invoke("schema") : demo.schema()),
  listPorts: (): Promise<PortInfo[]> => (inApp ? invoke("list_ports") : demo.listPorts()),
  connect: (target: Target): Promise<{ id: string; state: RadioState }> =>
    inApp ? invoke("connect", { target }) : demo.connect(target),
  read: (id: string): Promise<RadioState> => (inApp ? invoke("read", { id }) : demo.read(id)),
  changes: (id: string, plan: Plan): Promise<Change[]> => (inApp ? invoke("changes", { id, plan }) : demo.changes(id, plan)),
  write: (id: string, plan: Plan): Promise<WriteResult> => (inApp ? invoke("write", { id, plan }) : demo.write(id, plan)),
  disconnect: (id: string): Promise<void> => (inApp ? invoke("disconnect", { id }) : demo.disconnect(id)),
  /** Read another radio over the mesh, through the radio on the cable (`via`). */
  remoteOpen: (via: string, node: string): Promise<{ id: string; state: RadioState }> => (inApp ? invoke("remote_open", { via, node }) : demo.remoteOpen(via, node)),
  publicKey: (id: string): Promise<string | null> => (inApp ? invoke("public_key", { id }) : demo.publicKey(id)),
  snapshots: (nodeId?: string): Promise<SnapshotEntry[]> =>
    inApp ? invoke("snapshot_list", { nodeId: nodeId ?? null }) : demo.snapshots(),
  loadSnapshot: (file: string): Promise<{ label: string; state: RadioState }> =>
    inApp ? invoke("snapshot_load", { file }) : demo.loadSnapshot(file),
  mcLoadSnapshot: (file: string): Promise<{ label: string; meshcore: McState }> =>
    inApp ? invoke("mc_snapshot_load", { file }) : demo.mcLoadSnapshot(file),
  firmwarePacks: (): Promise<Pack[]> => (inApp ? invoke("firmware_packs") : demo.firmwarePacks()),
  importFirmware: (zip: string): Promise<string> => (inApp ? invoke("firmware_import", { zip }) : Promise.reject("Import works in the app")),
  uf2Drives: (): Promise<Uf2Drive[]> => (inApp ? invoke("uf2_drives") : Promise.resolve([])),
  flashUf2: (packRoot: string, file: string, sha256: string, drive: string): Promise<void> =>
    inApp ? invoke("flash_uf2", { packRoot, file, sha256, drive }) : Promise.reject("Flashing works in the app"),
  espPlan: (system: string, target: FirmwareTarget, platform: string, mode: EspMode): Promise<EspPlan> =>
    inApp ? invoke("esp_plan", { system, target, platform, mode }) : demo.espPlan(system, target, platform, mode),
  espIdentify: (port: string): Promise<EspResult> => (inApp ? invoke("esp_identify", { port }) : demo.espIdentify(port)),
  espFlash: (packRoot: string, port: string, system: string, target: FirmwareTarget, platform: string, mode: EspMode): Promise<EspResult> =>
    inApp ? invoke("esp_flash", { packRoot, port, system, target, platform, mode }) : demo.espFlash(mode),
  bleScan: (secs = 5): Promise<BleRadio[]> => (inApp ? invoke("ble_scan", { secs }) : demo.bleScan()),
  mcConnect: (target: Target): Promise<{ id: string; state: McState }> => (inApp ? invoke("mc_connect", { target }) : demo.mcConnect(target)),
  mcRead: (id: string): Promise<McState> => (inApp ? invoke("mc_read", { id }) : demo.mcRead(id)),
  mcChanges: (id: string, plan: McPlan): Promise<Change[]> => (inApp ? invoke("mc_changes", { id, plan }) : Promise.resolve([])),
  mcWrite: (id: string, plan: McPlan): Promise<McWriteResult> => (inApp ? invoke("mc_write", { id, plan }) : demo.mcWrite(id, plan)),
  mcDisconnect: (id: string): Promise<void> => (inApp ? invoke("mc_disconnect", { id }) : demo.mcDisconnect(id)),
  channelUrl: (channels: Obj[], lora: Obj | null): Promise<string> => (inApp ? invoke("channel_url", { channels, lora }) : Promise.resolve("https://meshtastic.org/e/#CgMSAQESBggBQANIAQ")),
  parseChannelUrl: (text: string): Promise<ChannelSet> => (inApp ? invoke("parse_channel_url", { text }) : Promise.reject("Reading channel links works in the app")),
  exportLoad: (path: string): Promise<string> => (inApp ? invoke("export_load", { path }) : Promise.reject("Opening templates works in the app")),
  exportSave: (path: string, text: string): Promise<void> => (inApp ? invoke("export_save", { path, text }) : Promise.reject("Saving files works in the app")),
  kitSave: (path: string, text: string): Promise<void> => (inApp ? invoke("kit_save", { path, text }) : Promise.reject("Saving kits works in the app")),
  firmwareLatest: (): Promise<Latest> => (inApp ? invoke("firmware_latest") : demo.firmwareLatest()),
  firmwareDownload: (latest: Latest): Promise<string> => (inApp ? invoke("firmware_download", { latest }) : demo.firmwareDownload(latest)),
  firmwareUpdate: (id: string, system: string, packRoot: string, board: string, variant: string | null): Promise<UpdateStarted> =>
    inApp ? invoke("firmware_update", { id, system, packRoot, board, variant }) : demo.firmwareUpdate(id, system, board),
  kitLoad: (path: string): Promise<string> => (inApp ? invoke("kit_load", { path }) : Promise.reject("Opening kits works in the app")),
};

/** Ask where to save a kit file. */
export async function pickKitSave(name: string): Promise<string | null> {
  if (!inApp) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const r = await save({ defaultPath: `${name.replace(/[^\w .-]+/g, "").trim() || "Team kit"}.forgekit`, filters: [{ name: "Forge kit", extensions: ["forgekit"] }] });
  return r ?? null;
}

/** Ask which kit file to open. */
export async function pickKitOpen(): Promise<string | null> {
  if (!inApp) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, filters: [{ name: "Forge kit", extensions: ["forgekit"] }] });
  return typeof r === "string" ? r : null;
}

export function onLog(fn: (l: LogLine) => void): () => void {
  if (inApp) {
    let un: (() => void) | undefined;
    listen<LogLine>("forge-log", (e) => fn(e.payload)).then((u) => (un = u));
    return () => un?.();
  }
  return demo.onLog(fn);
}

export function onFlash(fn: (p: EspProgress) => void): () => void {
  if (inApp) {
    let un: (() => void) | undefined;
    listen<EspProgress>("forge-flash", (e) => fn(e.payload)).then((u) => (un = u));
    return () => un?.();
  }
  return demo.onFlash(fn);
}

export function onPackDownload(fn: (p: PackDownload) => void): () => void {
  if (inApp) {
    let un: (() => void) | undefined;
    listen<PackDownload>("forge-pack-download", (e) => fn(e.payload)).then((u) => (un = u));
    return () => un?.();
  }
  return demo.onPackDownload(fn);
}

export async function pickFile(): Promise<string | null> {
  if (!inApp) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, filters: [{ name: "Firmware pack", extensions: ["zip"] }] });
  return typeof r === "string" ? r : null;
}

/** Ask where to save an exported file (fleet list, radio cards, template). */
export async function pickExport(name: string, ext: "csv" | "html" | "json" | "forgetemplate", what: string): Promise<string | null> {
  if (!inApp) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const r = await save({ defaultPath: `${name.replace(/[^\w .-]+/g, "").trim() || "NOTORYX Forge"}.${ext}`, filters: [{ name: what, extensions: [ext] }] });
  return typeof r === "string" ? r : null;
}

/** Ask for a settings template to open. */
export async function pickTemplate(): Promise<string | null> {
  if (!inApp) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, filters: [{ name: "Forge template", extensions: ["forgetemplate"] }] });
  return typeof r === "string" ? r : null;
}
