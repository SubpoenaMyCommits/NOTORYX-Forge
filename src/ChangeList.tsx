import { isSecretPath, pretty } from "./model";
import type { Change, Json } from "./types";

/** Old value → new value for each change. Keys are masked. */
export function ChangeList({ changes, label = "", empty = "No changes yet. The editor matches what was read from the radio." }: { changes: Change[]; label?: string; empty?: string }) {
  if (!changes.length) return <p className="empty">{empty}</p>;
  const show = (p: string, v: Json) => (isSecretPath(p) && v ? `•••• ${String(v).slice(-4)}` : pretty(v));
  return (
    <div className="diff">
      {changes.map((c) => (
        <div className="d" key={c.path}>
          {c.path.split(".").slice(-1)[0].replace(/_/g, " ")}
          <code>{c.path}</code>
          <span className="o">{show(c.path, c.from)}</span> → <span className="n">{label ? `${label} ` : ""}{show(c.path, c.to)}</span>
        </div>
      ))}
    </div>
  );
}
