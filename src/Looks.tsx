import { useEffect, useState } from "react";

export type Look = "forge" | "day" | "red" | "nvg";

export const LOOKS: { id: Look; name: string; hint: string }[] = [
  { id: "forge", name: "Forge (dark)", hint: "The normal dark look." },
  { id: "day", name: "Daylight", hint: "Light and high-contrast for sun or a bright room." },
  { id: "red", name: "Red night", hint: "Red on black, keeps your eyes dark-adapted." },
  { id: "nvg", name: "Night-vision safe", hint: "Dim blue-green with no red or orange, for use with night-vision goggles." },
];

const KEY = "forge.look";
const isNight = (l: Look) => l === "red" || l === "nvg";

function load(): { look: Look; dim: number; lastNight: Look } {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    const look = LOOKS.some((l) => l.id === v.look) ? (v.look as Look) : "forge";
    const dim = typeof v.dim === "number" ? Math.min(1, Math.max(0.2, v.dim)) : 0.7;
    const lastNight = v.lastNight === "nvg" ? "nvg" : "red";
    return { look, dim, lastNight };
  } catch {
    return { look: "forge", dim: 0.7, lastNight: "red" };
  }
}

function apply(look: Look, dim: number) {
  const r = document.documentElement;
  r.dataset.look = look;
  r.style.setProperty("--night-dim", isNight(look) ? String(dim) : "1");
}

// Apply before React draws, so a night start never flashes a bright screen.
const first = load();
apply(first.look, first.dim);

/** Look picker for the top bar. Ctrl/Cmd+Shift+N flips between the normal look and your night look. */
export function LookPicker() {
  const [s, setS] = useState(first);
  useEffect(() => {
    apply(s.look, s.dim);
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private window: just don't remember */ }
  }, [s]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        setS((x) => (isNight(x.look) ? { ...x, look: "forge" } : { ...x, look: x.lastNight }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const cur = LOOKS.find((l) => l.id === s.look)!;
  return (
    <div className="looks">
      <label htmlFor="look" className="sr-only">Look</label>
      <select id="look" value={s.look} title={`${cur.hint} Ctrl+Shift+N switches night look on and off.`}
        onChange={(e) => {
          const look = e.target.value as Look;
          setS((x) => ({ ...x, look, lastNight: isNight(look) ? look : x.lastNight }));
        }}>
        {LOOKS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
      </select>
      {isNight(s.look) && (
        <>
          <input type="range" id="night-dim" aria-label="Night brightness" min={0.2} max={1} step={0.05} value={s.dim}
            onChange={(e) => setS((x) => ({ ...x, dim: Number(e.target.value) }))} />
          <small>{Math.round(s.dim * 100)}%</small>
        </>
      )}
    </div>
  );
}
