import { useState } from "react";
import { api, inApp, pickKitOpen, pickKitSave } from "./api";
import { isSealed, passphraseProblem, seal, unseal, type Sealed } from "./share";

/**
 * Open… and Save… for team kit files, with an optional passphrase. A locked kit
 * can be emailed or kept on a shared drive: without the passphrase its channel
 * keys can't be read.
 */
export function KitFileButtons({ name, text, onOpened, onMsg }: { name: string; text: () => string; onOpened: (text: string) => void; onMsg: (m: string) => void }) {
  const [mode, setMode] = useState<"" | "lock" | "unlock">("");
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [sealed, setSealed] = useState<Sealed | null>(null);
  const [busy, setBusy] = useState(false);
  const problem = mode === "lock" ? (passphraseProblem(pass) ?? (pass2 && pass !== pass2 ? "The two passphrases don't match." : null)) : null;

  const save = async (lock: boolean) => {
    const path = await pickKitSave(name);
    if (!path) return;
    setBusy(true);
    try {
      const body = lock ? JSON.stringify(await seal(text(), pass, "kit"), null, 1) : text();
      await api.kitSave(path, body);
      onMsg(lock ? "Kit saved and locked. Anyone opening it needs the passphrase, which Forge can't recover if it's lost." : "Kit saved. The file holds the channel keys: keep it somewhere safe, or save it locked.");
      setMode(""); setPass(""); setPass2("");
    } catch (e) { onMsg(String(e)); } finally { setBusy(false); }
  };
  const open = async () => {
    const path = await pickKitOpen();
    if (!path) return;
    try {
      const raw = await api.kitLoad(path);
      let parsed: unknown = null;
      try { parsed = JSON.parse(raw); } catch { /* not JSON: let the kit reader explain */ }
      if (isSealed(parsed)) { setSealed(parsed); setMode("unlock"); setPass(""); onMsg("This kit is locked. Type its passphrase."); return; }
      onOpened(raw);
    } catch (e) { onMsg(e instanceof Error ? e.message : String(e)); }
  };
  const unlock = async () => {
    if (!sealed) return;
    setBusy(true);
    try { onOpened(await unseal(sealed, pass)); setMode(""); setSealed(null); setPass(""); }
    catch (e) { onMsg(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <>
      <button className="btn small" onClick={open} disabled={!inApp || busy}>Open…</button>
      <button className="btn small" onClick={() => save(false)} disabled={!inApp || busy}>Save…</button>
      <button className="btn small" onClick={() => { setMode(mode === "lock" ? "" : "lock"); setPass(""); setPass2(""); }} disabled={!inApp || busy} aria-expanded={mode === "lock"}>Save locked…</button>
      {mode === "lock" && (
        <form className="kitrow" style={{ flexBasis: "100%" }} onSubmit={(e) => { e.preventDefault(); if (!problem && pass2) save(true); }}>
          <label>Passphrase<input type="password" autoFocus autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} /></label>
          <label>Again<input type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} /></label>
          <button className="btn small hot" disabled={!!problem || !pass2 || busy}>{busy ? "Locking…" : "Lock and save…"}</button>
          <span className="h" style={{ flexBasis: "100%" }}>{pass ? (problem ?? "Good. Share the passphrase separately from the file, for example by phone.") : "Locked kits can travel by email or USB stick: the keys inside stay unreadable without the passphrase."}</span>
        </form>
      )}
      {mode === "unlock" && (
        <form className="kitrow" style={{ flexBasis: "100%" }} onSubmit={(e) => { e.preventDefault(); if (pass) unlock(); }}>
          <label>Passphrase<input type="password" autoFocus autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} /></label>
          <button className="btn small hot" disabled={!pass || busy}>{busy ? "Unlocking…" : "Unlock"}</button>
          <button type="button" className="btn small" onClick={() => { setMode(""); setSealed(null); setPass(""); }}>Cancel</button>
        </form>
      )}
    </>
  );
}
