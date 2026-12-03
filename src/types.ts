export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Obj = { [k: string]: Json };

export type Target = { kind: "serial"; port: string } | { kind: "tcp"; host: string; port?: number | null } | { kind: "ble"; id: string; name: string };

export interface BleRadio { id: string; name: string; rssi?: number | null; system: "meshtastic" | "meshcore" }

export interface PortInfo {
  port: string;
  label: string;
  vid?: number | null;
  pid?: number | null;
  likely_radio: boolean;
}

export interface RadioState {
  node_num: number;
  node_id: string;
  target?: Target | null;
  /** Set when this radio was read over the mesh: the node id of the radio on the cable. */
  via?: string | null;
  read_at: string;
  my_info: Obj;
  metadata: Obj;
  owner: Obj;
  config: Record<string, Obj>;
  module_config: Record<string, Obj>;
  channels: Obj[];
}

export interface Plan {
  owner?: Obj | null;
  config: Record<string, Obj>;
  module_config: Record<string, Obj>;
  channels: Obj[];
}

export interface Change {
  path: string;
  from: Json;
  to: Json;
}

export interface WriteResult {
  written: number;
  acked: number;
  verified: boolean;
  mismatches: Change[];
  after?: RadioState | null;
}

export interface Field {
  name: string;
  kind: "bool" | "string" | "bytes" | "float" | "int" | "int64" | "enum" | "message";
  repeated: boolean;
  options?: string[];
  message?: string;
  label?: string;
  description?: string;
  unit?: string;
  min?: number;
  max?: number;
  sensitive: boolean;
  deprecated: boolean;
  diy_only: boolean;
}

export interface Schema {
  sections: Record<string, string>;
  messages: Record<string, Field[]>;
}

export interface LogLine {
  radio: string;
  level: string;
  msg: string;
  at: string;
}

export interface SnapshotEntry {
  file: string;
  node_id: string;
  label: string;
  read_at: string;
  name: string;
  system?: "meshtastic" | "meshcore";
}

export interface FirmwareFile {
  file: string;
  part?: string | null;
  size: number;
  sha256: string;
}

export interface FirmwareTarget {
  board: string;
  name?: string;
  platform?: string;
  mcu?: string;
  role?: string;
  variant?: string;
  /** Meshtastic: the hardware model the radio reports (TRACKER_T1000_E). */
  hw_model_slug?: string | null;
  /** Meshtastic: the board updates through its UF2 drive. */
  requires_dfu?: boolean;
  files: FirmwareFile[];
}

export interface FirmwareSystem {
  system: "meshtastic" | "meshcore";
  channel: string;
  version: string;
  license: string;
  source_url: string;
  release_url?: string;
  targets: FirmwareTarget[];
}

export interface Pack {
  root: string;
  source: string;
  manifest: { id: string; created: string; systems: FirmwareSystem[] };
}

export interface Uf2Drive {
  path: string;
  name: string;
  board?: string | null;
}

export type EspMode = "update" | "full";

export interface EspStep { file: string; sha256: string; size: number; addr: number; what: string }

export interface EspPlan { chip: string; erase: boolean; steps: EspStep[]; needs_flash: number }

export interface EspProgress { stage: "connecting" | "erasing" | "writing" | "checking" | "restarting"; step: number; steps: number; done: number; total: number }

export interface EspResult { chip: string; flash_bytes: number; mac?: string | null; written: number }
