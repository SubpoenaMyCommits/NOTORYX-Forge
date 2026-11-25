// MeshCore workspace: open radios, edit settings, review and write, team kits.
import { useMemo, useState, type ReactNode } from "react";
import { api, inApp, pickKitOpen, pickKitSave } from "./api";
import { ChangeList } from "./ChangeList";
import { rememberPortName } from "./Views";
import {
  BANDWIDTHS, EMPTY_KEY, LIMITS, PRESETS, PUBLIC_KEY, checkMc, checkMcKit, draftOfMc, fieldsFor, joinRadio, labelOf, mcChanges, mcKitDraft,
  mcMemberName, newMcKey, newMcKit, parseMcKit, planForMc, sameValue, splitRadio,
  type McDraft, type McField, type McKit, type McState, type McWriteResult,
} from "./mc";
import { bytes } from "./model";
import type { Change, Target } from "./types";

export interface McRadio { id: string; read: McState; draft: McDraft }

const kindLabel = (k: string) => ({ companion: "Companion", repeater: "Repeater", room_server: "Room server", sensor: "Sensor" } as Record<string, string>)[k] ?? k;

/** All MeshCore state for the app, in one place. */
export function useMeshCore() {
  const [radios, setRadios] = useState<McRadio[]>([]);
  const [cur, setCur] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [kit, setKit] = useState<McKit>(newMcKit);
  const [nums, setNums] = useState<Record<string, number>>({});
  const radio = radios.find((r) => r.id === cur);

  const put = (id: string, st: McState) => setRadios((rs) => [...rs.filter((r) => r.id !== id), { id, read: st, draft: draftOfMc(st) }]);
  const connect = async (t: Target): Promise<boolean> => {
    setBusy(true); setError("");
    try {
      const { id, state } = await api.mcConnect(t);
      if (t.kind === "serial") rememberPortName(t.port, state.settings.name || state.node_id);
      put(id, state); setCur(id);
      return true;
    } catch (e) { setError(String(e)); return false; } finally { setBusy(false); }
  };
  const openAll = async (skip: string[]) => {
    setBusy(true); setError("");
    const problems: string[] = [];
    try {
      for (const p of (await api.listPorts()).filter((x) => x.likely_radio && !radios.some((r) => r.id === x.port) && !skip.includes(x.port))) {
        try {
          const { id, state } = await api.mcConnect({ kind: "serial", port: p.port });
          rememberPortName(p.port, state.settings.name || state.node_id);
          put(id, state); setCur((c) => c || id);
        } catch (e) { problems.push(String(e)); }
      }
    } finally { setBusy(false); if (problems.length) setError(problems.join("\n")); }
  };
  const edit = (fn: (d: McDraft) => void) => setRadios((rs) => rs.map((r) => {
    if (r.id !== cur) return r;
    const d: McDraft = { ...r.draft, settings: { ...r.draft.settings }, channels: r.draft.channels.map((c) => ({ ...c })) };
    fn(d);
    return { ...r, draft: d };
  }));
  const discard = () => setRadios((rs) => rs.map((r) => (r.id === cur ? { ...r, draft: draftOfMc(r.read) } : r)));
  const readAgain = async () => {
    if (!radio) return;
    setBusy(true);
    try { const st = await api.mcRead(radio.id); setRadios((rs) => rs.map((r) => (r.id === radio.id ? { id: r.id, read: st, draft: draftOfMc(st) } : r))); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const close = async (id: string) => {
    await api.mcDisconnect(id).catch(() => {});
    setRadios((rs) => rs.filter((r) => r.id !== id));
    if (id === cur) setCur("");
  };
  const written = (id: string, after: McState) => setRadios((rs) => rs.map((r) => (r.id === id ? { id, read: after, draft: draftOfMc(after) } : r)));
  /** Forget a radio Forge already let go of (a firmware update closes it). */
  const drop = (id: string) => { setRadios((rs) => rs.filter((r) => r.id !== id)); setCur((c) => (c === id ? "" : c)); };
  /** Add a radio opened elsewhere (after an update, or by Open every radio). */
  const adopt = (id: string, st: McState) => { put(id, st); setCur((c) => c || id); };
  /** Replace a radio's draft (a restored snapshot or a copy from another radio). */
  const setDraft = (id: string, draft: McDraft) => setRadios((rs) => rs.map((r) => (r.id === id ? { ...r, draft } : r)));
  return { radios, cur, setCur, radio, busy, error, setError, connect, openAll, edit, discard, readAgain, close, written, drop, adopt, setDraft, kit, setKit, nums, setNums };
}
export type MeshCoreApi = ReturnType<typeof useMeshCore>;

// ---------- Editor ----------

type Group = "identity" | "radio" | "channels" | "timing" | "repeater" | "security" | "advanced";
const GROUPS: { id: Group; title: string; companion: boolean; cli: boolean }[] = [
  { id: "identity", title: "Name and place", companion: true, cli: true },
  { id: "radio", title: "Radio", companion: true, cli: true },
  { id: "channels", title: "Channels", companion: true, cli: false },
  { id: "repeater", title: "Repeating and adverts", companion: false, cli: true },
  { id: "security", title: "Passwords and PIN", companion: true, cli: true },
  { id: "timing", title: "Timing", companion: true, cli: true },
  { id: "advanced", title: "Advanced", companion: true, cli: true },
];

export function McProgram({ mc, firmware }: { mc: MeshCoreApi; firmware?: ReactNode }) {
  const [group, setGroup] = useState<Group>("identity");
  const r = mc.radio!;
  const companion = r.read.kind === "companion";
  const pending = useMemo(() => mcChanges(r.read, r.draft), [r]);
  const problems = useMemo(() => checkMc(r.read, r.draft), [r]);
  const groups = GROUPS.filter((g) => (companion ? g.companion : g.cli));
  const fields = fieldsFor(r.read);
  const dirtyGroup = (g: Group) => pending.some((c) =>
    g === "channels" ? c.path.startsWith("channel") :
    g === "radio" ? c.path === labelOf("radio") || fields.some((f) => f.group === "radio" && labelOf(f.key) === c.path) :
    g === "security" ? ["Bluetooth PIN", "admin password", labelOf("guest.password")].includes(c.path) :
    g === "identity" ? c.path === "location" || fields.some((f) => f.group === "identity" && labelOf(f.key) === c.path) :
    fields.some((f) => f.group === g && labelOf(f.key) === c.path));
  return (
    <div className="main">
      <aside className="bench">
        <div className="card">
          <div className="lbl">On the bench · MeshCore</div>
          <div style={{ fontFamily: "var(--f-head)", fontSize: 17, fontWeight: 600, marginTop: 6 }}>{r.read.settings.name || r.read.node_id}</div>
          <div className="kv">
            <span>Kind</span><span>{kindLabel(r.read.kind)}</span>
            <span>Node</span><span>{r.read.node_id}</span>
            <span>Firmware</span><span>{r.read.firmware || "—"}</span>
            <span>Board</span><span>{r.read.board || "—"}</span>
            <span>Radio</span><span>{(() => { const x = splitRadio(r.read.settings.radio); return x.freq ? `${x.freq} MHz · ${x.bw} kHz · SF${x.sf} · CR${x.cr}` : "—"; })()}</span>
            {companion && <><span>Channels</span><span>{r.read.channels.filter((c) => c.name || c.secret !== EMPTY_KEY).length} of {r.read.max_channels}</span></>}
          </div>
          {firmware}
          <div className="row"><button className="btn small" onClick={() => mc.close(r.id)}>Close radio</button></div>
        </div>
        <nav className="tree" aria-label="Settings">
          <div className="lbl">Settings</div>
          {groups.map((g) => (
            <button key={g.id} className={`node${g.id === group ? " on" : ""}`} onClick={() => setGroup(g.id)}>
              <span>{g.title}</span>{dirtyGroup(g.id) && <span className="dot" aria-label="changed" />}
            </button>
          ))}
        </nav>
      </aside>
      <main className="editor">
        {group === "radio" && <RadioGroup r={r} mc={mc} />}
        {group === "channels" && <McChannels r={r} mc={mc} />}
        {group === "security" && <Security r={r} mc={mc} />}
        {group === "identity" && <>
          <h1>Name and place</h1>
          <div className="fields">
            {fields.filter((f) => f.group === "identity").map((f) => <McFieldBox key={f.key} f={f} r={r} mc={mc} />)}
            {companion && <LatLon r={r} mc={mc} />}
          </div>
        </>}
        {(["timing", "repeater", "advanced"] as Group[]).includes(group) && <>
          <h1>{GROUPS.find((g) => g.id === group)!.title}</h1>
          <div className="fields">{fields.filter((f) => f.group === group).map((f) => <McFieldBox key={f.key} f={f} r={r} mc={mc} />)}</div>
          {fields.filter((f) => f.group === group).length === 0 && <p className="empty">This radio has no settings here.</p>}
        </>}
      </main>
      <aside className="tray">
        <div className="lbl">Changes waiting</div>
        <ChangeList changes={pending} />
        <div className="card" style={{ background: "var(--ink)" }}>
          <div className="lbl">Checks</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
            {problems.length ? problems.map((p) => <div key={p} className="check bad"><i>!</i>{p}</div>)
              : <div className="check"><i>✓</i>Every value within the radio's limits</div>}
            <div className="check"><i>✓</i>The radio's own private key is never read or written</div>
            <div className="check"><i>✓</i>Read back after writing{pending.some((c) => c.path === labelOf("radio")) ? "; the radio restarts so new radio settings take effect" : ""}</div>
          </div>
        </div>
      </aside>
    </div>
  );
}

function McFieldBox({ f, r, mc }: { f: McField; r: McRadio; mc: MeshCoreApi }) {
  const [shown, setShown] = useState(false);
  const v = r.draft.settings[f.key] ?? "";
  const was = r.read.settings[f.key] ?? "";
  const changed = !sameValue(v, was);
  const set = (x: string) => mc.edit((d) => { d.settings[f.key] = x; });
  const id = `mc-${f.key}`;
  const max = f.key === "tx" && r.read.max_tx ? r.read.max_tx : f.max;
  let input;
  if (f.readOnly) input = <input id={id} type="text" value={v} readOnly />;
  else if (f.kind === "onoff") input = <button id={id} className="sw" role="switch" aria-checked={v.toLowerCase() === "on"} aria-labelledby={`${id}-l`} onClick={() => set(v.toLowerCase() === "on" ? "off" : "on")} />;
  else if (f.kind === "choice") input = <select id={id} value={v} onChange={(e) => set(e.target.value)}>{f.choices!.map(([val, label]) => <option key={val} value={val}>{label}</option>)}{!f.choices!.some(([x]) => x === v) && <option value={v}>{v}</option>}</select>;
  else if (f.secret) input = <div className="keyrow"><input id={id} type={shown ? "text" : "password"} value={v} onChange={(e) => set(e.target.value)} autoComplete="off" /><button className="btn small" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button></div>;
  else if (f.kind === "int" || f.kind === "float") input = <div className="unit"><input id={id} type="number" value={v} min={f.min} max={max} step={f.kind === "int" ? 1 : "any"} onChange={(e) => set(e.target.value)} />{f.unit && <em>{f.unit}</em>}</div>;
  else input = <input id={id} type="text" value={v} onChange={(e) => set(e.target.value)} maxLength={f.key === "name" ? 64 : 160} />;
  return (
    <div className={`f${changed ? " chg" : ""}`}>
      {f.kind === "onoff" ? <div className="tog"><span className="name" id={`${id}-l`}>{f.label}</span>{input}</div> : <><label htmlFor={id}>{f.label}</label>{input}</>}
      {f.key === "name" && <span className="h">{bytes(v)} of {LIMITS.name} bytes</span>}
      {f.hint && <span className="h">{f.hint}</span>}
      {changed && !f.secret && <span className="was">was {was || "(blank)"}</span>}
      <span className="tech">{f.key}</span>
    </div>
  );
}

function RadioGroup({ r, mc }: { r: McRadio; mc: MeshCoreApi }) {
  const x = splitRadio(r.draft.settings.radio);
  const was = splitRadio(r.read.settings.radio);
  const set = (k: keyof typeof x, v: string) => mc.edit((d) => { d.settings.radio = joinRadio({ ...x, [k]: v }); });
  const preset = PRESETS.find((p) => sameValue(p.radio, joinRadio(x)));
  const fields = fieldsFor(r.read).filter((f) => f.group === "radio");
  const chg = (k: keyof typeof x) => (sameValue(x[k], was[k]) ? "" : " chg");
  return (
    <>
      <h1>Radio</h1>
      <p className="sub">Every radio in a mesh needs the same frequency, bandwidth, spreading factor and coding rate. The radio restarts after these change.</p>
      <div className="fields">
        <div className="f" style={{ gridColumn: "1 / -1" }}>
          <label htmlFor="mc-preset">Suggested settings</label>
          <select id="mc-preset" value={preset?.title ?? ""} onChange={(e) => { const p = PRESETS.find((q) => q.title === e.target.value); if (p) mc.edit((d) => { d.settings.radio = p.radio; if (p.hashMode && "path.hash.mode" in d.settings) d.settings["path.hash.mode"] = p.hashMode; }); }}>
            <option value="">{preset ? "" : "Custom"}</option>
            {PRESETS.map((p) => <option key={p.title} value={p.title}>{p.title} · {p.radio.replace(/,/g, " / ")}</option>)}
          </select>
          <span className="h">Published by the MeshCore project. Use what your local mesh uses, and only frequencies that are legal where you are.</span>
        </div>
        <div className={`f${chg("freq")}`}><label htmlFor="mc-freq">Frequency</label><div className="unit"><input id="mc-freq" type="number" step="0.001" value={x.freq} onChange={(e) => set("freq", e.target.value)} /><em>MHz</em></div>{chg("freq") && <span className="was">was {was.freq}</span>}</div>
        <div className={`f${chg("bw")}`}><label htmlFor="mc-bw">Bandwidth</label><select id="mc-bw" value={x.bw} onChange={(e) => set("bw", e.target.value)}>{BANDWIDTHS.map((b) => <option key={b} value={b}>{b} kHz</option>)}{!BANDWIDTHS.includes(x.bw) && <option value={x.bw}>{x.bw} kHz</option>}</select>{chg("bw") && <span className="was">was {was.bw}</span>}</div>
        <div className={`f${chg("sf")}`}><label htmlFor="mc-sf">Spreading factor</label><select id="mc-sf" value={x.sf} onChange={(e) => set("sf", e.target.value)}>{[5, 6, 7, 8, 9, 10, 11, 12].map((n) => <option key={n} value={String(n)}>SF{n}</option>)}</select><span className="h">Higher reaches further but sends slower.</span>{chg("sf") && <span className="was">was SF{was.sf}</span>}</div>
        <div className={`f${chg("cr")}`}><label htmlFor="mc-cr">Coding rate</label><select id="mc-cr" value={x.cr} onChange={(e) => set("cr", e.target.value)}>{[5, 6, 7, 8].map((n) => <option key={n} value={String(n)}>4/{n}</option>)}</select>{chg("cr") && <span className="was">was 4/{was.cr}</span>}</div>
        {fields.map((f) => <McFieldBox key={f.key} f={f} r={r} mc={mc} />)}
      </div>
    </>
  );
}

function LatLon({ r, mc }: { r: McRadio; mc: MeshCoreApi }) {
  const changed = r.draft.lat !== r.read.lat || r.draft.lon !== r.read.lon;
  const num = (s: string) => (s.trim() === "" ? null : Number(s));
  return (
    <div className={`f${changed ? " chg" : ""}`}>
      <span className="name">Location in adverts</span>
      <div className="unit"><input type="number" step="0.000001" aria-label="Latitude" value={r.draft.lat ?? ""} onChange={(e) => mc.edit((d) => { d.lat = num(e.target.value); })} /><em>lat</em></div>
      <div className="unit"><input type="number" step="0.000001" aria-label="Longitude" value={r.draft.lon ?? ""} onChange={(e) => mc.edit((d) => { d.lon = num(e.target.value); })} /><em>lon</em></div>
      <span className="h">0, 0 means no location. Who can see it depends on the radio's advert settings.</span>
      {changed && <span className="was">was {r.read.lat}, {r.read.lon}</span>}
    </div>
  );
}

function Security({ r, mc }: { r: McRadio; mc: MeshCoreApi }) {
  const [shown, setShown] = useState(false);
  const companion = r.read.kind === "companion";
  const guest = fieldsFor(r.read).find((f) => f.key === "guest.password");
  return (
    <>
      <h1>Passwords and PIN</h1>
      <div className="fields">
        {companion ? (
          <div className={`f${r.draft.ble_pin !== r.read.ble_pin ? " chg" : ""}`}>
            <label htmlFor="mc-pin">Bluetooth PIN</label>
            <div className="keyrow"><input id="mc-pin" type={shown ? "text" : "password"} inputMode="numeric" value={r.draft.ble_pin ?? ""} onChange={(e) => mc.edit((d) => { d.ble_pin = e.target.value === "" ? null : Number(e.target.value.replace(/\D/g, "")); })} autoComplete="off" />
              <button className="btn small" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button></div>
            <span className="h">Six digits for a fixed PIN, or 0 to show a new random PIN on the radio's screen each time you pair.</span>
          </div>
        ) : (
          <div className={`f${r.draft.admin_password ? " chg" : ""}`}>
            <label htmlFor="mc-admin">New admin password</label>
            <div className="keyrow"><input id="mc-admin" type={shown ? "text" : "password"} value={r.draft.admin_password} onChange={(e) => mc.edit((d) => { d.admin_password = e.target.value; })} autoComplete="new-password" />
              <button className="btn small" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button></div>
            <span className="h">Leave blank to keep the current one. Radios can't report their admin password, so Forge can't check it afterwards: keep it somewhere safe.</span>
          </div>
        )}
        {guest && <McFieldBox f={guest} r={r} mc={mc} />}
      </div>
    </>
  );
}

function McChannels({ r, mc }: { r: McRadio; mc: MeshCoreApi }) {
  const [slot, setSlot] = useState(0);
  const [shown, setShown] = useState(false);
  const used = (i: number) => { const c = r.draft.channels[i]; return !!c && (c.name.trim() !== "" || c.secret !== EMPTY_KEY); };
  const lastUsed = r.draft.channels.reduce((m, _c, i) => (used(i) ? i : m), -1);
  const visible = r.draft.channels.slice(0, Math.min(r.draft.channels.length, Math.max(lastUsed + 2, 8)));
  const c = r.draft.channels[slot];
  const was = r.read.channels[slot];
  if (!c) return <p className="empty">This radio reported no channels.</p>;
  const set = (p: Partial<typeof c>) => mc.edit((d) => { d.channels[slot] = { ...d.channels[slot], ...p }; });
  return (
    <>
      <h1>Channels</h1>
      <p className="sub">MeshCore channels use a 128-bit key. Everyone with the same name and key can read the channel. {r.read.max_channels} slots on this radio.</p>
      <div className="slots" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(78px, 1fr))" }}>
        {visible.map((x, i) => (
          <button key={i} className={`slot${used(i) ? " used" : ""}${i === slot ? " on" : ""}${JSON.stringify(x) !== JSON.stringify(r.read.channels[i]) ? " chg" : ""}`} onClick={() => { setSlot(i); setShown(false); }}>
            <b>{i}</b>{used(i) ? x.name || "Unnamed" : "empty"}
          </button>
        ))}
      </div>
      <div className="fields">
        <div className={`f${c.name !== was?.name ? " chg" : ""}`}>
          <label htmlFor="mc-chname">Name</label>
          <input id="mc-chname" type="text" value={c.name} onChange={(e) => set({ name: e.target.value })} />
          <span className="h">{bytes(c.name)} of {LIMITS.channelName} bytes. Names starting with # are hashtag channels in the MeshCore apps.</span>
        </div>
        <div className={`f${c.secret !== was?.secret ? " chg" : ""}`}>
          <span className="name">Key</span>
          <div className="keyrow">
            <input type={shown ? "text" : "password"} value={c.secret} onChange={(e) => set({ secret: e.target.value })} aria-label="Channel key" autoComplete="off" />
            <button className="btn small" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
            <button className="btn small" onClick={() => navigator.clipboard?.writeText(c.secret).catch(() => {})}>Copy</button>
          </div>
          <div className="chips">
            <button className="chip" onClick={() => set({ secret: newMcKey() })}>New private key</button>
            <button className={`chip${c.secret === PUBLIC_KEY ? " on" : ""}`} onClick={() => set({ secret: PUBLIC_KEY, name: c.name || "Public" })}>Public channel key</button>
            <button className="chip" onClick={() => set({ name: "", secret: EMPTY_KEY })}>Empty this slot</button>
          </div>
          <span className="h">{c.secret === PUBLIC_KEY ? "The well-known Public key: anyone can read this channel." : c.secret === EMPTY_KEY ? "No key: this slot is unused." : "A private key: only radios with it can read the channel."}</span>
        </div>
      </div>
    </>
  );
}

// ---------- Review and write ----------

export function McReview({ mc, onClose }: { mc: MeshCoreApi; onClose: () => void }) {
  const r = mc.radio!;
  const [changes] = useState<Change[]>(() => mcChanges(r.read, r.draft));
  const [writing, setWriting] = useState(false);
  const [result, setResult] = useState<McWriteResult | null>(null);
  const [error, setError] = useState("");
  const write = async () => {
    setWriting(true); setError("");
    try {
      const res = await api.mcWrite(r.id, planForMc(r.read, r.draft));
      if (res.after) mc.written(r.id, res.after);
      setResult(res);
    } catch (e) { setError(String(e)); } finally { setWriting(false); }
  };
  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="mcrv-h" onKeyDown={(e) => e.key === "Escape" && !writing && onClose()}>
      <div className="modal">
        <h2 id="mcrv-h">{result ? (result.verified ? "Done. The radio matches." : "Written, but not everything stuck") : `Write to ${r.read.settings.name || r.read.node_id}?`}</h2>
        <p className="sub" style={{ margin: "0 0 10px" }}>
          {result ? (result.verified ? `A snapshot of the new settings is saved.${result.restarted ? " The radio restarted to use its new radio settings; open it again to keep working with it." : ""}` : "The radio reported different values for these fields.")
            : "Each change is sent, then the radio is read back and compared. Nothing is written until you press Write."}
        </p>
        {!result && <ChangeList changes={changes} />}
        {result && !result.verified && <ChangeList changes={result.mismatches} label="Radio reports" />}
        {result && (
          <div className="res">
            <div><span className="lbl">Sent</span><b>{result.written}</b></div>
            <div><span className="lbl">Read back</span><b>{changes.length - result.mismatches.length} of {changes.length}</b></div>
            <div className={result.verified ? "good" : "poor"}><span className="lbl">Result</span><b>{result.verified ? "Matches" : "Check"}</b></div>
          </div>
        )}
        {error && <div className="errbox" style={{ marginTop: 10 }}>{error}</div>}
        <div className="row">
          {!result && <button className="btn" disabled={writing} onClick={onClose}>Cancel</button>}
          {!result && <button className="btn hot" disabled={writing || !changes.length} onClick={write} autoFocus>{writing ? "Writing and reading back…" : "Write and verify"}</button>}
          {result && <button className="btn" onClick={() => { if (result.restarted) mc.close(r.id); onClose(); }}>Close</button>}
        </div>
      </div>
    </div>
  );
}

export function McBar({ mc, onReview }: { mc: MeshCoreApi; onReview: () => void }) {
  const r = mc.radio;
  const pending = r ? mcChanges(r.read, r.draft) : [];
  const problems = r ? checkMc(r.read, r.draft) : [];
  if (!r) return null;
  return <>
    <button className="btn" onClick={mc.discard} disabled={!pending.length}>Discard edits</button>
    <button className="btn" onClick={mc.readAgain} disabled={mc.busy}>{mc.busy ? "Reading…" : "Read again"}</button>
    <button className="btn hot" onClick={onReview} disabled={!pending.length || problems.length > 0}>
      {problems.length ? `Fix ${problems.length} problem${problems.length === 1 ? "" : "s"} first` : `Review ${pending.length} change${pending.length === 1 ? "" : "s"}`}
    </button>
  </>;
}

// ---------- Team kits ----------

type Status = { state: "waiting" | "writing" | "done" | "failed"; msg?: string };

export function McTeam({ mc, skipPorts }: { mc: MeshCoreApi; skipPorts: string[] }) {
  const { kit, setKit, nums, setNums } = mc;
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [confirm, setConfirm] = useState(false);
  const [shown, setShown] = useState(false);
  const [note, setNote] = useState("");
  const up = (p: Partial<McKit>) => setKit({ ...kit, ...p });
  const members = mc.radios.map((m, i) => ({ m, n: nums[m.id] ?? i + 1 }));
  const plans = members.map(({ m, n }) => {
    const d = mcKitDraft(m.read, kit, n);
    return { m, n, d, changes: mcChanges(m.read, d), problems: checkMc(m.read, d) };
  });
  const problems = [...checkMcKit(kit, members.map((x) => x.n), Math.min(40, ...mc.radios.filter((r) => r.read.kind === "companion").map((r) => r.read.max_channels || 40))),
    ...plans.flatMap((p) => p.problems.map((x) => `${mcMemberName(kit, p.n)}: ${x}`))];
  const todo = plans.filter((p) => p.changes.length);
  const running = Object.values(status).some((s) => s.state === "writing");
  const writeAll = async () => {
    setConfirm(false);
    for (const p of todo) {
      setStatus((s) => ({ ...s, [p.m.id]: { state: "writing" } }));
      try {
        const res = await api.mcWrite(p.m.id, planForMc(p.m.read, p.d));
        if (res.after) mc.written(p.m.id, res.after);
        setStatus((s) => ({ ...s, [p.m.id]: res.verified ? { state: "done", msg: res.restarted ? "Written and checked; restarting" : "Written and checked" } : { state: "failed", msg: `${res.mismatches.length} value(s) didn't stick` } }));
      } catch (e) { setStatus((s) => ({ ...s, [p.m.id]: { state: "failed", msg: String(e) } })); }
    }
  };
  const save = async () => {
    const path = await pickKitSave(kit.name);
    if (!path) return;
    api.kitSave(path, JSON.stringify(kit, null, 2)).then(() => setNote("Kit saved. It holds the channel keys: keep it private.")).catch((e) => setNote(String(e)));
  };
  const load = async () => {
    const path = await pickKitOpen();
    if (!path) return;
    try { setKit(parseMcKit(await api.kitLoad(path))); setNote("Kit opened."); } catch (e) { setNote(String(e)); }
  };
  const preset = PRESETS.find((p) => kit.radio && sameValue(p.radio, kit.radio));
  return (
    <div className="page">
      <div className="lbl">Team kit · MeshCore</div>
      <h1>Set up a whole team at once</h1>
      <p className="sub">One kit gives every radio its own name and the same radio settings and channels. Companion radios get the channels; repeaters and room servers get the name and radio settings. Each radio keeps its own identity key.</p>
      <div className="teamgrid">
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between", marginTop: 0 }}>
            <input type="text" aria-label="Kit name" value={kit.name} onChange={(e) => up({ name: e.target.value })} style={{ flex: 1 }} />
            <button className="btn small" onClick={() => { if (window.confirm("Start a new kit? The current one's keys are gone unless you saved it.")) { setKit(newMcKit()); setStatus({}); } }}>New</button>
            <button className="btn small" onClick={load} disabled={!inApp}>Open…</button>
            <button className="btn small" onClick={save} disabled={!inApp}>Save…</button>
          </div>
          {note && <p className="sub">{note}</p>}
          <div className="fields" style={{ marginTop: 10 }}>
            <div className="f"><label htmlFor="mck-name">Names</label><input id="mck-name" type="text" value={kit.namePattern} onChange={(e) => up({ namePattern: e.target.value })} /><span className="h">{"{n}"} is each radio's number: {mcMemberName(kit, 1)}, {mcMemberName(kit, 2)}…</span></div>
            <div className="f"><label htmlFor="mck-radio">Radio settings</label>
              <select id="mck-radio" value={kit.radio === null ? "" : preset?.title ?? "custom"} onChange={(e) => { const p = PRESETS.find((q) => q.title === e.target.value); up({ radio: p ? p.radio : null, hashMode: p ? p.hashMode ?? "0" : null }); }}>
                <option value="">Leave as is</option>
                {PRESETS.map((p) => <option key={p.title} value={p.title}>{p.title} · {p.radio.replace(/,/g, " / ")}</option>)}
                {kit.radio && !preset && <option value="custom">Custom · {kit.radio}</option>}
              </select>
              <span className="h">Only frequencies that are legal where you are.</span></div>
            <div className="f"><label htmlFor="mck-tx">Transmit power</label><div className="unit"><input id="mck-tx" type="number" placeholder="Leave as is" value={kit.tx ?? ""} onChange={(e) => up({ tx: e.target.value === "" ? null : e.target.value })} /><em>dBm</em></div></div>
          </div>
          <div className="lbl" style={{ marginTop: 14 }}>Channels for companion radios</div>
          <label className="tick" style={{ marginTop: 6 }}><input type="checkbox" checked={kit.keepPublic} onChange={(e) => up({ keepPublic: e.target.checked })} />Keep the Public channel in slot 0</label>
          {kit.channels.map((c, i) => (
            <div className="kitrow" key={i}>
              <span className="kitch">{(kit.keepPublic ? 1 : 0) + i}</span>
              <input type="text" aria-label={`Channel ${i + 1} name`} value={c.name} onChange={(e) => up({ channels: kit.channels.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              <input type={shown ? "text" : "password"} aria-label={`Channel ${i + 1} key`} value={c.secret} onChange={(e) => up({ channels: kit.channels.map((x, j) => (j === i ? { ...x, secret: e.target.value } : x)) })} style={{ fontFamily: "var(--f-data)", fontSize: 12 }} autoComplete="off" />
              <button className="btn small" onClick={() => up({ channels: kit.channels.map((x, j) => (j === i ? { ...x, secret: newMcKey() } : x)) })}>New key</button>
              {kit.channels.length > 1 && <button className="btn small" aria-label={`Remove channel ${i + 1}`} onClick={() => up({ channels: kit.channels.filter((_, j) => j !== i) })}>✕</button>}
            </div>
          ))}
          <div className="row" style={{ justifyContent: "flex-start" }}>
            <button className="btn small" onClick={() => up({ channels: [...kit.channels, { name: `Ch${kit.channels.length + 1}`, secret: newMcKey() }] })}>+ Add channel</button>
            <button className="btn small" onClick={() => setShown(!shown)}>{shown ? "Hide keys" : "Show keys"}</button>
          </div>
          <label className="tick" style={{ marginTop: 8 }}><input type="checkbox" checked={kit.clearOtherSlots} onChange={(e) => up({ clearOtherSlots: e.target.checked })} />Empty any other channel slots on the radios</label>
        </div>

        <div className="card">
          <div className="row" style={{ justifyContent: "space-between", marginTop: 0 }}>
            <div className="lbl">Radios ({members.length})</div>
            <button className="btn small" onClick={() => mc.openAll(skipPorts)} disabled={mc.busy || running}>{mc.busy ? "Opening…" : "Open every MeshCore radio plugged in"}</button>
          </div>
          {members.length === 0 && <p className="sub">No MeshCore radios open yet. Plug them in and open them.</p>}
          <div className="members">
            {plans.map((p) => {
              const st = status[p.m.id];
              return (
                <div key={p.m.id} className={`member${st?.state === "done" ? " ok" : st?.state === "failed" ? " bad" : ""}`}>
                  <div className="mhead">
                    <input className="num" type="number" min={1} aria-label="Radio number" value={p.n} onChange={(e) => setNums({ ...nums, [p.m.id]: Number(e.target.value) || 1 })} />
                    <b>{mcMemberName(kit, p.n)}</b>
                    <span className="sub">{kindLabel(p.m.read.kind)} · now {p.m.read.settings.name || p.m.read.node_id} · {p.m.read.node_id} · {p.m.id}</span>
                    <span className={`pill${st?.state === "done" ? " cool" : st?.state === "failed" ? " bad" : ""}`}>{st ? (st.state === "writing" ? "Writing…" : st.state === "done" ? `✓ ${st.msg}` : st.state === "failed" ? `✕ ${st.msg}` : "Waiting") : `${p.changes.length} change${p.changes.length === 1 ? "" : "s"}`}</span>
                  </div>
                  <ChangeList changes={p.changes} empty="This radio already matches the kit." />
                </div>
              );
            })}
          </div>
          {problems.length > 0 && <div className="errbox" style={{ marginTop: 10 }}>{problems.map((x) => <div key={x}>{x}</div>)}</div>}
          {mc.error && <div className="errbox" style={{ marginTop: 10, whiteSpace: "pre-line" }}>{mc.error}</div>}
          <div className="row">
            <button className="btn hot" disabled={!todo.length || problems.length > 0 || running} onClick={() => setConfirm(true)}>
              {todo.length ? `Review and write ${todo.length} radio${todo.length === 1 ? "" : "s"}` : members.length ? "Every radio matches the kit" : "Open radios first"}
            </button>
          </div>
        </div>
      </div>
      {confirm && (
        <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="mck-h" onKeyDown={(e) => e.key === "Escape" && setConfirm(false)}>
          <div className="modal">
            <h2 id="mck-h">Write "{kit.name}" to {todo.length} radio{todo.length === 1 ? "" : "s"}?</h2>
            <p className="sub" style={{ margin: "0 0 10px" }}>One radio at a time, then each is read back. Radios whose radio settings change restart afterwards.</p>
            <div className="diff">{todo.map((p) => <div className="d" key={p.m.id}><b>{mcMemberName(kit, p.n)}</b> <code>{p.m.read.node_id}</code> {p.changes.length} change{p.changes.length === 1 ? "" : "s"}</div>)}</div>
            <div className="row">
              <button className="btn" onClick={() => setConfirm(false)}>Cancel</button>
              <button className="btn hot" onClick={writeAll} autoFocus>Write and verify all</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

