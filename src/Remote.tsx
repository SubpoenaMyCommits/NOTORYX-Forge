import { useEffect, useState } from "react";
import { api } from "./api";
import type { RadioState } from "./types";

/**
 * Program a radio somewhere else on the mesh, through the radio on the cable.
 * The far radio has to trust this one: its Security settings list this radio's
 * public key as an admin key. Messages are encrypted to that radio alone.
 */
export function RemoteAdminCard({ via, radio, onOpened }: { via: string; radio: RadioState; onOpened: (id: string, state: RadioState) => void }) {
  const [open, setOpen] = useState(false);
  const [node, setNode] = useState("");
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (open && key === null) api.publicKey(via).then((k) => setKey(k ?? "")).catch(() => setKey("")); }, [open, via, key]);

  const go = async () => {
    setBusy(true); setMsg("Asking over the mesh. A few hops can take a minute.");
    try { const { id, state } = await api.remoteOpen(via, node); setMsg(""); setNode(""); onOpened(id, state); }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const copy = async () => { if (!key) return; await navigator.clipboard.writeText(key).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  const name = String(radio.owner.long_name || radio.node_id);

  return (
    <div className="card" style={{ marginTop: 10 }}>
      <button className="linkish lbl" onClick={() => setOpen(!open)} aria-expanded={open}>Program a radio over the mesh {open ? "▾" : "▸"}</button>
      {open && <>
        <p className="sub" style={{ margin: "6px 0" }}>Read and change a radio on a hill or a roof without climbing to it. {name} carries the messages, encrypted to that radio alone.</p>
        <form className="kitrow" onSubmit={(e) => { e.preventDefault(); if (node.trim() && !busy) go(); }}>
          <label style={{ flex: 1 }}>Node id<input type="text" placeholder="!1a2b3c4d" value={node} onChange={(e) => setNode(e.target.value)} spellCheck={false} autoCapitalize="off" /></label>
          <button className="btn small hot" disabled={!node.trim() || busy}>{busy ? "Reading…" : "Read it"}</button>
        </form>
        {msg && <p className="h" role="status" style={{ whiteSpace: "pre-line" }}>{msg}</p>}
        <div className="lbl" style={{ marginTop: 8 }}>First, on the far radio</div>
        <p className="sub" style={{ margin: "4px 0" }}>Add this key under Security, Admin keys (firmware 2.5 or newer). Do it once, in person or from a phone app.</p>
        {key === null ? <p className="sub">Reading the key…</p> : key ? (
          <div className="row" style={{ justifyContent: "flex-start", gap: 6 }}>
            <code className="mono" style={{ fontSize: 11, wordBreak: "break-all", flex: 1 }}>{key}</code>
            <button className="btn small" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
          </div>
        ) : <p className="sub">{name} didn't report a public key. Update it to firmware 2.5 or newer.</p>}
      </>}
    </div>
  );
}
