import { useEffect, useMemo, useState } from "react";
import { api, inApp, pickFile } from "./api";
import type { BleRadio, FirmwareTarget, Pack, PortInfo, SnapshotEntry, Target, Uf2Drive } from "./types";
import { EspFlashSheet } from "./Flash";
import { meshcorePowerNote } from "./fwNotes";

/** Boards Forge doesn't flash over serial yet. */
const NO_ESP_FLASH = ["rak11200"];
const isEsp = (t: FirmwareTarget) => (t.platform ?? "").startsWith("esp32") || t.files.some((f) => f.part === "merged");

const NAMES_KEY = "forge.portNames";

/** Remember which radio was last read on each port, so identical USB names can be told apart. */
export function rememberPortName(port: string, name: string) {
  try {
    const m = JSON.parse(localStorage.getItem(NAMES_KEY) ?? "{}");
    m[port] = name;
    localStorage.setItem(NAMES_KEY, JSON.stringify(m));
  } catch { /* nothing to remember with */ }
}

function lastNames(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(NAMES_KEY) ?? "{}"); } catch { return {}; }
}

export function ConnectView({ system = "meshtastic", onConnect, onShow, open, busy, error }: {
  system?: "meshtastic" | "meshcore";
  onConnect: (t: Target) => void;
  onShow: (id: string) => void;
  open: Record<string, string>;
  busy: boolean;
  error: string;
}) {
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const last = useMemo(lastNames, [open]);
  const [host, setHost] = useState("");
  const [ble, setBle] = useState<BleRadio[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [bleErr, setBleErr] = useState("");
  const bleScan = () => { setScanning(true); setBleErr(""); api.bleScan(6).then(setBle).catch((e) => { setBle([]); setBleErr(String(e)); }).finally(() => setScanning(false)); };
  const bleShown = (ble ?? []).filter((b) => b.system === system);
  const scan = () => api.listPorts().then(setPorts).catch(() => setPorts([]));
  useEffect(() => { scan(); }, []);
  return (
    <div className="page">
      <div className="connect">
        <div>
          <div className="lbl">Radios</div>
          <h1>Plug in a radio</h1>
          <p className="sub">{system === "meshcore"
            ? "Connect a MeshCore radio by USB cable: companion, repeater or room server. Forge works out which firmware it runs, reads every setting and saves a snapshot before you change anything. Wi-Fi companion radios can be reached by IP address."
            : "Connect a Meshtastic radio by USB cable, or enter the IP address of one on your Wi-Fi. Forge reads every setting and saves a snapshot before you change anything. You can open several radios at once."}</p>
        </div>
        {error && <div className="errbox">{error}</div>}
        <div className="ports">
          {ports.length === 0 && <p className="empty">No USB radios found. Check the cable is a data cable, then press Rescan.</p>}
          {ports.map((p) => {
            const isOpen = p.port in open;
            const name = open[p.port] ?? last[p.port];
            return (
              <div className={`port${isOpen ? " open" : ""}`} key={p.port}>
                <div>
                  <div>
                    {name ? <b>{name}</b> : p.label}
                    {isOpen && <span className="pill cool" style={{ marginLeft: 8 }}>● open</span>}
                    {p.likely_radio && <span className="pill" style={{ marginLeft: 8 }}>{name ? p.label : "radio chip"}</span>}
                  </div>
                  <small>{p.port}{name && !isOpen ? " · last read here" : ""}</small>
                </div>
                {isOpen
                  ? <button className="btn" onClick={() => onShow(p.port)}>Show settings</button>
                  : <button className="btn" disabled={busy} onClick={() => onConnect({ kind: "serial", port: p.port })}>{busy ? "Reading…" : "Open and read"}</button>}
              </div>
            );
          })}
        </div>
        <div className="row" style={{ justifyContent: "flex-start" }}>
          <button className="btn" onClick={scan}>↻ Rescan</button>
        </div>
        <div className="card">
          <div className="lbl">Wi-Fi or Ethernet radio</div>
          <form className="row" style={{ justifyContent: "flex-start" }} onSubmit={(e) => { e.preventDefault(); const [h, pt] = host.trim().split(":"); if (h) onConnect({ kind: "tcp", host: h, port: pt ? Number(pt) : system === "meshcore" ? 5000 : null }); }}>
            <input type="text" id="tcp-host" placeholder="192.168.1.50" value={host} onChange={(e) => setHost(e.target.value)} style={{ flex: 1 }} />
            <button className="btn" disabled={busy || !host.trim()}>Connect</button>
          </form>
        </div>
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between", marginTop: 0 }}>
            <div className="lbl">Bluetooth radio <span className="pill heat" style={{ marginLeft: 6 }}>Experimental</span></div>
            <button className="btn small" onClick={bleScan} disabled={scanning || busy}>{scanning ? "Looking…" : ble ? "Look again" : "Look for Bluetooth radios"}</button>
          </div>
          {bleErr && <div className="errbox" style={{ marginTop: 8 }}>{bleErr}</div>}
          {ble && !bleShown.length && !bleErr && <p className="empty">No {system === "meshcore" ? "MeshCore" : "Meshtastic"} radios heard. Make sure Bluetooth is on in the radio and it isn't connected to a phone.</p>}
          <div className="ports" style={{ marginTop: 8 }}>
            {bleShown.map((b) => {
              const label = `${b.name} (Bluetooth ${b.id.slice(-5)})`;
              const isOpen = Object.keys(open).some((k) => k === label || k === b.name);
              return (
                <div className={`port${isOpen ? " open" : ""}`} key={b.id}>
                  <div><div><b>{b.name}</b>{isOpen && <span className="pill cool" style={{ marginLeft: 8 }}>● open</span>}</div><small>{b.rssi != null ? `${b.rssi} dBm signal` : "signal unknown"}</small></div>
                  {isOpen ? <button className="btn" onClick={() => onShow(Object.keys(open).find((k) => k === label || k === b.name)!)}>Show settings</button>
                    : <button className="btn" disabled={busy} onClick={() => onConnect({ kind: "ble", id: b.id, name: b.name })}>{busy ? "Reading…" : "Connect and read"}</button>}
                </div>
              );
            })}
          </div>
          <p className="sub" style={{ marginTop: 8 }}>When you connect, your computer asks for the radio's PIN: 123456 unless it was changed, or the number on the radio's screen. On a Mac the request appears as a notification in the top-right corner: click it, then type the PIN within about 30 seconds. Checked on a Mac with Meshtastic and MeshCore radios; not yet on Windows or Linux, so USB is still the most reliable way. Meshtastic radios stop advertising over Bluetooth while a program has them open over USB.</p>
        </div>
        <p className="sub">{system === "meshcore" ? "MeshCore Wi-Fi companions listen on port 5000; add :port to use another." : "Meshtastic radios listen on port 4403; add :port to use another."} Switch between Meshtastic and MeshCore at the top.</p>
      </div>
    </div>
  );
}

export interface OpenRadio { id: string; system: "meshtastic" | "meshcore"; nodeId: string; name: string }

export function SnapshotsView({ nodeId, radios = [], onUse }: { nodeId?: string; radios?: OpenRadio[]; onUse?: (s: SnapshotEntry, targetId: string) => void }) {
  const [list, setList] = useState<SnapshotEntry[]>([]);
  const [copyTo, setCopyTo] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  useEffect(() => { api.snapshots(nodeId).then(setList).catch(() => setList([])); }, [nodeId]);
  const norm = (n: string) => n.replace(/^!/, "");
  const shown = list.filter((s) => !q.trim() || `${s.name ?? ""} ${s.node_id} ${s.label} ${s.system ?? "meshtastic"} ${new Date(s.read_at).toLocaleString()}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="page">
      <div className="lbl">Snapshots</div>
      <h1>Every read, kept on this computer</h1>
      <p className="sub">Forge saves a snapshot each time it reads a radio and after every write. They include channel keys, so they stay in your user folder and are never uploaded. <b>Restore</b> puts a radio back the way it was; <b>Copy</b> uses a snapshot as a template for another radio, which keeps its own name and keys. Both open the changes for review first.</p>
      {list.length > 0 && <div className="row" style={{ justifyContent: "flex-start", marginBottom: 10 }}>
        <input type="search" aria-label="Find snapshots" placeholder="Find by radio name, node or date" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, maxWidth: 360 }} />
        <span className="pill">{q.trim() ? `${shown.length} of ${list.length}` : `${list.length} snapshot${list.length === 1 ? "" : "s"}`}</span>
      </div>}
      {list.length === 0 ? <p className="empty">No snapshots yet. Read a radio to make the first one.</p> : shown.length === 0 ? <p className="empty">No snapshot matches "{q.trim()}".</p> : (
        <table className="fw">
          <thead><tr><th>When</th><th>Radio</th><th>Node</th><th>What</th>{onUse && <th>Use</th>}</tr></thead>
          <tbody>{shown.map((s) => {
            const sys = s.system ?? "meshtastic";
            const self = radios.find((r) => r.system === sys && norm(r.nodeId) === norm(s.node_id));
            const others = radios.filter((r) => r.system === sys && r !== self);
            return (
              <tr key={s.file}><td>{new Date(s.read_at).toLocaleString()}</td><td>{s.name || "—"}</td><td className="mono">{s.node_id}</td><td>{s.label}</td>
                {onUse && <td>
                  <div className="row" style={{ marginTop: 0, justifyContent: "flex-start", flexWrap: "wrap", gap: 6 }}>
                    {self && <button className="btn small" onClick={() => onUse(s, self.id)} title="Load this snapshot into the radio's editor; you review the changes before writing">Restore</button>}
                    {others.length > 0 && <>
                      <select aria-label="Copy this snapshot to" value={copyTo[s.file] ?? ""} onChange={(e) => setCopyTo((c) => ({ ...c, [s.file]: e.target.value }))}>
                        <option value="">Copy to…</option>
                        {others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                      </select>
                      <button className="btn small" disabled={!copyTo[s.file]} onClick={() => onUse(s, copyTo[s.file])}>Copy</button>
                    </>}
                    {!self && !others.length && <span className="sub">Open a {sys === "meshcore" ? "MeshCore" : "Meshtastic"} radio to use it</span>}
                  </div>
                </td>}
              </tr>
            );
          })}</tbody>
        </table>
      )}
    </div>
  );
}

/** Rows drawn at once in the firmware list; search narrows it. */
const SHOWN = 300;
const MB = (n: number) => `${(n / 1048576).toFixed(n > 10485760 ? 0 : 1)} MB`;

/** An open radio's firmware build, shown first on the Firmware tab. */
export interface MyBoard { system: "meshtastic" | "meshcore"; board: string; variant?: string; name: string }

export function FirmwareView({ mine = [] }: { mine?: MyBoard[] }) {
  const [packs, setPacks] = useState<Pack[]>([]);
  const [q, setQ] = useState("");
  const [sys, setSys] = useState<"meshtastic" | "meshcore">("meshtastic");
  const [drives, setDrives] = useState<Uf2Drive[]>([]);
  const [msg, setMsg] = useState("");
  const [esp, setEsp] = useState<FirmwareTarget | null>(null);
  const load = () => api.firmwarePacks().then(setPacks).catch(() => setPacks([]));
  useEffect(() => { load(); }, []);
  // Watch for a board in update mode, so Copy to board is only offered when there is one.
  useEffect(() => {
    const look = () => api.uf2Drives().then(setDrives).catch(() => setDrives([]));
    look();
    const t = setInterval(look, 3000);
    return () => clearInterval(t);
  }, []);
  const pack = packs[0];
  const system = pack?.manifest.systems.find((s) => s.system === sys);
  const owners = (t: FirmwareTarget) => mine.filter((m) => m.system === sys && m.board === t.board && (!m.variant || m.variant === t.variant)).map((m) => m.name);
  const rows = useMemo(() => {
    const hit = (system?.targets ?? []).filter((t) => `${t.board} ${t.name ?? ""} ${t.role ?? ""} ${t.variant ?? ""} ${t.platform ?? ""}`.toLowerCase().includes(q.toLowerCase()));
    // Builds for the radios you have open come first.
    const own = (t: FirmwareTarget) => mine.some((m) => m.system === sys && m.board === t.board && (!m.variant || m.variant === t.variant));
    return [...hit.filter(own), ...hit.filter((t) => !own(t))];
  }, [system, q, mine, sys]);
  const doImport = async () => {
    const f = await pickFile();
    if (!f) return;
    setMsg("Importing and checking every file…");
    api.importFirmware(f).then(() => { setMsg("Firmware pack imported."); load(); }).catch((e) => setMsg(String(e)));
  };
  const flash = async (file: string, sha: string, note?: string | null) => {
    const d = (await api.uf2Drives())[0];
    setDrives(d ? [d] : []);
    if (!d) { setMsg("No board in update mode. Double-tap the board's reset button so it shows up as a USB drive, then try again."); return; }
    setMsg(`Copying to ${d.name}…`);
    api.flashUf2(pack!.root, file, sha, d.path).then(() => setMsg(`Done. ${d.name} restarts into the new firmware by itself.${note ? ` ${note}` : ""}`)).catch((e) => setMsg(String(e)));
  };
  return (
    <div className="page">
      <div className="lbl">Firmware</div>
      <h1>Ready offline</h1>
      <p className="sub">Official Meshtastic and MeshCore firmware for every board, carried on this computer with a checksum for every file. No internet needed to flash.</p>
      {!pack ? (
        <div className="banner">No firmware pack found. {inApp ? "Import the NOTORYX Forge firmware pack (.zip) from the releases page or a USB stick." : ""}</div>
      ) : (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="kv" style={{ maxWidth: 520 }}>
            <span>Pack</span><span>{pack.manifest.id}</span>
            <span>Made</span><span>{new Date(pack.manifest.created).toLocaleDateString()}</span>
            <span>Where</span><span>{pack.source === "built-in" ? "Built into the app" : "Imported"}</span>
            {pack.manifest.systems.map((s) => [<span key={s.system + "a"}>{s.system === "meshtastic" ? "Meshtastic" : "MeshCore"}</span>, <span key={s.system + "b"}>{s.version} · {s.channel} · {s.targets.length} targets · {s.license}</span>])}
          </div>
        </div>
      )}
      <div className="row" style={{ justifyContent: "flex-start", marginBottom: 10 }}>
        <div className="seg proto"><button className={sys === "meshtastic" ? "on" : ""} onClick={() => setSys("meshtastic")}>Meshtastic</button><button className={sys === "meshcore" ? "on" : ""} onClick={() => setSys("meshcore")}>MeshCore</button></div>
        <input type="text" id="fw-q" placeholder="Find a board (rak4631, heltec, t1000)" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, maxWidth: 360 }} />
        <button className="btn" onClick={doImport} disabled={!inApp}>Import pack…</button>
        <span className="pill">{drives.length ? `Board in update mode: ${drives[0].name}` : "No board in update mode"}</span>
      </div>
      {msg && <div className="banner" style={{ marginBottom: 10 }}>{msg}</div>}
      {system?.system === "meshcore" && system.targets.some((t) => meshcorePowerNote(system.version, t)) && (
        <div className="banner" style={{ marginBottom: 10 }}>
          Solar and battery repeaters: MeshCore {system.version} ships with the nRF52 low-battery protection switched off on some boards (RAK4631, RAK3401, Heltec T114 and others, marked below).
          If one of these runs flat, it may not start again when the battery recharges until someone resets it by hand.
          For an unattended site, keep it on MeshCore 1.17.1 for now. Nodes on mains or USB power are fine.
        </div>
      )}
      {system && rows.length > SHOWN && <p className="sub" style={{ margin: "0 0 8px" }}>Showing {SHOWN} of {rows.length} boards{mine.length ? ", yours first" : ""}. Type in Find a board to narrow the list.</p>}
      {system && rows.length === 0 && <p className="empty">No board matches "{q}". Try part of the name, like heltec or rak.</p>}
      {system && rows.length > 0 && (
        <table className="fw">
          <thead><tr><th>Board</th><th>{sys === "meshcore" ? "Role" : "Chip"}</th><th>Files</th><th>Flash</th></tr></thead>
          <tbody>
            {rows.slice(0, SHOWN).map((t) => {
              const uf2 = t.files.find((f) => f.part === "uf2");
              const note = sys === "meshcore" ? meshcorePowerNote(system.version, t) : null;
              return (
                <tr key={`${t.board}-${t.variant ?? ""}`}>
                  <td>{t.name ?? t.board}{owners(t).length > 0 && <> <span className="pill cool" title="A radio you have open runs this build">Your radio: {owners(t).join(", ")}</span></>}</td>
                  <td>{sys === "meshcore" ? (t.variant ?? t.role ?? "").replace(/_/g, " ") : t.platform}
                    {note && <> <span className="pill heat" title={note}>Low-battery restart off</span></>}</td>
                  <td className="mono">{t.files.map((f) => `${f.part ?? "file"} ${MB(f.size)}`).join(" · ")}</td>
                  <td>{uf2 ? <button className="btn small" disabled={!inApp || drives.length === 0}
                    title={drives.length ? `Copy to ${drives[0].name}` : "Put the board in update mode first (double-tap reset). Forge checks every few seconds."}
                    onClick={() => flash(uf2.file, uf2.sha256, note)}>Copy to board</button>
                    : isEsp(t) && NO_ESP_FLASH.includes(t.board.toLowerCase()) ? <span className="pill">Not supported in Forge</span>
                    : isEsp(t) ? <button className="btn small" disabled={!pack} onClick={() => setEsp(t)}>Install over USB…</button>
                    : <span className="pill">Use the board maker's tool</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {esp && pack && <EspFlashSheet pack={pack} system={sys} target={esp} onClose={() => setEsp(null)} />}
      {system && <p className="sub" style={{ marginTop: 14 }}>{system.system === "meshtastic" ? "Meshtastic firmware is GPL-3.0." : "MeshCore firmware is MIT."} Source code for these exact versions is listed in the pack's LICENSES/SOURCE.md. Forge isn't made by or affiliated with Meshtastic or MeshCore.</p>}
    </div>
  );
}
