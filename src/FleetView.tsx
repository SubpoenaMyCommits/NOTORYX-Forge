import { useEffect, useMemo, useState } from "react";
import { api, inApp, pickExport } from "./api";
import { ChangeList } from "./ChangeList";
import { cardsHtml, type Card } from "./share";
import type { Change, RadioState } from "./types";
import type { McState } from "./mc";
import { buildFleet, compareMc, compareMt, detailsMc, detailsMt, fleetCsv, loadNotes, saveNotes, updateDue, type Details, type FleetRow, type Note } from "./fleet";

type Loaded = { d: Details; mt?: RadioState; mc?: McState };
const EMPTY: Note = { owner: "", place: "", notes: "" };

/** Every radio Forge has read, from the snapshots on this computer. */
export function FleetView({ packVersions }: { packVersions: { meshtastic?: string; meshcore?: string } }) {
  const [rows, setRows] = useState<FleetRow[] | null>(null);
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const [notes, setNotes] = useState<Record<string, Note>>(loadNotes);
  const [open, setOpen] = useState("");
  const [pick, setPick] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [msg, setMsg] = useState("");
  const [qr, setQr] = useState(false);

  useEffect(() => { api.snapshots().then((s) => setRows(buildFleet(s))).catch(() => setRows([])); }, []);
  // Read each radio's newest snapshot for its firmware, hardware and settings.
  useEffect(() => {
    let gone = false;
    (async () => {
      for (const r of rows ?? []) {
        try {
          const v: Loaded = r.system === "meshcore"
            ? await api.mcLoadSnapshot(r.latest.file).then((x) => ({ d: detailsMc(x.meshcore), mc: x.meshcore }))
            : await api.loadSnapshot(r.latest.file).then((x) => ({ d: detailsMt(x.state), mt: x.state }));
          if (gone) return;
          setLoaded((l) => ({ ...l, [r.key]: v }));
        } catch { /* an unreadable snapshot just shows less */ }
      }
    })();
    return () => { gone = true; };
  }, [rows]);

  const setNote = (key: string, patch: Partial<Note>) => setNotes((n) => { const next = { ...n, [key]: { ...EMPTY, ...n[key], ...patch } }; saveNotes(next); return next; });
  const due = (r: FleetRow) => updateDue(loaded[r.key]?.d.firmware ?? "", packVersions[r.system]);
  const shown = useMemo(() => (rows ?? []).filter((r) => {
    if (!q.trim()) return true;
    const d = loaded[r.key]?.d; const n = notes[r.key];
    return `${r.name} ${r.nodeId} ${r.system} ${d?.hardware ?? ""} ${d?.firmware ?? ""} ${d?.role ?? ""} ${n?.owner ?? ""} ${n?.place ?? ""} ${n?.notes ?? ""}`.toLowerCase().includes(q.trim().toLowerCase());
  }), [rows, q, loaded, notes]);

  const [a, b] = pick.map((k) => (rows ?? []).find((r) => r.key === k));
  const diff: Change[] | null = useMemo(() => {
    if (!a || !b) return null;
    const la = loaded[a.key], lb = loaded[b.key];
    if (a.system === "meshtastic" && la?.mt && lb?.mt) return compareMt(la.mt, lb.mt);
    if (a.system === "meshcore" && la?.mc && lb?.mc) return compareMc(la.mc, lb.mc);
    return null;
  }, [a, b, loaded]);
  const toggle = (r: FleetRow) => setPick((p) => p.includes(r.key) ? p.filter((k) => k !== r.key)
    : [...p.filter((k) => (rows ?? []).find((x) => x.key === k)?.system === r.system), r.key].slice(-2));

  const exportCsv = async () => {
    const path = await pickExport("NOTORYX Forge fleet", "csv", "Spreadsheet (CSV)");
    if (!path) return;
    try {
      await api.exportSave(path, fleetCsv(shown.map((row) => ({ row, d: loaded[row.key]?.d, note: notes[row.key], due: due(row) }))));
      setMsg(`Saved ${shown.length} radio${shown.length === 1 ? "" : "s"} to ${path}`);
    } catch (e) { setMsg(String(e)); }
  };

  /** A printable page with a card for each radio in the list. */
  const printCards = async () => {
    const path = await pickExport("NOTORYX Forge radio cards", "html", "Web page");
    if (!path) return;
    try {
      const cards: Card[] = [];
      for (const row of shown) {
        const l = loaded[row.key]; const n = { ...EMPTY, ...notes[row.key] };
        const base = { name: row.name, nodeId: row.nodeId, hardware: l?.d.hardware ?? "", owner: n.owner, place: n.place };
        if (l?.mt) {
          const used = l.mt.channels.filter((c) => c.role !== "DISABLED");
          const names = used.map((c, i) => String((c.settings as Record<string, unknown> | undefined)?.name || (i === 0 ? "Primary" : "Unnamed")));
          cards.push({ ...base, short: String(l.mt.owner?.short_name ?? ""), channels: names, qr: qr && used.length ? await api.channelUrl(l.mt.channels, l.mt.config.lora ?? null) : undefined });
        } else if (l?.mc) {
          cards.push({ ...base, short: "", channels: l.mc.channels.filter((c) => c.name).map((c) => c.name) });
        } else cards.push({ ...base, short: "", channels: [] });
      }
      await api.exportSave(path, cardsHtml(cards, "NOTORYX Forge radio cards"));
      setMsg(`Saved ${cards.length} card${cards.length === 1 ? "" : "s"} to ${path}. Open it in a web browser and print.${qr ? " The QR codes hold channel keys: keep the printouts safe." : ""}`);
    } catch (e) { setMsg(String(e)); }
  };

  const dueCount = (rows ?? []).filter(due).length;
  return (
    <div className="page">
      <div className="lbl">Fleet</div>
      <h1>Every radio you've set up</h1>
      <p className="sub">Built from the snapshots on this computer, so it includes radios that aren't plugged in. Add who has each one and where it lives; notes stay on this computer. Tick two radios of the same kind to see every setting that differs.</p>
      {rows === null ? <p className="empty">Reading snapshots…</p> : rows.length === 0 ? <p className="empty">No radios yet. Every radio you read shows up here.</p> : <>
        <div className="row" style={{ justifyContent: "flex-start", marginBottom: 10, flexWrap: "wrap" }}>
          <input type="search" aria-label="Find radios" placeholder="Find by name, hardware, owner, place" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, maxWidth: 360 }} />
          <span className="pill">{rows.length} radio{rows.length === 1 ? "" : "s"}</span>
          {dueCount > 0 && <span className="pill heat">{dueCount} can update firmware</span>}
          <button className="btn" onClick={exportCsv} disabled={!inApp || !shown.length} title={inApp ? "Save this list as a spreadsheet" : "Works in the app"}>Save as spreadsheet…</button>
          <button className="btn" onClick={printCards} disabled={!inApp || !shown.length} title={inApp ? "A printable page with a card for each radio in the list" : "Works in the app"}>Radio cards…</button>
          <label className="tog" style={{ gap: 6 }} title="Lets people scan a card to join the radio's channels. The code holds the channel keys."><input type="checkbox" checked={qr} onChange={(e) => setQr(e.target.checked)} /> with channel QR codes</label>
        </div>
        {msg && <div className="banner" style={{ marginBottom: 10 }}>{msg}</div>}
        <table className="fw">
          <thead><tr><th><span className="sr-only">Compare</span></th><th>Radio</th><th>Hardware</th><th>Firmware</th><th>Role</th><th>Owner · place</th><th>Last read</th></tr></thead>
          <tbody>{shown.map((r) => {
            const d = loaded[r.key]?.d; const n = { ...EMPTY, ...notes[r.key] };
            return [
              <tr key={r.key}>
                <td><input type="checkbox" aria-label={`Compare ${r.name || r.nodeId}`} checked={pick.includes(r.key)} onChange={() => toggle(r)} /></td>
                <td><button className="linkish" onClick={() => setOpen(open === r.key ? "" : r.key)} aria-expanded={open === r.key}><b>{r.name || "Unnamed"}</b></button>
                  <div className="mono" style={{ fontSize: 11 }}>{r.nodeId} · {r.system === "meshcore" ? "MeshCore" : "Meshtastic"}</div></td>
                <td>{d?.hardware || "—"}</td>
                <td>{d?.firmware || "—"}{due(r) && <> <span className="pill heat" title={`The firmware pack has ${packVersions[r.system]}`}>update</span></>}</td>
                <td>{d?.role || "—"}</td>
                <td>{[n.owner, n.place].filter(Boolean).join(" · ") || <span className="sub">add</span>}</td>
                <td title={`First read ${new Date(r.firstSeen).toLocaleString()} · ${r.reads} read${r.reads === 1 ? "" : "s"}`}>{new Date(r.latest.read_at).toLocaleDateString()}</td>
              </tr>,
              open === r.key && (
                <tr key={`${r.key}-n`}><td /><td colSpan={6}>
                  <div className="kitrow">
                    <label>Who has it<input type="text" value={n.owner} onChange={(e) => setNote(r.key, { owner: e.target.value })} /></label>
                    <label>Where it lives<input type="text" value={n.place} onChange={(e) => setNote(r.key, { place: e.target.value })} /></label>
                    <label style={{ flex: 1 }}>Notes<input type="text" value={n.notes} onChange={(e) => setNote(r.key, { notes: e.target.value })} /></label>
                  </div>
                  <p className="sub" style={{ marginTop: 6 }}>{r.reads} read{r.reads === 1 ? "" : "s"} since {new Date(r.firstSeen).toLocaleDateString()}. Region or radio: {d?.region || "—"}. Its snapshots are on the Snapshots tab.</p>
                </td></tr>
              ),
            ];
          })}</tbody>
        </table>
        {pick.length > 0 && (
          <div className="card" style={{ marginTop: 14 }}>
            <div className="lbl">Compare</div>
            {pick.length < 2 ? <p className="sub">Tick one more {(rows.find((r) => r.key === pick[0])?.system === "meshcore") ? "MeshCore" : "Meshtastic"} radio to compare with {rows.find((r) => r.key === pick[0])?.name || "it"}.</p>
              : !diff ? <p className="sub">Reading their snapshots…</p>
              : <>
                <p className="sub">{diff.length ? `${diff.length} setting${diff.length === 1 ? "" : "s"} differ: ${a!.name || a!.nodeId} → ${b!.name || b!.nodeId}, from each one's newest snapshot.` : "Every setting matches."}</p>
                <ChangeList changes={diff} empty="Every setting matches." />
              </>}
            <div className="row" style={{ justifyContent: "flex-start" }}><button className="btn small" onClick={() => setPick([])}>Clear</button></div>
          </div>
        )}
      </>}
    </div>
  );
}
