// Demo radio for the browser preview. Example data only; nothing talks to hardware.
import type { EspMode, EspPlan, EspProgress, EspResult, FirmwareTarget, Json, LogLine, Obj, Pack, Plan, PortInfo, RadioState, Schema, Target, WriteResult } from "../types";
import { changes as diffChanges, clone } from "../model";
import schemaJson from "./schema.json";

const SCHEMA = schemaJson as unknown as Schema;
const listeners = new Set<(l: LogLine) => void>();
const radios = new Map<string, RadioState>();
/** Radios that are restarting after a demo update, kept so they come back with the same settings. */
const restarting = new Map<string, RadioState>();
let demoMt = "2.7.26.54e0d8d";
let demoMc = "1.18.0";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toTimeString().slice(0, 8);
const log = (radio: string, level: string, msg: string) => listeners.forEach((f) => f({ radio, level, msg, at: now() }));

function defaults(msg: string, depth = 0): Obj {
  const o: Obj = {};
  for (const f of SCHEMA.messages[msg] ?? []) {
    let v: Json;
    if (f.repeated) v = [];
    else if (f.kind === "bool") v = false;
    else if (f.kind === "string" || f.kind === "bytes") v = "";
    else if (f.kind === "int64") v = "0";
    else if (f.kind === "enum") v = f.options?.[0] ?? "";
    else if (f.kind === "message") v = depth < 3 && f.message ? defaults(f.message, depth + 1) : {};
    else v = 0;
    o[f.name] = v;
  }
  return o;
}

function sample(label: string, n: number): RadioState {
  const config: Record<string, Obj> = {};
  const module_config: Record<string, Obj> = {};
  for (const [key, msg] of Object.entries(SCHEMA.sections)) {
    const [area, name] = key.split(".");
    if (area === "config" && name !== "sessionkey") config[name] = defaults(msg);
    if (area === "module_config") module_config[name] = defaults(msg);
  }
  Object.assign(config.lora, { use_preset: true, modem_preset: "LONG_FAST", region: "US", hop_limit: 7, tx_enabled: true, tx_power: 30, channel_num: 20 });
  Object.assign(config.device, { role: "CLIENT", node_info_broadcast_secs: 10800 });
  Object.assign(config.position, { position_broadcast_secs: 900, gps_mode: "ENABLED" });
  Object.assign(config.bluetooth, { enabled: true, mode: "RANDOM_PIN" });
  Object.assign(config.security, { private_key: btoa("example-private-key-not-real!!!!"), public_key: btoa("example-public-key-not-real!!!!!") });
  const ch = (index: number, role: string, name: string, psk: string) => ({
    index, role, settings: { ...defaults("ChannelSettings"), name, psk, module_settings: { position_precision: 32, is_muted: false } },
  });
  return {
    node_num: 0xa1b2c3d4 + n,
    node_id: `!${(0xa1b2c3d4 + n).toString(16)}`,
    target: { kind: "serial", port: label },
    read_at: new Date().toISOString(),
    my_info: { my_node_num: 0xa1b2c3d4 + n, reboot_count: 12, min_app_version: 30200, pio_env: "rak4631" },
    metadata: { firmware_version: "2.7.24.1a2b3c4", hw_model: "RAK4631", hasBluetooth: true, role: "CLIENT" },
    owner: { id: `!a1b2c3d${4 + n}`, long_name: n ? `Radio ${n + 1}` : "Base Camp 1", short_name: n ? `R${n + 1}` : "BC1", hw_model: "RAK4631", is_licensed: false, role: "CLIENT", public_key: btoa("example-public-key-not-real!!!!!") },
    config,
    module_config,
    channels: [
      ch(0, "PRIMARY", "", "AQ=="),
      ch(1, "SECONDARY", "Trail", btoa("example-trail-key-not-real-32by!")),
      ...[2, 3, 4, 5, 6, 7].map((i) => ch(i, "DISABLED", "", "")),
    ],
  };
}

export const schema = async () => SCHEMA;
export const listPorts = async (): Promise<PortInfo[]> => [
  { port: "/dev/cu.usbmodem1101", label: "WisCore RAK4631 Board (demo)", vid: 0x239a, pid: 0x8029, likely_radio: true },
  { port: "/dev/cu.usbserial-0001", label: "CP2102 USB to UART (demo)", vid: 0x10c4, pid: 0xea60, likely_radio: true },
];

export async function connect(t: Target) {
  const id = t.kind === "serial" ? t.port : t.kind === "ble" ? t.name : `${t.host}:${t.port ?? 4403}`;
  log(id, "link", `Opening ${id} (demo radio, example data)`);
  await wait(500);
  const st = restarting.get(id) ?? sample(id, radios.size);
  restarting.delete(id);
  radios.set(id, st);
  log(id, "read", "33 settings sections, 8 channel slots, owner — 0.6 s");
  return { id, state: clone(st) };
}
export const read = async (id: string) => {
  await wait(300);
  log(id, "read", "Read again — demo radio");
  return clone(radios.get(id)!);
};
export const changes = async (id: string, plan: Plan) => {
  const st = radios.get(id)!;
  const full = { owner: plan.owner ?? st.owner, config: { ...st.config, ...plan.config }, module_config: { ...st.module_config, ...plan.module_config }, channels: st.channels.map((c, i) => plan.channels.find((p) => p.index === i) ?? c) };
  return diffChanges(st, full);
};
export async function write(id: string, plan: Plan): Promise<WriteResult> {
  const st = radios.get(id)!;
  const ch = await changes(id, plan);
  log(id, "write", `Begin edit · ${ch.length} change(s)`);
  await wait(400);
  if (plan.owner) st.owner = clone(plan.owner);
  Object.assign(st.config, clone(plan.config));
  Object.assign(st.module_config, clone(plan.module_config));
  plan.channels.forEach((c) => (st.channels[c.index as number] = clone(c)));
  log(id, "write", "Committed. The radio may restart to apply the changes.");
  await wait(700);
  log(id, "verify", `Read back ${ch.length} of ${ch.length} changes — matches`);
  return { written: ch.length, acked: ch.length + 2, verified: true, mismatches: [], after: clone(st) };
}
export const disconnect = async (id: string) => { if (!id.includes(" via ")) radios.delete(id); };
export async function remoteOpen(via: string, node: string) {
  const hex = node.trim().replace(/^!/, "").toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(hex)) throw new Error(`"${node.trim()}" isn't a node id. It looks like !1a2b3c4d.`);
  const id = `!${hex} via ${via}`;
  log(id, "link", `Asking !${hex} for its settings over the mesh (demo radio, example data)`);
  await wait(1200);
  const st = sample(id, radios.size);
  st.node_id = `!${hex}`; st.node_num = parseInt(hex, 16); st.via = radios.get(via)?.node_id ?? via;
  st.owner = { ...st.owner, long_name: "Hilltop relay (demo)", short_name: "HILL" };
  st.config.device = { ...st.config.device, role: "ROUTER" };
  radios.set(id, st);
  log(id, "read", "Read over the mesh: 33 settings sections, 8 channel slots, owner");
  return { id, state: clone(st) };
}
export const publicKey = async (_id: string) => "Dm0Bz3n9sK7c1qJp+demo+key+not+real+Xy8wQ4tR2uE=";
export const snapshots = async () => [
  { file: "a/1", node_id: "!a1b2c3d4", label: "Read on the bench", read_at: new Date().toISOString(), name: "Base Camp 1", system: "meshtastic" as const },
  { file: "a/0", node_id: "!a1b2c3d4", label: "Before trail trip", read_at: "2026-11-12T18:02:00", name: "Base Camp 1", system: "meshtastic" as const },
  { file: "mc/0", node_id: "d00dfeed", label: "Read on the bench", read_at: "2026-11-20T09:15:00", name: "D00DFEED", system: "meshcore" as const },
];
export const loadSnapshot = async (f: string) => {
  const st = sample("demo", 0);
  // The older demo snapshot differs a little, so restoring it shows real changes.
  if (f === "a/0") { st.config.lora = { ...st.config.lora, hop_limit: 5 }; st.owner = { ...st.owner, short_name: "BC" }; }
  return { label: f === "a/0" ? "Before trail trip" : "Read on the bench", state: st };
};
export const mcLoadSnapshot = async (_f: string) => {
  const st = mcSample(0);
  st.settings = { ...st.settings, tx: "20" };
  return { label: "Read on the bench", meshcore: st };
};
export const firmwarePacks = async (): Promise<Pack[]> => [
  {
    root: "demo",
    source: "built-in",
    manifest: {
      id: `meshtastic-${demoMt}-meshcore-${demoMc}`,
      created: demoMt === "2.7.26.54e0d8d" ? "2026-11-20T17:00:00+00:00" : "2026-11-23T07:20:00+00:00",
      systems: [
        { system: "meshtastic", channel: "beta", version: demoMt, license: "GPL-3.0", source_url: "", targets: [
          { board: "rak4631", name: "RAK4631", platform: "nrf52840", hw_model_slug: "RAK4631", requires_dfu: true, files: [{ file: "x.uf2", part: "uf2", size: 812_000, sha256: "" }] },
          { board: "heltec-v3", name: "Heltec V3", platform: "esp32s3", hw_model_slug: "HELTEC_V3", files: [
            { file: "x.bin", part: "app0", size: 2_110_000, sha256: "" },
            { file: "x.factory.bin", part: "factory", size: 2_180_000, sha256: "" },
            { file: "lfs.bin", part: "spiffs", size: 1_572_864, sha256: "" },
          ] },
          { board: "rak11200", name: "RAK11200", platform: "esp32", files: [{ file: "r.factory.bin", part: "factory", size: 2_000_000, sha256: "" }] },
          { board: "tracker-t1000-e", name: "Seeed SenseCAP T1000-E", platform: "nrf52840", hw_model_slug: "TRACKER_T1000_E", requires_dfu: true, files: [{ file: "y.uf2", part: "uf2", size: 790_000, sha256: "" }] },
        ] },
        { system: "meshcore", channel: "release", version: demoMc, license: "MIT", source_url: "", targets: [
          { board: "Heltec_v3", role: "companion", variant: "companion_radio_usb", files: [{ file: "h.bin", part: "app", size: 1_400_000, sha256: "" }, { file: "hm.bin", part: "merged", size: 1_700_000, sha256: "" }] },
          { board: "RAK_4631", role: "companion", variant: "companion_radio_ble", files: [{ file: "z.uf2", part: "uf2", size: 640_000, sha256: "" }] },
          { board: "heltec_v3", role: "repeater", variant: "repeater", files: [{ file: "z.bin", part: "merged", size: 1_100_000, sha256: "" }] },
          { board: "RAK_4631", role: "repeater", variant: "repeater", files: [{ file: "r.uf2", part: "uf2", size: 610_000, sha256: "" }] },
        ] },
      ],
    },
  },
];
export function onLog(fn: (l: LogLine) => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

// ESP32 flashing, simulated: no board is touched.
const flashListeners = new Set<(p: EspProgress) => void>();
export function onFlash(fn: (p: EspProgress) => void) {
  flashListeners.add(fn);
  return () => void flashListeners.delete(fn);
}
export async function espPlan(system: string, t: FirmwareTarget, platform: string, mode: EspMode): Promise<EspPlan> {
  if (t.board === "rak11200") throw new Error(`Forge doesn't flash the ${t.board} yet.`);
  const pick = (part: string) => t.files.find((f) => f.part === part);
  const parts = system === "meshcore" ? (mode === "full" ? [["merged", 0]] : [["app", 0x10000]]) : mode === "full" ? [["factory", 0], ["spiffs", 0x670000]] : [["app0", 0x10000]];
  const steps = parts.flatMap(([p, addr]) => { const f = pick(p as string); return f ? [{ file: f.file, sha256: f.sha256, size: f.size, addr: addr as number, what: String(p) }] : []; });
  if (!steps.length) throw new Error("The pack has no file for that on this board");
  return { chip: platform, erase: mode === "full", steps, needs_flash: Math.max(...steps.map((s) => s.addr + s.size)) };
}
export const espIdentify = async (_port: string): Promise<EspResult> => { await wait(900); return { chip: "esp32s3", flash_bytes: 8 << 20, mac: "aa:bb:cc:00:11:22", written: 0 }; };
export async function espFlash(mode: EspMode): Promise<EspResult> {
  const emit = (p: EspProgress) => flashListeners.forEach((f) => f(p));
  const steps = mode === "full" ? 2 : 1;
  emit({ stage: "connecting", step: 0, steps, done: 0, total: 0 });
  await wait(700);
  if (mode === "full") { emit({ stage: "erasing", step: 0, steps, done: 0, total: 0 }); await wait(900); }
  for (let s = 1; s <= steps; s++) {
    for (let d = 0; d <= 10; d++) { emit({ stage: "writing", step: s, steps, done: d * 100, total: 1000 }); await wait(120); }
    emit({ stage: "checking", step: s, steps, done: 1000, total: 1000 }); await wait(300);
  }
  emit({ stage: "restarting", step: steps, steps, done: 0, total: 0 });
  await wait(400);
  return { chip: "esp32s3", flash_bytes: 8 << 20, mac: "aa:bb:cc:00:11:22", written: steps };
}

// A demo MeshCore companion radio.
import type { McPlan, McState, McWriteResult } from "../mc";
import type { Latest } from "../updates";
import type { PackDownload, UpdateStarted } from "../api";
const mcRadios = new Map<string, McState>();
const mcSample = (n: number): McState => ({
  kind: n === 1 ? "repeater" : "companion", read_at: new Date().toISOString(), node_id: n === 1 ? "c0ffee01" : "d00dfeed",
  public_key: n === 1 ? "c0ffee01" + "0".repeat(56) : "d00dfeed" + "0".repeat(56), firmware: "v1.17.0-1a2b3c4", build_date: "15-Sep-2026",
  board: "Heltec V3", protocol: 14, max_channels: 8, lat: 0, lon: 0, ble_pin: 0, max_tx: 22,
  settings: n === 1
    ? { name: "Ridge Rptr", radio: "910.5250244,62.5,7,5", tx: "22", af: "1.0", rxdelay: "0.0", txdelay: "0.5", "direct.txdelay": "0.2", "multi.acks": "0", "path.hash.mode": "0",
        repeat: "on", "advert.interval": "120", "flood.advert.interval": "12", "flood.max": "64", "owner.info": "", "loop.detect": "off", "allow.read.only": "off", "guest.password": "", role: "repeater", lat: "0.0", lon: "0.0" }
    : { name: "D00DFEED", radio: "910.5250244,62.5,7,5", tx: "22", af: "1.0", rxdelay: "0.0", txdelay: "0.5", "direct.txdelay": "0.2", "multi.acks": "0", "path.hash.mode": "0", "tz.offset": "0" },
  channels: n === 1 ? [] : [{ index: 0, name: "Public", secret: "izOH6cXN6mrJ5e26oRXNcg==" }, ...[1, 2, 3, 4, 5, 6, 7].map((i) => ({ index: i, name: "", secret: "AAAAAAAAAAAAAAAAAAAAAA==" }))],
});
export async function mcConnect(t: Target) {
  const id = t.kind === "serial" ? t.port : t.kind === "ble" ? t.name : `${t.host}:${t.port ?? 5000}`;
  log(id, "link", `Opening ${id} (MeshCore)`);
  await wait(700);
  const st = mcRestarting.get(id) ?? mcSample(id.includes("usbserial") ? 1 : 0);
  mcRestarting.delete(id);
  st.target = t;
  mcRadios.set(id, st);
  log(id, "read", `MeshCore ${st.kind}: ${Object.keys(st.settings).length} settings, ${st.channels.length} channels — 0.7 s`);
  return { id, state: clone(st) };
}
export const mcRead = async (id: string) => clone(mcRadios.get(id)!);
export async function mcWrite(id: string, plan: McPlan): Promise<McWriteResult> {
  const st = mcRadios.get(id)!;
  await wait(600);
  Object.assign(st.settings, plan.settings);
  for (const c of plan.channels) { const i = st.channels.findIndex((x) => x.index === c.index); if (i >= 0) st.channels[i] = { ...c }; }
  if (plan.lat != null) { st.lat = plan.lat; st.lon = plan.lon; }
  if (plan.ble_pin != null) st.ble_pin = plan.ble_pin;
  const n = Object.keys(plan.settings).length + plan.channels.length;
  log(id, "verify", `Read back ${n} of ${n} changes — matches`);
  return { written: n, verified: true, mismatches: [], after: clone(st), restarted: "radio" in plan.settings };
}
export const mcDisconnect = async (id: string) => void mcRadios.delete(id);
const mcRestarting = new Map<string, McState>();

// New firmware, simulated: nothing is downloaded and no board is touched.
export const firmwareLatest = async (): Promise<Latest> => {
  await wait(400);
  return {
    format: 1, pack_id: "meshtastic-2.7.28.d3m0000-meshcore-1.18.0", created: "2026-11-23T07:20:00+00:00",
    systems: [{ system: "meshtastic", version: "2.7.28.d3m0000", channel: "beta" }, { system: "meshcore", version: "1.18.0", channel: "release" }],
    url: "https://gitlab.com/api/v4/projects/89744506/packages/generic/firmware-pack/demo/NOTORYX-Forge-firmware-pack.zip",
    size: 592_208_792, sha256: "0".repeat(64),
  };
};
const packListeners = new Set<(p: PackDownload) => void>();
export function onPackDownload(fn: (p: PackDownload) => void) {
  packListeners.add(fn);
  return () => void packListeners.delete(fn);
}
export async function firmwareDownload(l: Latest): Promise<string> {
  for (let i = 0; i <= 20; i++) { packListeners.forEach((f) => f({ done: (l.size * i) / 20, total: l.size, stage: "downloading" })); await wait(120); }
  packListeners.forEach((f) => f({ done: l.size, total: l.size, stage: "checking" }));
  await wait(600);
  demoMt = l.systems.find((s) => s.system === "meshtastic")?.version ?? demoMt;
  demoMc = l.systems.find((s) => s.system === "meshcore")?.version ?? demoMc;
  packListeners.forEach((f) => f({ done: l.size, total: l.size, stage: "done" }));
  return "demo";
}
export async function firmwareUpdate(id: string, system: string, board: string): Promise<UpdateStarted> {
  const uf2 = !/heltec/i.test(board);
  log(id, "firmware", uf2 ? "Asking the radio to restart into update mode (demo)" : "Updating over USB (demo)");
  if (uf2) { await wait(1200); log(id, "firmware", "Copying the update to the board's drive (demo)"); await wait(900); }
  else await espFlash("update");
  if (system === "meshtastic") {
    const st = radios.get(id);
    if (st) { st.metadata = { ...st.metadata, firmware_version: demoMt }; restarting.set(id, st); radios.delete(id); }
  } else {
    const st = mcRadios.get(id);
    if (st) { st.firmware = `v${demoMc}-d3m0000`; mcRestarting.set(id, st); mcRadios.delete(id); }
  }
  return { method: uf2 ? "uf2" : "esp", port: id };
}

export async function bleScan() {
  await wait(1200);
  return [
    { id: "demo-ble-1", name: "Meshtastic_5a70 (demo)", rssi: -58, system: "meshtastic" as const },
    { id: "demo-ble-2", name: "MeshCore-Trail (demo)", rssi: -71, system: "meshcore" as const },
  ];
}
