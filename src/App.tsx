import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, inApp, onLog, pickExport, pickTemplate } from "./api";
import { applyTemplate, isTemplate, makeTemplate } from "./share";
import { changes as listChanges, clone, draftOf, planFor, setPath } from "./model";
import { START, sectionGroups, type Group } from "./groups";
import { GroupView, SearchView, validate, type Ctx } from "./Editor";
import { ConnectView, FirmwareView, SnapshotsView, rememberPortName } from "./Views";
import { LookPicker } from "./Looks";
import { ChangeList } from "./ChangeList";
import { TeamView } from "./Team";
import { newKit, type Kit } from "./kit";
import { McBar, McProgram, McReview, McTeam, useMeshCore } from "./MeshCore";
import type { Change, LogLine, Obj, Plan, RadioState, Schema, SnapshotEntry, Target, WriteResult } from "./types";
import { mcChanges, type McState } from "./mc";
import { FirmwareStatus, NewFirmwareBanner, UpdateSheet, UpdatesCard, keepPrint, useFirmware, type UpdateItem } from "./Update";
import { CopyToRadio } from "./CopyTo";
import { doctorMc, doctorMt } from "./doctor";
import { DoctorCard } from "./DoctorCard";
import { FleetView } from "./FleetView";
import { RemoteAdminCard } from "./Remote";
import { cloneDraft, cloneDraftMc, restoreDraft, restoreDraftMc } from "./clone";
import { isMatch, matchMeshCore, matchMeshtastic, remembered, type NoMatch, type UpdateMatch } from "./updates";

type Tab = "radios" | "program" | "team" | "fleet" | "snapshots" | "firmware";
interface Radio { id: string; read: RadioState; draft: Plan }

export default function App() {
  const [tab, setTab] = useState<Tab>("radios");
  const [schema, setSchema] = useState<Schema | null>(null);
  const [radios, setRadios] = useState<Radio[]>([]);
  const [cur, setCur] = useState<string>("");
  const [group, setGroup] = useState<string>("radio");
  const [query, setQuery] = useState("");
  const [log, setLog] = useState<LogLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The kit holds channel keys, so it lives only in memory (and in kit files you save).
  const [kit, setKit] = useState<Kit>(newKit);
  const [kitNums, setKitNums] = useState<Record<string, number>>({});
  const [opening, setOpening] = useState(false);
  const [system, setSystem] = useState<"meshtastic" | "meshcore">(() => { try { return localStorage.getItem("forge.system") === "meshcore" ? "meshcore" : "meshtastic"; } catch { return "meshtastic"; } });
  const mc = useMeshCore();
  const [mcReview, setMcReview] = useState(false);
  const pickSystem = (s: "meshtastic" | "meshcore") => { setSystem(s); try { localStorage.setItem("forge.system", s); } catch { /* private window */ } };
  const isMc = system === "meshcore";
  const [review, setReview] = useState<{ changes: Change[]; result?: WriteResult; error?: string; writing?: boolean } | null>(null);
  const fw = useFirmware();
  const [updating, setUpdating] = useState<UpdateItem[] | null>(null);
  const [picked, setPicked] = useState(0);
  const [notice, setNotice] = useState("");

  useEffect(() => { api.schema().then(setSchema).catch((e) => setError(String(e))); }, []);
  useEffect(() => onLog((l) => setLog((x) => [...x.slice(-400), l])), []);
  useEffect(() => { document.getElementById("log-end")?.scrollIntoView({ block: "end" }); }, [log]);

  // Ask before the window closes with edits that haven't been written.
  const unsaved = useRef(0);
  unsaved.current = radios.reduce((n, r) => n + listChanges(r.read, r.draft).length, 0) + mc.radios.reduce((n, r) => n + mcChanges(r.read, r.draft).length, 0);
  useEffect(() => {
    if (!inApp) return;
    let stop: (() => void) | undefined;
    let gone = false;
    Promise.all([import("@tauri-apps/api/window"), import("@tauri-apps/plugin-dialog")]).then(([w, d]) =>
      w.getCurrentWindow().onCloseRequested(async (e) => {
        const n = unsaved.current;
        if (n && !(await d.ask(`${n} change${n === 1 ? " hasn't" : "s haven't"} been written to the radio${n === 1 ? "" : "s"}. Quit anyway and lose ${n === 1 ? "it" : "them"}?`, { title: "Quit NOTORYX Forge?", kind: "warning", okLabel: "Quit", cancelLabel: "Keep editing" }))) e.preventDefault();
      })).then((un) => { if (gone) un(); else stop = un; }).catch(() => {});
    return () => { gone = true; stop?.(); };
  }, []);

  const radio = radios.find((r) => r.id === cur);
  const pending = useMemo(() => (radio ? listChanges(radio.read, radio.draft) : []), [radio]);

  const connect = async (t: Target) => {
    if (isMc) { if (await mc.connect(t)) setTab("program"); return; }
    setBusy(true); setError("");
    try {
      const { id, state } = await api.connect(t);
      if (t.kind === "serial") rememberPortName(t.port, String(state.owner.long_name ?? state.node_id));
      setRadios((rs) => [...rs.filter((r) => r.id !== id), { id, read: state, draft: draftOf(state) }]);
      setCur(id); setTab("program");
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };

  /** Open every likely radio that isn't open yet, one after another, staying on this screen. */
  const openAll = async () => {
    setOpening(true); setError("");
    const problems: string[] = [];
    try {
      const ports = await api.listPorts();
      for (const p of ports.filter((x) => x.likely_radio && !radios.some((r) => r.id === x.port))) {
        try {
          const { id, state } = await api.connect({ kind: "serial", port: p.port });
          rememberPortName(p.port, String(state.owner.long_name ?? state.node_id));
          setRadios((rs) => [...rs.filter((r) => r.id !== id), { id, read: state, draft: draftOf(state) }]);
          setCur((c) => c || id);
        } catch (e) { problems.push(String(e)); }
      }
    } finally {
      setOpening(false);
      if (problems.length) setError(problems.join("\n"));
    }
  };
  const written = (id: string, after: RadioState) =>
    setRadios((rs) => rs.map((r) => (r.id === id ? { id, read: after, draft: draftOf(after) } : r)));

  const update = useCallback((fn: (d: Plan) => void) => {
    setRadios((rs) => rs.map((r) => (r.id === cur ? { ...r, draft: (() => { const d = clone(r.draft); fn(d); return d; })() } : r)));
  }, [cur]);

  const set: Ctx["set"] = (area, key, path, v) =>
    update((d) => {
      if (area === "owner") setPath((d.owner ??= {}) as Obj, path, v);
      else if (area === "channel") setPath(d.channels[key as number], path, v);
      else setPath((d[area][key as string] ??= {}) as Obj, path, v);
    });

  const discard = () => radio && setRadios((rs) => rs.map((r) => (r.id === cur ? { ...r, draft: draftOf(r.read) } : r)));
  const readAgain = async () => {
    if (!radio) return;
    setBusy(true);
    try { const st = await api.read(radio.id); setRadios((rs) => rs.map((r) => (r.id === cur ? { id: r.id, read: st, draft: draftOf(st) } : r))); }
    catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  const close = async (id: string) => {
    const r = radios.find((x) => x.id === id);
    const edits = r ? listChanges(r.read, r.draft).length : 0;
    if (edits && !window.confirm(`${String(r!.read.owner.long_name || r!.read.node_id)} has ${edits} change${edits === 1 ? "" : "s"} that haven't been written. Close it and lose them?`)) return;
    await api.disconnect(id).catch(() => {});
    // Radios read over the mesh go with the radio on the cable that reached them.
    const gone = (r: Radio) => r.id === id || r.id.endsWith(` via ${id}`);
    setRadios((rs) => rs.filter((r) => !gone(r)));
    if (id === cur || cur.endsWith(` via ${id}`)) { setCur(""); setTab("radios"); }
  };

  const openReview = async () => {
    if (!radio) return;
    const plan = planFor(radio.read, radio.draft);
    try { setReview({ changes: await api.changes(radio.id, plan) }); }
    catch (e) { setReview({ changes: pending, error: String(e) }); }
  };
  const doWrite = async () => {
    if (!radio || !review) return;
    setReview({ ...review, writing: true, error: undefined });
    try {
      const res = await api.write(radio.id, planFor(radio.read, radio.draft));
      if (res.after) { const after = res.after; setRadios((rs) => rs.map((r) => (r.id === cur ? { id: r.id, read: after, draft: draftOf(after) } : r))); }
      setReview({ ...review, writing: false, result: res });
    } catch (e) { setReview({ ...review, writing: false, error: String(e) }); }
  };

  // Firmware update status for every open radio. Updates need a USB cable.
  const usb = (t?: Target | null) => t?.kind === "serial";
  const cable = { reason: "Connected without a cable. Connect it by USB to update its firmware." };
  const fwMatch = useMemo(() => {
    const m: Record<string, UpdateMatch | NoMatch> = {};
    for (const r of radios) if (!r.read.via) m[r.id] = usb(r.read.target) ? matchMeshtastic(r.read, fw.pack, remembered("meshtastic", r.read.node_id)) : cable;
    for (const r of mc.radios) m[r.id] = usb(r.read.target) ? matchMeshCore(r.read, fw.pack, remembered("meshcore", r.read.node_id)) : cable;
    return m;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [radios, mc.radios, fw.pack, picked]);
  const updateItems: UpdateItem[] = [
    ...radios.flatMap((r) => { const m = fwMatch[r.id]; return m && isMatch(m) ? [{ id: r.id, system: "meshtastic" as const, name: String(r.read.owner.long_name || r.read.node_id), match: m, before: keepPrint("meshtastic", r.read) }] : []; }),
    ...mc.radios.flatMap((r) => { const m = fwMatch[r.id]; return m && isMatch(m) ? [{ id: r.id, system: "meshcore" as const, name: r.read.settings.name || r.read.node_id, match: m, before: keepPrint("meshcore", r.read) }] : []; }),
  ];
  const notUpdatable = [
    ...radios.flatMap((r) => { const m = fwMatch[r.id]; return m && !isMatch(m) ? [{ name: String(r.read.owner.long_name || r.read.node_id), why: m.reason }] : []; }),
    ...mc.radios.flatMap((r) => { const m = fwMatch[r.id]; return m && !isMatch(m) ? [{ name: r.read.settings.name || r.read.node_id, why: m.reason }] : []; }),
  ];
  const due = updateItems.filter((i) => i.match.status === "update");
  const updateOne = (id: string) => { const it = updateItems.find((i) => i.id === id); if (it) setUpdating([it]); };
  const closedForUpdate = (it: UpdateItem) => {
    if (it.system === "meshcore") mc.drop(it.id);
    else { setRadios((rs) => rs.filter((r) => r.id !== it.id)); setCur((c) => (c === it.id ? "" : c)); }
  };
  const reopenedAfterUpdate = (it: UpdateItem, st: RadioState | McState) => {
    if (it.system === "meshcore") mc.adopt(it.id, st as McState);
    else { const s2 = st as RadioState; setRadios((rs) => [...rs.filter((r) => r.id !== it.id), { id: it.id, read: s2, draft: draftOf(s2) }]); setCur((c) => c || it.id); }
  };
  /** Open every likely radio on USB, as Meshtastic or else MeshCore. */
  const openEverything = async () => {
    setOpening(true); setError("");
    const problems: string[] = [];
    try {
      const open = new Set([...radios.map((r) => r.id), ...mc.radios.map((r) => r.id)]);
      for (const p of (await api.listPorts()).filter((x) => x.likely_radio && !open.has(x.port))) {
        try {
          const { id, state } = await api.connect({ kind: "serial", port: p.port });
          rememberPortName(p.port, String(state.owner.long_name ?? state.node_id));
          setRadios((rs) => [...rs.filter((r) => r.id !== id), { id, read: state, draft: draftOf(state) }]);
        } catch {
          try {
            const { id, state } = await api.mcConnect({ kind: "serial", port: p.port });
            rememberPortName(p.port, state.settings.name || state.node_id);
            mc.adopt(id, state);
          } catch (e) { problems.push(`${p.port}: ${String(e)}`); }
        }
      }
    } finally {
      setOpening(false);
      if (problems.length) setError(problems.join("\n"));
    }
  };

  // Restore from a snapshot, or copy settings between radios: both only fill the
  // target's draft and open it, so every change is reviewed before it's written.
  const showDraft = (system: "meshtastic" | "meshcore", id: string, what: string) => {
    pickSystem(system);
    if (system === "meshcore") mc.setCur(id); else setCur(id);
    setTab("program"); setError("");
    setNotice(`${what} Check the changes waiting, then Review and write.`);
  };
  const copyMt = (source: RadioState, targetId: string, wifi: boolean, what: string) => {
    const t = radios.find((r) => r.id === targetId);
    if (!t) return;
    setRadios((rs) => rs.map((r) => (r.id === targetId ? { ...r, draft: cloneDraft(source, t.read, { wifi }) } : r)));
    showDraft("meshtastic", targetId, what);
  };
  const copyMc = (source: McState, targetId: string, what: string) => {
    const t = mc.radios.find((r) => r.id === targetId);
    if (!t) return;
    try { mc.setDraft(targetId, cloneDraftMc(source, t.read)); showDraft("meshcore", targetId, what); }
    catch (e) { setNotice(String(e instanceof Error ? e.message : e)); }
  };
  const useSnapshot = async (s: SnapshotEntry, targetId: string) => {
    try {
      if ((s.system ?? "meshtastic") === "meshtastic") {
        const snap = (await api.loadSnapshot(s.file)).state;
        const t = radios.find((r) => r.id === targetId);
        if (!t) return;
        if (snap.node_id === t.read.node_id) {
          setRadios((rs) => rs.map((r) => (r.id === targetId ? { ...r, draft: restoreDraft(snap, t.read) } : r)));
          showDraft("meshtastic", targetId, `Snapshot "${s.label}" loaded.`);
        } else copyMt(snap, targetId, false, `Settings from ${s.name || s.node_id}'s snapshot copied in.`);
      } else {
        const snap = (await api.mcLoadSnapshot(s.file)).meshcore;
        const t = mc.radios.find((r) => r.id === targetId);
        if (!t) return;
        if (snap.node_id === t.read.node_id) { mc.setDraft(targetId, restoreDraftMc(snap, t.read)); showDraft("meshcore", targetId, `Snapshot "${s.label}" loaded.`); }
        else copyMc(snap, targetId, `Settings from ${s.name || s.node_id}'s snapshot copied in.`);
      }
    } catch (e) { setNotice(String(e instanceof Error ? e.message : e)); }
  };
  // Templates: a radio's settings without anything secret, to share or reuse.
  const saveTemplate = async () => {
    if (!radio) return;
    const name = `${String(radio.read.owner.long_name || radio.read.node_id)} settings`;
    const path = await pickExport(name, "forgetemplate", "Forge template");
    if (!path) return;
    try { await api.exportSave(path, JSON.stringify(makeTemplate(radio.read, name), null, 1)); setNotice(`Template saved: ${path}. It has no names, keys, passwords or Wi-Fi details, so it's safe to share.`); }
    catch (e) { setNotice(String(e)); }
  };
  const useTemplate = async () => {
    if (!radio) return;
    const path = await pickTemplate();
    if (!path) return;
    try {
      const t: unknown = JSON.parse(await api.exportLoad(path));
      if (!isTemplate(t)) throw new Error("That file isn't a Forge template.");
      const { draft, needKeys } = applyTemplate(t, radio.read);
      setRadios((rs) => rs.map((r) => (r.id === radio.id ? { ...r, draft } : r)));
      showDraft("meshtastic", radio.id, `Template "${t.name}" applied. This radio keeps its own name, keys and Wi-Fi.${needKeys.length ? ` Channel${needKeys.length === 1 ? "" : "s"} ${needKeys.join(", ")} need${needKeys.length === 1 ? "s" : ""} the group's key: enter it on Channels and keys.` : ""}`);
    } catch (e) { setNotice(String(e instanceof Error ? e.message : e)); }
  };

  const openRadios = [
    ...radios.map((r) => ({ id: r.id, system: "meshtastic" as const, nodeId: r.read.node_id, name: String(r.read.owner.long_name || r.read.node_id) })),
    ...mc.radios.map((r) => ({ id: r.id, system: "meshcore" as const, nodeId: r.read.node_id, name: r.read.settings.name || r.read.node_id })),
  ];

  const extra = useMemo(() => radio ? sectionGroups(Object.keys(radio.read.config), Object.keys(radio.read.module_config)) : { config: [], modules: [] }, [radio]);
  const allGroups: Group[] = [...START, ...extra.config, ...extra.modules];
  const g = allGroups.find((x) => x.id === group) ?? START[0];
  const dirty = (x: Group) => pending.some((c) =>
    x.special === "channels" ? c.path.startsWith("channel[") :
    x.section ? c.path.startsWith(`${x.section.area}.${x.section.key}.`) :
    x.picks?.some((p) => c.path === (p.area === "owner" ? `owner.${p.field}` : `${p.area}.${p.section}.${p.field}`)));
  const invalid = radio && schema ? countInvalid(schema, radio.draft, radio.read) : 0;
  const findings = useMemo(() => (radio ? doctorMt(radio.draft) : []), [radio]);
  const mcFindings = useMemo(() => (mc.radio ? doctorMc(mc.radio.draft, mc.radio.read.kind) : []), [mc.radio]);
  const owner = radio?.read.owner ?? {};
  const meta = radio?.read.metadata ?? {};
  const lora = radio?.read.config.lora ?? {};

  return (
    <div className="app">
      <header className="top">
        <div className="brand"><img src="/icon.png" alt="" />NOTORYX FORGE<span className="ver" title="Forge version">{__FORGE_VERSION__}</span></div>
        <nav className="tabs" aria-label="Workspaces">
          {(["radios", "program", "team", "fleet", "snapshots", "firmware"] as Tab[]).map((t) => (
            <button key={t} className={`tab${tab === t ? " on" : ""}`} onClick={() => setTab(t)} disabled={t === "program" && !(isMc ? mc.radio : radio)}>{t === "team" ? "Team kit" : t[0].toUpperCase() + t.slice(1)}</button>
          ))}
        </nav>
        <span className="sp" />
        <LookPicker />
        {!inApp && <span className="demo">Demo radio · example data</span>}
        <span className="off" title={fw.enabled ? "Settings and keys never leave this computer. Forge looks online for new firmware when it starts; switch that off on the Firmware tab." : "Nothing goes online."}>{fw.enabled ? "● Stays on this computer" : "● Offline · stays on this computer"}</span>
      </header>

      <div className="bar">
        <div className="seg proto" role="group" aria-label="Radio system">
          <button className={isMc ? "" : "on"} aria-pressed={!isMc} onClick={() => pickSystem("meshtastic")}>Meshtastic</button>
          <button className={isMc ? "on" : ""} aria-pressed={isMc} onClick={() => pickSystem("meshcore")}>MeshCore</button>
        </div>
        {isMc && mc.radios.length > 0 && (
          <select aria-label="Open MeshCore radio" value={mc.cur} onChange={(e) => { mc.setCur(e.target.value); setTab("program"); }}>
            {mc.radios.map((r) => <option key={r.id} value={r.id}>{r.read.settings.name || r.read.node_id} · {r.id}</option>)}
          </select>
        )}
        {!isMc && radios.length > 0 && (
          <select aria-label="Open radio" value={cur} onChange={(e) => { setCur(e.target.value); setTab("program"); }}>
            {radios.map((r) => <option key={r.id} value={r.id}>{String(r.read.owner.long_name ?? r.read.node_id)} · {r.id}</option>)}
          </select>
        )}
        <button className="btn" onClick={() => setTab("radios")}>+ Add radio</button>
        <span className="sp" />
        {tab === "program" && isMc && <McBar mc={mc} onReview={() => setMcReview(true)} />}
        {tab === "program" && !isMc && radio && <>
          <button className="btn" onClick={discard} disabled={!pending.length}>Discard edits</button>
          <button className="btn" onClick={readAgain} disabled={busy}>{busy ? "Reading…" : "Read again"}</button>
          <button className="btn hot" onClick={openReview} disabled={!pending.length || invalid > 0}>
            {invalid ? `Fix ${invalid} field${invalid === 1 ? "" : "s"} first` : `Review ${pending.length} change${pending.length === 1 ? "" : "s"}`}
          </button>
        </>}
      </div>

      <NewFirmwareBanner fw={fw} updatable={due.length} onUpdateAll={() => setUpdating(due)} />
      {notice && tab === "program" && <div className="fwstrip ok"><span>{notice}</span><button className="btn small" onClick={() => setNotice("")}>OK</button></div>}
      {tab === "radios" && <div className="main" style={{ gridTemplateColumns: "1fr" }}><ConnectView system={system} onConnect={connect} busy={isMc ? mc.busy : busy} error={isMc ? mc.error : error}
          open={Object.fromEntries([...radios.map((r) => [r.id, String(r.read.owner.long_name ?? r.read.node_id)]), ...mc.radios.map((r) => [r.id, `${r.read.settings.name || r.read.node_id} (MeshCore)`])])}
          onShow={(id) => { const m = mc.radios.some((r) => r.id === id); pickSystem(m ? "meshcore" : "meshtastic"); if (m) mc.setCur(id); else setCur(id); setTab("program"); }} /></div>}
      {tab === "team" && isMc && <div className="main" style={{ gridTemplateColumns: "1fr" }}><McTeam mc={mc} skipPorts={radios.map((r) => r.id)} /></div>}
      {tab === "program" && isMc && mc.radio && <McProgram mc={mc} firmware={<>
        <DoctorCard findings={mcFindings} onFix={(f) => { const r = mc.radio!; const d = { ...r.draft, settings: { ...r.draft.settings }, channels: r.draft.channels.map((c) => ({ ...c })) }; f.fix?.apply(d); mc.setDraft(r.id, d); }} />
        <CopyToRadio system="meshcore" others={openRadios.filter((o) => o.system === "meshcore" && o.id !== mc.radio!.id)} onCopy={(to) => copyMc(mc.radio!.read, to, `Settings from ${mc.radio!.read.settings.name || mc.radio!.read.node_id} copied in.`)} />
        {fwMatch[mc.radio.id] && <FirmwareStatus system="meshcore" nodeId={mc.radio.read.node_id} match={fwMatch[mc.radio.id]} onUpdate={() => updateOne(mc.radio!.id)} onPicked={() => setPicked((n) => n + 1)} />}
      </>} />}
      {tab === "program" && isMc && !mc.radio && <div className="main" style={{ gridTemplateColumns: "1fr" }}><div className="page"><p className="sub">No MeshCore radio is open. Open one on the Radios tab.</p></div></div>}
      {tab === "team" && !isMc && schema && <div className="main" style={{ gridTemplateColumns: "1fr" }}>
        <TeamView schema={schema} members={radios} nums={kitNums} setNums={setKitNums} kit={kit} setKit={setKit}
          onWritten={written} onOpenAll={openAll} opening={opening} />
        {error && <div className="page" style={{ paddingTop: 0 }}><div className="errbox" style={{ whiteSpace: "pre-line" }}>{error}</div></div>}
      </div>}
      {tab === "fleet" && <div className="main" style={{ gridTemplateColumns: "1fr" }}><FleetView packVersions={Object.fromEntries((fw.pack?.manifest.systems ?? []).map((s) => [s.system, s.version]))} /></div>}
      {tab === "snapshots" && <div className="main" style={{ gridTemplateColumns: "1fr" }}><SnapshotsView radios={openRadios} onUse={useSnapshot} /></div>}
      {tab === "firmware" && <div className="main" style={{ gridTemplateColumns: "1fr", alignContent: "start" }}>
        <UpdatesCard fw={fw} items={updateItems} others={notUpdatable} onOpenAll={openEverything} opening={opening} onUpdate={setUpdating} />
        {error && <div className="page" style={{ paddingTop: 8, paddingBottom: 0 }}><div className="errbox" style={{ whiteSpace: "pre-line" }}>{error}</div></div>}
        <FirmwareView key={fw.pack?.manifest.id} mine={updateItems.map((i) => ({ system: i.system, board: i.match.target.board, variant: i.match.target.variant, name: i.name }))} />
      </div>}
      {tab === "program" && !isMc && radio && schema && (
        <div className="main">
          <aside className="bench">
            <div className="card">
              <div className="lbl">On the bench</div>
              <div style={{ fontFamily: "var(--f-head)", fontSize: 17, fontWeight: 600, marginTop: 6 }}>{String(owner.long_name || radio.read.node_id)}</div>
              <div className="kv">
                <span>Node</span><span>{radio.read.node_id}</span>
                {radio.read.via && <><span>Reached</span><span title="Read and written over the mesh">over the mesh via {radio.read.via}</span></>}
                <span>Firmware</span><span>{String(meta.firmware_version ?? "—")}</span>
                <span>Hardware</span><span>{String(meta.hw_model ?? owner.hw_model ?? "—")}</span>
                <span>Region</span><span>{String(lora.region ?? "—")}</span>
                <span>Preset</span><span>{String(lora.modem_preset ?? "—").replace(/_/g, " ")}</span>
                <span>Channels</span><span>{radio.read.channels.filter((c) => c.role !== "DISABLED").length} of {radio.read.channels.length}</span>
              </div>
              <CopyToRadio system="meshtastic" others={openRadios.filter((o) => o.system === "meshtastic" && o.id !== radio.id)} onCopy={(to, wifi) => copyMt(radio.read, to, wifi, `Settings from ${String(owner.long_name || radio.read.node_id)} copied in.`)} />
              {fwMatch[radio.id] && <FirmwareStatus system="meshtastic" nodeId={radio.read.node_id} match={fwMatch[radio.id]} onUpdate={() => updateOne(radio.id)} onPicked={() => setPicked((n) => n + 1)} />}
              <div className="row" style={{ flexWrap: "wrap", justifyContent: "flex-start" }}>
                <button className="btn small" onClick={saveTemplate} disabled={!inApp} title="Save these settings without names, keys or passwords, to share or reuse">Save as template…</button>
                <button className="btn small" onClick={useTemplate} disabled={!inApp} title="Lay a saved template over this radio; you review before writing">Apply template…</button>
                <button className="btn small" onClick={() => close(radio.id)}>Close radio</button>
              </div>
            </div>
            {!radio.read.via && <RemoteAdminCard via={radio.id} radio={radio.read} onOpened={(id, state) => { setRadios((rs) => [...rs.filter((r) => r.id !== id), { id, read: state, draft: draftOf(state) }]); setCur(id); }} />}
            <input type="search" id="find" placeholder="Search every setting" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQuery("")} />
            <nav className="tree" aria-label="Settings">
              <div className="lbl">Start here</div>
              {START.map((x) => <NodeBtn key={x.id} g={x} on={!query.trim() && x.id === g.id} dirty={dirty(x)} pick={(id) => { setGroup(id); setQuery(""); }} />)}
              <div className="lbl" style={{ marginTop: 10 }}>Radio settings</div>
              {extra.config.map((x) => <NodeBtn key={x.id} g={x} on={!query.trim() && x.id === g.id} dirty={dirty(x)} pick={(id) => { setGroup(id); setQuery(""); }} />)}
              <div className="lbl" style={{ marginTop: 10 }}>Modules</div>
              {extra.modules.map((x) => <NodeBtn key={x.id} g={x} on={!query.trim() && x.id === g.id} dirty={dirty(x)} pick={(id) => { setGroup(id); setQuery(""); }} />)}
            </nav>
          </aside>
          <main className="editor">
            {error && <div className="errbox" style={{ whiteSpace: "pre-line", marginBottom: 12 }}>{error} <button className="btn small" onClick={() => setError("")}>OK</button></div>}
            {query.trim()
              ? <SearchView c={{ schema, read: radio.read, draft: radio.draft, query: query.trim(), set }} groups={allGroups} onOpen={(id) => { setGroup(id); setQuery(""); }} />
              : <GroupView c={{ schema, read: radio.read, draft: radio.draft, query, set, replace: (fn) => setRadios((rs) => rs.map((r) => (r.id === cur ? { ...r, draft: fn(r.draft) } : r))) }} g={g} />}
          </main>
          <aside className="tray">
            <div className="lbl">Changes waiting</div>
            <ChangeList changes={pending} />
            <DoctorCard findings={findings} onFix={(f) => update((d) => f.fix?.apply(d))} />
            <div className="card" style={{ background: "var(--ink)" }}>
              <div className="lbl">Checks</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 8 }}>
                <div className={`check${invalid ? " bad" : ""}`}><i>{invalid ? "!" : "✓"}</i>{invalid ? `${invalid} value(s) out of range` : "Every value within the radio's limits"}</div>
                <div className="check"><i>✓</i>Hidden fields (Wi-Fi password, private key) go back unchanged</div>
                <div className="check"><i>✓</i>Written in one transaction, then read back</div>
              </div>
            </div>
          </aside>
        </div>
      )}

      <div className="log" aria-live="polite" aria-label="Activity">
        {log.length === 0 && <div><span className="t">--:--:--</span><span>ready</span><span>Nothing has touched a radio yet.</span></div>}
        {log.map((l, i) => <div key={i}><span className="t">{l.at}</span><span className={`lv-${l.level}`}>{l.level.toUpperCase()}</span><span>{l.msg}</span></div>)}
        <span id="log-end" />
      </div>

      {mcReview && isMc && mc.radio && <McReview mc={mc} onClose={() => setMcReview(false)} />}
      {updating && fw.pack && <UpdateSheet pack={fw.pack} items={updating} onClosed={closedForUpdate} onReopened={reopenedAfterUpdate} onClose={() => setUpdating(null)} />}
      {review && radio && (
        <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="rv-h" onKeyDown={(e) => e.key === "Escape" && !review.writing && setReview(null)}>
          <div className="modal">
            <h2 id="rv-h">{review.result ? (review.result.verified ? "Done. The radio matches." : "Written, but not everything stuck") : `Write to ${String(owner.long_name || radio.read.node_id)}?`}</h2>
            <p className="sub" style={{ margin: "0 0 10px" }}>
              {review.result ? (review.result.verified ? "A snapshot of the new settings is saved. Earlier snapshots are kept." : "The radio reported different values for the fields below. It may have refused them, or needs a restart.")
                : radio.read.via
                  ? `These go over the mesh through ${radio.read.via}, in one transaction. Changing the region, preset or channels can cut this radio off from the mesh: change those in person.`
                  : "These go in one transaction. Nothing is written until you press Write."}
            </p>
            {!review.result && <ChangeList changes={review.changes} />}
            {review.result && !review.result.verified && <ChangeList changes={review.result.mismatches} label="Radio reports" />}
            {review.result && (
              <div className="res">
                <div><span className="lbl">Messages</span><b>{review.result.written}</b></div>
                <div><span className="lbl">Read back</span><b>{review.changes.length - review.result.mismatches.length} of {review.changes.length}</b></div>
                <div className={review.result.verified ? "good" : "poor"}><span className="lbl">Result</span><b>{review.result.verified ? "Matches" : "Check"}</b></div>
              </div>
            )}
            {review.error && <div className="errbox" style={{ marginTop: 10 }}>{review.error}</div>}
            <div className="row">
              {!review.result && <button className="btn" disabled={review.writing} onClick={() => setReview(null)}>Cancel</button>}
              {!review.result && <button className="btn hot" disabled={review.writing || !review.changes.length} onClick={doWrite}>{review.writing ? "Writing and reading back…" : "Write and verify"}</button>}
              {review.result && <button className="btn" onClick={() => setReview(null)}>Close</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function NodeBtn({ g, on, dirty, pick }: { g: Group; on: boolean; dirty: boolean; pick: (id: string) => void }) {
  return <button className={`node${on ? " on" : ""}`} onClick={() => pick(g.id)}><span>{g.title}</span>{dirty && <span className="dot" aria-label="changed" />}</button>;
}

function countInvalid(schema: Schema, d: Plan, r: RadioState): number {
  // Only values you changed are judged: radios often store 0 for "use the default".
  let n = 0;
  const walk = (msg: string, o: Obj, was: Obj) => {
    for (const f of schema.messages[msg] ?? []) {
      const v = o?.[f.name];
      const w = was?.[f.name];
      if (f.kind === "message" && !f.repeated && f.message && v && typeof v === "object") walk(f.message, v as Obj, (w ?? {}) as Obj);
      else if (v !== undefined && JSON.stringify(v) !== JSON.stringify(w) && validate(f, v)) n++;
    }
  };
  for (const [k, v] of Object.entries(d.config)) walk(schema.sections[`config.${k}`], v, r.config[k] ?? {});
  for (const [k, v] of Object.entries(d.module_config)) walk(schema.sections[`module_config.${k}`], v, r.module_config[k] ?? {});
  if (d.owner) walk("User", d.owner, r.owner);
  return n;
}
