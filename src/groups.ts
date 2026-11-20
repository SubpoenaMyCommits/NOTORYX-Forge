// How settings are grouped in the left-hand list. "Start here" groups are
// hand-picked; everything else comes straight from the radio's own sections,
// so no setting is ever out of reach.

export interface Pick {
  area: "owner" | "config" | "module_config";
  section?: string;
  field: string;
  hint?: string;
}

export interface Group {
  id: string;
  title: string;
  heading: string;
  lede: string;
  picks?: Pick[];
  /** A whole section rendered from the schema. */
  section?: { area: "config" | "module_config"; key: string };
  special?: "channels";
}

export const START: Group[] = [
  {
    id: "radio",
    title: "Radio and region",
    heading: "How this radio talks",
    lede: "Set the region first. It decides which frequencies and power levels are legal, and the other choices follow from it.",
    picks: [
      { area: "config", section: "lora", field: "region", hint: "Required. Sets legal frequency and power." },
      { area: "config", section: "lora", field: "modem_preset", hint: "Every radio on your mesh needs the same one." },
      { area: "config", section: "lora", field: "channel_num" },
      { area: "config", section: "lora", field: "hop_limit", hint: "3 is plenty for most meshes and saves airtime." },
      { area: "config", section: "lora", field: "tx_power" },
      { area: "config", section: "lora", field: "tx_enabled", hint: "Turn off while swapping antennas on the bench." },
    ],
  },
  {
    id: "channels",
    title: "Channels and keys",
    heading: "Who can hear you",
    lede: "Slot 0 is your primary channel. Keys stay on this computer and never go into the activity log.",
    special: "channels",
  },
  {
    id: "identity",
    title: "Name and role",
    heading: "What others see",
    lede: "The long name shows in node lists. The short name shows on maps and small screens.",
    picks: [
      { area: "owner", field: "long_name" },
      { area: "owner", field: "short_name", hint: "Up to 4 characters." },
      { area: "config", section: "device", field: "role", hint: "Use a router role only for well-placed fixed nodes." },
      { area: "config", section: "device", field: "rebroadcast_mode" },
      { area: "owner", field: "is_licensed", hint: "Licensed (ham) mode turns encryption off. Only for licensed operators." },
    ],
  },
];

const CONFIG_TITLES: Record<string, string> = {
  device: "Device",
  position: "Position and GPS",
  power: "Power",
  network: "Wi-Fi and network",
  display: "Display",
  lora: "All LoRa settings",
  bluetooth: "Bluetooth",
  security: "Security and admin keys",
};

const nice = (k: string) => k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function sectionGroups(config: string[], modules: string[]): { config: Group[]; modules: Group[] } {
  const order = Object.keys(CONFIG_TITLES);
  const cfg = config
    .filter((k) => k !== "sessionkey" && k !== "device_ui")
    .sort((a, b) => (order.indexOf(a) + 99 * +(order.indexOf(a) < 0)) - (order.indexOf(b) + 99 * +(order.indexOf(b) < 0)))
    .map((k) => ({
      id: `config.${k}`,
      title: CONFIG_TITLES[k] ?? nice(k),
      heading: CONFIG_TITLES[k] ?? nice(k),
      lede: "Every setting in this section, as the radio reports it.",
      section: { area: "config" as const, key: k },
    }));
  const mods = modules.sort().map((k) => ({
    id: `module_config.${k}`,
    title: nice(k),
    heading: `${nice(k)} module`,
    lede: "Every setting in this module, as the radio reports it.",
    section: { area: "module_config" as const, key: k },
  }));
  return { config: cfg, modules: mods };
}
