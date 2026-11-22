// Look list and saved-setting parsing, kept free of the DOM so it can be tested.

export type Look = "blackout" | "forge" | "day" | "red" | "nvg";

export const DEFAULT_LOOK: Look = "blackout";

export const LOOKS: { id: Look; name: string; hint: string }[] = [
  { id: "blackout", name: "BLACKOUT", hint: "The NOTORYX look: monochrome steel on black." },
  { id: "forge", name: "Forge (dark)", hint: "The original dark look with orange accents." },
  { id: "day", name: "Daylight", hint: "Light and high-contrast for sun or a bright room." },
  { id: "red", name: "Red night", hint: "Red on black, keeps your eyes dark-adapted." },
  { id: "nvg", name: "Night-vision safe", hint: "Dim blue-green with no red or orange, for use with night-vision goggles." },
];

export const isNight = (l: Look) => l === "red" || l === "nvg";

export type LookState = { look: Look; dim: number; lastNight: Look; lastDay: Look };

export const FRESH: LookState = { look: DEFAULT_LOOK, dim: 0.7, lastNight: "red", lastDay: DEFAULT_LOOK };

const known = (v: unknown): v is Look => LOOKS.some((l) => l.id === v);

/** Reads the saved look setting. Anything missing, unknown or removed falls back to BLACKOUT. */
export function parseSaved(raw: string | null): LookState {
  try {
    const v = JSON.parse(raw ?? "{}");
    if (!v || typeof v !== "object") return { ...FRESH };
    const look = known(v.look) ? v.look : DEFAULT_LOOK;
    const dim = typeof v.dim === "number" && Number.isFinite(v.dim) ? Math.min(1, Math.max(0.2, v.dim)) : FRESH.dim;
    const lastNight = v.lastNight === "nvg" ? "nvg" : "red";
    const lastDay = known(v.lastDay) && !isNight(v.lastDay) ? v.lastDay : !isNight(look) ? look : DEFAULT_LOOK;
    return { look, dim, lastNight, lastDay };
  } catch {
    return { ...FRESH };
  }
}

/** Ctrl/Cmd+Shift+N: night look on, or back to the last normal look. */
export function toggleNight(s: LookState): LookState {
  return isNight(s.look) ? { ...s, look: s.lastDay } : { ...s, look: s.lastNight };
}

/** Picking a look from the menu also remembers it as the night or normal look to come back to. */
export function pick(s: LookState, look: Look): LookState {
  return isNight(look) ? { ...s, look, lastNight: look } : { ...s, look, lastDay: look };
}
