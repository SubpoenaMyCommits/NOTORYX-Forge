import type { Finding, Level } from "./doctor";

const ICON: Record<Level, string> = { danger: "!", warn: "!", tip: "i" };
const WORD: Record<Level, string> = { danger: "Problem", warn: "Check", tip: "Tip" };

/** Settings Doctor: what it found in the settings about to be on the radio, with fixes. */
export function DoctorCard<D>({ findings, onFix }: { findings: Finding<D>[]; onFix: (f: Finding<D>) => void }) {
  const bad = findings.filter((f) => f.level !== "tip").length;
  return (
    <div className="card doctor" style={{ background: "var(--ink)" }}>
      <div className="lbl">Settings Doctor</div>
      {findings.length === 0 ? (
        <div className="check" style={{ marginTop: 8 }}><i>✓</i>Nothing illegal, leaky or wasteful in these settings</div>
      ) : (
        <>
          <p className="sub" style={{ margin: "6px 0 8px" }}>{bad ? `${bad} thing${bad === 1 ? "" : "s"} to look at` : "Only tips"}, checked on the settings as they'll be written. Fixes go into your changes for review.</p>
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 10 }}>
            {findings.map((f) => (
              <li key={f.id} className={`dx dx-${f.level}`}>
                <div className={`check${f.level === "tip" ? "" : " bad"}`}><i aria-hidden="true">{ICON[f.level]}</i><b>{f.title}</b></div>
                <div className="h" style={{ marginLeft: 24 }}><span className="sr-only">{WORD[f.level]}. </span>{f.where}. {f.detail}</div>
                {f.fix && <div style={{ marginLeft: 24, marginTop: 4 }}><button className="btn small" onClick={() => onFix(f)}>{f.fix.label}</button></div>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
