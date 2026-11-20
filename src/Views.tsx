import { useEffect, useMemo, useState } from "react";
import { api, inApp, pickFile } from "./api";
import type { Pack, PortInfo, SnapshotEntry, Target, Uf2Drive } from "./types";

export function ConnectView({ onConnect, busy, error }: { onConnect: (t: Target) => void; busy: boolean; error: string }) {
  const [ports, setPorts] = useState<PortInfo[]>([]);
  const [host, setHost] = useState("");
  const scan = () => api.listPorts().then(setPorts).catch(() => setPorts([]));
  useEffect(() => { scan(); }, []);
  return (
    <div className="page">
      <div className="connect">
        <div>
          <div className="lbl">Radios</div>
          <h1>Plug in a radio</h1>
          <p className="sub">Connect a Meshtastic radio by USB cable, or enter the IP address of one on your Wi-Fi. Forge reads every setting and saves a snapshot before you change anything. You can open several radios at once.</p>
        </div>
        {error && <div className="errbox">{error}</div>}
        <div className="ports">
          {ports.length === 0 && <p className="empty">No USB radios found. Check the cable is a data cable, then press Rescan.</p>}
          {ports.map((p) => (
            <div className="port" key={p.port}>
              <div><div>{p.label}{p.likely_radio && <span className="pill cool" style={{ marginLeft: 8 }}>radio chip</span>}</div><small>{p.port}</small></div>
              <button className="btn" disabled={busy} onClick={() => onConnect({ kind: "serial", port: p.port })}>{busy ? "Reading…" : "Open and read"}</button>
            </div>
          ))}
        </div>
        <div className="row" style={{ justifyContent: "flex-start" }}>
          <button className="btn" onClick={scan}>↻ Rescan</button>
        </div>
        <div className="card">
          <div className="lbl">Wi-Fi or Ethernet radio</div>
          <form className="row" style={{ justifyContent: "flex-start" }} onSubmit={(e) => { e.preventDefault(); if (host.trim()) onConnect({ kind: "tcp", host: host.trim(), port: null }); }}>
            <input type="text" id="tcp-host" placeholder="192.168.1.50" value={host} onChange={(e) => setHost(e.target.value)} style={{ flex: 1 }} />
            <button className="btn" disabled={busy || !host.trim()}>Connect</button>
          </form>
        </div>
        <div className="banner">MeshCore radios come in a later test build. Firmware for both is already in the Firmware tab.</div>
      </div>
    </div>
  );
}

export function SnapshotsView({ nodeId }: { nodeId?: string }) {
  const [list, setList] = useState<SnapshotEntry[]>([]);
  useEffect(() => { api.snapshots(nodeId).then(setList).catch(() => setList([])); }, [nodeId]);
  return (
    <div className="page">
      <div className="lbl">Snapshots</div>
      <h1>Every read, kept on this computer</h1>
      <p className="sub">Forge saves a snapshot each time it reads a radio and after every write. They include channel keys, so they stay in your user folder and are never uploaded.</p>
      {list.length === 0 ? <p className="empty">No snapshots yet. Read a radio to make the first one.</p> : (
        <table className="fw">
          <thead><tr><th>When</th><th>Radio</th><th>Node</th><th>What</th></tr></thead>
          <tbody>{list.map((s) => (
            <tr key={s.file}><td>{new Date(s.read_at).toLocaleString()}</td><td>{s.name || "—"}</td><td className="mono">{s.node_id}</td><td>{s.label}</td></tr>
          ))}</tbody>
        </table>
      )}
    </div>
  );
}

const MB = (n: number) => `${(n / 1048576).toFixed(n > 10485760 ? 0 : 1)} MB`;

export function FirmwareView() {
  const [packs, setPacks] = useState<Pack[]>([]);
  const [q, setQ] = useState("");
  const [sys, setSys] = useState<"meshtastic" | "meshcore">("meshtastic");
  const [drives, setDrives] = useState<Uf2Drive[]>([]);
  const [msg, setMsg] = useState("");
  const load = () => api.firmwarePacks().then(setPacks).catch(() => setPacks([]));
  useEffect(() => { load(); api.uf2Drives().then(setDrives); }, []);
  const pack = packs[0];
  const system = pack?.manifest.systems.find((s) => s.system === sys);
  const rows = useMemo(() => (system?.targets ?? []).filter((t) => `${t.board} ${t.name ?? ""} ${t.role ?? ""} ${t.variant ?? ""} ${t.platform ?? ""}`.toLowerCase().includes(q.toLowerCase())), [system, q]);
  const doImport = async () => {
    const f = await pickFile();
    if (!f) return;
    setMsg("Importing and checking every file…");
    api.importFirmware(f).then(() => { setMsg("Firmware pack imported."); load(); }).catch((e) => setMsg(String(e)));
  };
  const flash = async (file: string, sha: string) => {
    const d = (await api.uf2Drives())[0];
    setDrives(d ? [d] : []);
    if (!d) { setMsg("No board in update mode. Double-tap the board's reset button so it shows up as a USB drive, then try again."); return; }
    setMsg(`Copying to ${d.name}…`);
    api.flashUf2(pack!.root, file, sha, d.path).then(() => setMsg(`Done. ${d.name} restarts into the new firmware by itself.`)).catch((e) => setMsg(String(e)));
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
      {system && (
        <table className="fw">
          <thead><tr><th>Board</th><th>{sys === "meshcore" ? "Role" : "Chip"}</th><th>Files</th><th>Flash</th></tr></thead>
          <tbody>
            {rows.slice(0, 300).map((t) => {
              const uf2 = t.files.find((f) => f.part === "uf2");
              return (
                <tr key={`${t.board}-${t.variant ?? ""}`}>
                  <td>{t.name ?? t.board}</td>
                  <td>{sys === "meshcore" ? (t.variant ?? t.role ?? "").replace(/_/g, " ") : t.platform}</td>
                  <td className="mono">{t.files.map((f) => `${f.part ?? "file"} ${MB(f.size)}`).join(" · ")}</td>
                  <td>{uf2 ? <button className="btn small" disabled={!inApp} onClick={() => flash(uf2.file, uf2.sha256)}>Copy to board</button> : <span className="pill heat">ESP32 flashing: next build</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {system && <p className="sub" style={{ marginTop: 14 }}>{system.system === "meshtastic" ? "Meshtastic firmware is GPL-3.0." : "MeshCore firmware is MIT."} Source code for these exact versions is listed in the pack's LICENSES/SOURCE.md. Forge isn't made by or affiliated with Meshtastic or MeshCore.</p>}
    </div>
  );
}
