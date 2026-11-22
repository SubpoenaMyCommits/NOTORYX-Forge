import { useEffect, useState } from "react";
import { FRESH, LOOKS, isNight, parseSaved, pick, toggleNight, type Look, type LookState } from "./lookState";

const KEY = "forge.look";

function load(): LookState {
  try { return parseSaved(localStorage.getItem(KEY)); } catch { return { ...FRESH }; }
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
        setS(toggleNight);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const cur = LOOKS.find((l) => l.id === s.look) ?? LOOKS[0];
  return (
    <div className="looks">
      <label htmlFor="look" className="sr-only">Look</label>
      <select id="look" value={s.look} title={`${cur.hint} Ctrl+Shift+N switches night look on and off.`}
        onChange={(e) => {
          const look = e.target.value as Look;
          setS((x) => pick(x, look));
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
