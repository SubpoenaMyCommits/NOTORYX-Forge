// One-click firmware updates: new packs from the releases page, and updating
// open radios to the pack's firmware while keeping their settings.
import { useCallback, useEffect, useState } from "react";
import { api, onFlash, onPackDownload, type PackDownload } from "./api";
import type { McState } from "./mc";
import type { EspProgress, FirmwareTarget, Pack, RadioState } from "./types";
import { compareVersions, isMatch, newerFirmware, remember, type Latest, type NoMatch, type UpdateMatch } from "./updates";

const MB = (n: number) => `${Math.round(n / 1048576)} MB`;
const sysName = (s: string) => (s === "meshtastic" ? "Meshtastic" : "MeshCore");
const CHECK_KEY = "forge.checkFirmware";

export function checkingEnabled(): boolean {
  try { return localStorage.getItem(CHECK_KEY) !== "off"; } catch { return true; }
}

/** The firmware pack Forge uses, plus the newest one online. */
export function useFirmware() {
  const [pack, setPack] = useState<Pack | null>(null);
  const [latest, setLatest] = useState<Latest | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [enabled, setEnabledState] = useState(checkingEnabled);
  const [download, setDownload] = useState<PackDownload | null>(null);
  const [downloadError, setDownloadError] = useState("");
  const [dismissed, setDismissed] = useState(false);

  const reload = useCallback(() => api.firmwarePacks().then((p) => setPack(p[0] ?? null)).catch(() => setPack(null)), []);
  const check = useCallback(async () => {
    setChecking(true); setCheckError("");
    try { setLatest(await api.firmwareLatest()); } catch (e) { setCheckError(String(e)); } finally { setChecking(false); }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  // Look once at start, quietly, if allowed. Offline is fine: the error just stays out of the way.
  useEffect(() => { if (checkingEnabled()) check(); }, [check]);
  useEffect(() => onPackDownload(setDownload), []);

  const setEnabled = (on: boolean) => {
    setEnabledState(on);
    try { localStorage.setItem(CHECK_KEY, on ? "on" : "off"); } catch { /* private window */ }
  };
  const newer = latest ? newerFirmware(latest, pack) : [];
  const get = async () => {
    if (!latest) return;
    setDownloadError(""); setDownload({ done: 0, total: latest.size, stage: "downloading" });
    try { await api.firmwareDownload(latest); await reload(); }
    catch (e) { setDownloadError(String(e)); setDownload(null); }
  };
  return { pack, reload, latest, newer, check, checking, checkError, enabled, setEnabled, download, downloadError, get, dismissed, dismiss: () => setDismissed(true) };
}
export type FirmwareApi = ReturnType<typeof useFirmware>;

/** The strip under the toolbar when newer firmware is out. */
export function NewFirmwareBanner({ fw, updatable, onUpdateAll }: { fw: FirmwareApi; updatable: number; onUpdateAll: () => void }) {
  const d = fw.download;
  if (d && d.stage !== "done") {
    const pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
    return (
      <div className="fwstrip" aria-live="polite">
        <span>{d.stage === "checking" ? "Checking every file in the new firmware pack…" : `Downloading the new firmware pack · ${MB(d.done)} of ${MB(d.total)}`}</span>
        <div className="bar-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} style={{ flex: 1, maxWidth: 320, marginTop: 0 }}><div className="bar-fill" style={{ width: `${d.stage === "checking" ? 100 : pct}%` }} /></div>
      </div>
    );
  }
  if (d?.stage === "done" && updatable > 0) {
    return (
      <div className="fwstrip ok">
        <span>✓ New firmware is ready. {updatable} open radio{updatable === 1 ? " has" : "s have"} an update.</span>
        <button className="btn small hot" onClick={onUpdateAll}>Update {updatable === 1 ? "it" : `all ${updatable}`}</button>
      </div>
    );
  }
  if (!fw.newer.length || fw.dismissed || !fw.latest) return fw.downloadError ? <div className="fwstrip bad">{fw.downloadError}</div> : null;
  return (
    <div className="fwstrip">
      <span><b>New firmware:</b> {fw.newer.map((n) => `${sysName(n.system)} ${n.version}${n.have ? ` (you have ${n.have})` : ""}`).join(" · ")}</span>
      <button className="btn small hot" onClick={fw.get}>Download ({MB(fw.latest.size)})</button>
      <button className="btn small" onClick={fw.dismiss}>Not now</button>
      {fw.downloadError && <span className="bad">{fw.downloadError}</span>}
    </div>
  );
}

/** Firmware line and update button for the radio on the bench. */
export function FirmwareStatus({ system, nodeId, match, onUpdate, onPicked }: {
  system: "meshtastic" | "meshcore"; nodeId: string; match: UpdateMatch | NoMatch; onUpdate: () => void; onPicked: () => void;
}) {
  const [pick, setPick] = useState("");
  if (!isMatch(match)) {
    if (!match.candidates?.length) return <p className="sub" style={{ margin: "8px 0 0" }}>{match.reason}</p>;
    const key = (t: FirmwareTarget) => `${t.board}|${t.variant ?? ""}`;
    return (
      <div style={{ marginTop: 8 }}>
        <p className="sub" style={{ margin: "0 0 6px" }}>{match.reason}</p>
        <div className="row" style={{ marginTop: 0 }}>
          <select aria-label="Firmware build for this radio" value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
            <option value="">Choose a build…</option>
            {match.candidates.map((t) => <option key={key(t)} value={key(t)}>{t.name ?? t.board}{t.variant ? ` · ${t.variant.replace(/_/g, " ")}` : ""}</option>)}
          </select>
          <button className="btn small" disabled={!pick} onClick={() => { const t = match.candidates!.find((c) => key(c) === pick); if (t) { remember(system, nodeId, t); onPicked(); } }}>Use</button>
        </div>
      </div>
    );
  }
  const via = match.how === "esp" ? "over USB" : "through the board's update drive";
  if (match.status === "update") {
    return (
      <div style={{ marginTop: 8 }}>
        <button className="btn hot" style={{ width: "100%" }} onClick={onUpdate}>Update firmware</button>
        <p className="sub" style={{ margin: "6px 0 0" }}><span className="mono">{match.installed} → {match.available}</span><br />Keeps settings and keys. Installs {via}.</p>
      </div>
    );
  }
  return <p className="sub" style={{ margin: "8px 0 0" }}>{match.status === "current" ? `✓ Up to date with Forge's firmware pack (${match.available}).` : match.status === "radio-newer" ? `The radio runs newer firmware than Forge's pack (${match.available}).` : "Forge couldn't tell which firmware version the radio runs."}</p>;
}

export interface UpdateItem {
  id: string;
  system: "meshtastic" | "meshcore";
  name: string;
  match: UpdateMatch;
  /** What to compare afterwards to show the settings came through. */
  before: string;
}

type Step = { state: "waiting" | "updating" | "reset" | "restarting" | "done" | "failed"; msg?: string; pct?: number };

/** What should come through an update unchanged, as one string. */
export function keepPrint(system: string, st: RadioState | McState): string {
  if (system === "meshtastic") {
    const s = st as RadioState;
    return JSON.stringify([s.owner.long_name, s.config.lora?.region, s.config.lora?.modem_preset, s.channels.map((c) => [c.role, (c.settings as Record<string, unknown> | undefined)?.name, (c.settings as Record<string, unknown> | undefined)?.psk])]);
  }
  const m = st as McState;
  return JSON.stringify([m.settings.name, m.settings.radio, m.channels.map((c) => [c.name, c.secret])]);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Update one or more open radios, one after another. Each radio is closed,
 * updated, waited for, opened again and checked: new version, same settings.
 */
export function UpdateSheet({ pack, items, onClosed, onReopened, onClose }: {
  pack: Pack; items: UpdateItem[];
  onClosed: (it: UpdateItem) => void;
  onReopened: (it: UpdateItem, state: RadioState | McState) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<Record<string, boolean>>(() => Object.fromEntries(items.map((i) => [i.id, true])));
  const [steps, setSteps] = useState<Record<string, Step>>({});
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [cur, setCur] = useState("");
  const set = (id: string, s: Step) => setSteps((x) => ({ ...x, [id]: s }));
  useEffect(() => onFlash((p: EspProgress) => {
    if (cur && p.stage === "writing" && p.total) setSteps((x) => ({ ...x, [cur]: { state: "updating", msg: "Writing the update", pct: Math.round((p.done / p.total) * 100) } }));
  }), [cur]);

  const reopen = async (it: UpdateItem, port: string) => {
    const until = Date.now() + 150_000;
    let last = "";
    await wait(4000);
    while (Date.now() < until) {
      try {
        if (it.system === "meshtastic") return (await api.connect({ kind: "serial", port })).state;
        return (await api.mcConnect({ kind: "serial", port })).state;
      } catch (e) { last = String(e); }
      await wait(3000);
    }
    throw new Error(`The radio didn't come back on ${port}. ${last}`);
  };

  const one = async (it: UpdateItem) => {
    setCur(it.id);
    set(it.id, { state: "updating", msg: it.match.how === "esp" ? "Putting the board in update mode…" : "Asking the radio to switch to update mode…" });
    const t = it.match.target;
    const r = await api.firmwareUpdate(it.id, it.system, pack.root, t.board, t.variant ?? null);
    onClosed(it);
    if (r.method === "needs_reset") {
      set(it.id, { state: "reset", msg: `Double-tap the reset button on ${it.name} now. Forge is watching for its update drive.` });
      const uf2 = t.files.find((f) => f.part === "uf2")!;
      const until = Date.now() + 180_000;
      let drive = null;
      while (!drive && Date.now() < until) { drive = (await api.uf2Drives())[0] ?? null; if (!drive) await wait(1000); }
      if (!drive) throw new Error("No board in update mode showed up. Double-tap reset and use the Firmware tab, or try again.");
      set(it.id, { state: "updating", msg: `Copying the update to ${drive.name}…` });
      await api.flashUf2(pack.root, uf2.file, uf2.sha256, drive.path);
    }
    set(it.id, { state: "restarting", msg: "Waiting for the radio to restart and opening it again…" });
    const st = await reopen(it, r.port);
    onReopened(it, st);
    const now = it.system === "meshtastic" ? String((st as RadioState).metadata.firmware_version ?? "") : (st as McState).firmware;
    const sameVersion = compareVersions(now, it.match.available) === 0;
    const kept = keepPrint(it.system, st) === it.before;
    if (!sameVersion) set(it.id, { state: "failed", msg: `The radio came back on ${now || "an unknown version"}, not ${it.match.available}.` });
    else set(it.id, { state: "done", msg: `Now on ${now}. ${kept ? "Name, region, channels and keys are unchanged." : "Some settings look different: check them before using the radio."}` });
  };

  const go = async () => {
    setRunning(true);
    for (const it of items.filter((i) => chosen[i.id])) {
      try { await one(it); } catch (e) { set(it.id, { state: "failed", msg: String(e) }); }
    }
    setCur(""); setRunning(false); setFinished(true);
  };
  const n = items.filter((i) => chosen[i.id]).length;
  const label: Record<Step["state"], string> = { waiting: "", updating: "Updating", reset: "Needs you", restarting: "Restarting", done: "Done", failed: "Problem" };

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="up-h" onKeyDown={(e) => e.key === "Escape" && !running && onClose()}>
      <div className="modal" style={{ width: "min(640px, 100%)" }}>
        <h2 id="up-h">{finished ? "Firmware update finished" : items.length === 1 ? `Update ${items[0].name}?` : `Update ${items.length} radios?`}</h2>
        {!running && !finished && <p className="sub" style={{ margin: "0 0 10px" }}>Each radio keeps its settings, keys and node list. Forge checks every file's checksum first, updates the radios one at a time, then opens each one again to confirm the new version. Keep them plugged in until this says Done.</p>}
        <div className="uplist">
          {items.map((it) => {
            const s = steps[it.id];
            return (
              <div key={it.id} className={`upitem ${s?.state ?? ""}`}>
                {!running && !finished && items.length > 1 && <input type="checkbox" aria-label={`Update ${it.name}`} checked={!!chosen[it.id]} onChange={(e) => setChosen((c) => ({ ...c, [it.id]: e.target.checked }))} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div><b>{it.name}</b> <span className="sub">· {sysName(it.system)} · {it.match.target.name ?? it.match.target.board}</span></div>
                  <div className="mono sub">{it.match.installed || "unknown"} → {it.match.available} · {it.match.how === "esp" ? "over USB" : "update drive"}</div>
                  {s?.msg && <div className={s.state === "failed" ? "bad" : s.state === "reset" ? "heat" : "sub"} style={{ marginTop: 4 }}>{s.msg}</div>}
                  {s?.state === "updating" && s.pct !== undefined && <div className="bar-track"><div className="bar-fill" style={{ width: `${s.pct}%` }} /></div>}
                </div>
                {s && s.state !== "waiting" && <span className={`pill ${s.state === "done" ? "cool" : s.state === "failed" ? "bad" : "heat"}`}>{label[s.state]}</span>}
              </div>
            );
          })}
        </div>
        <div className="row">
          <button className="btn" onClick={onClose} disabled={running}>{finished ? "Close" : "Cancel"}</button>
          {!finished && <button className="btn hot" onClick={go} disabled={running || n === 0}>{running ? "Updating…" : n === 1 ? "Update" : `Update ${n} radios`}</button>}
        </div>
      </div>
    </div>
  );
}

/** Firmware tab card: online checks, and every open radio's update status. */
export function UpdatesCard({ fw, items, others, onOpenAll, opening, onUpdate }: {
  fw: FirmwareApi; items: UpdateItem[]; others: { name: string; why: string }[]; onOpenAll: () => void; opening: boolean; onUpdate: (items: UpdateItem[]) => void;
}) {
  const due = items.filter((i) => i.match.status === "update");
  return (
    <div className="page" style={{ paddingBottom: 0 }}>
      <div className="card">
        <div className="lbl">Updates</div>
        <div className="row" style={{ justifyContent: "flex-start", marginTop: 8, flexWrap: "wrap" }}>
          <button className="btn hot" disabled={!due.length} onClick={() => onUpdate(due)}>{due.length ? `Update ${due.length === 1 ? "1 radio" : `all ${due.length} radios`}` : "All open radios are up to date"}</button>
          <button className="btn" onClick={onOpenAll} disabled={opening}>{opening ? "Opening…" : "Open every plugged-in radio"}</button>
          <button className="btn" onClick={fw.check} disabled={fw.checking}>{fw.checking ? "Checking…" : "Check for new firmware"}</button>
        </div>
        {items.length > 0 && (
          <div className="uplist" style={{ marginTop: 10 }}>
            {items.map((it) => (
              <div key={it.id} className="upitem">
                <div style={{ flex: 1 }}><b>{it.name}</b> <span className="sub">· {sysName(it.system)} · {it.match.target.name ?? it.match.target.board}</span></div>
                <span className="mono sub">{it.match.installed || "?"}</span>
                <span className={`pill ${it.match.status === "update" ? "heat" : "cool"}`}>{it.match.status === "update" ? `→ ${it.match.available}` : it.match.status === "current" ? "Up to date" : "Newer than pack"}</span>
              </div>
            ))}
          </div>
        )}
        {others.map((o) => <p key={o.name} className="sub" style={{ margin: "6px 0 0" }}><b>{o.name}:</b> {o.why}</p>)}
        <p className="sub" style={{ margin: "10px 0 0" }}>
          {fw.latest ? (fw.newer.length ? `Newer firmware is available online (${fw.latest.pack_id}).` : "Forge's firmware is the newest published.") : fw.checkError ? "Couldn't check online just now; everything else works offline." : ""}
        </p>
        <label className="tick" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={fw.enabled} onChange={(e) => fw.setEnabled(e.target.checked)} />
          Check for new firmware when Forge starts. Needs internet; Forge fetches one small file listing the newest pack and sends nothing about you or your radios.
        </label>
      </div>
    </div>
  );
}
