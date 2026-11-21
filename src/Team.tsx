// Team kit: set up a whole team's radios (Tech1, Tech2...) with the same
// channels and private keys, then write and check each one in turn.
import { useMemo, useState } from "react";
import { api, inApp, pickKitOpen, pickKitSave } from "./api";
import { ChangeList } from "./ChangeList";
import { checkKit, kitDraft, kitPlan, kitText, LIMITS, memberNames, newKit, parseKit, type Kit, type KitChannel } from "./kit";
import { bytes, changes as listChanges, DEFAULT_KEY, keyKind, randomKey, usSlotMHz } from "./model";
import type { RadioState, Schema, WriteResult } from "./types";

export interface Member { id: string; read: RadioState }

type Status =
  | { s: "waiting" }
  | { s: "writing" }
  | { s: "done"; r: WriteResult }
  | { s: "failed"; msg: string };

const optionsOf = (schema: Schema, section: string, field: string): string[] =>
  schema.messages[schema.sections[section]]?.find((f) => f.name === field)?.options ?? [];

const nice = (v: string) => v.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());

export function TeamView({ schema, members, nums, setNums, kit, setKit, onWritten, onOpenAll, opening }: {
  schema: Schema;
  members: Member[];
  nums: Record<string, number>;
  setNums: (n: Record<string, number>) => void;
  kit: Kit;
  setKit: (k: Kit) => void;
  onWritten: (id: string, after: RadioState) => void;
  onOpenAll: () => void;
  opening: boolean;
}) {
  const [msg, setMsg] = useState("");
  const [open, setOpen] = useState<string>("");
  const [confirm, setConfirm] = useState(false);
  const [status, setStatus] = useState<Record<string, Status>>({});
  const running = Object.values(status).some((x) => x.s === "writing" || x.s === "waiting");

  const numOf = (id: string, i: number) => nums[id] ?? i + 1;
  const numbers = members.map((m, i) => numOf(m.id, i));
  const problems = useMemo(() => checkKit(kit, numbers), [kit, numbers.join(",")]);
  const plans = useMemo(() => members.map((m, i) => {
    const n = numOf(m.id, i);
    return { m, n, names: memberNames(kit, n), changes: listChanges(m.read, kitDraft(m.read, kit, n)) };
  }), [members, kit, nums]);
  const todo = plans.filter((p) => p.changes.length > 0);

  const up = (p: Partial<Kit>) => setKit({ ...kit, ...p });
  const upCh = (i: number, p: Partial<KitChannel>) => up({ channels: kit.channels.map((c, j) => (j === i ? { ...c, ...p } : c)) });

  const save = async () => {
    const path = await pickKitSave(kit.name);
    if (!path) return;
    api.kitSave(path, kitText(kit)).then(() => setMsg(`Kit saved. The file holds the channel keys: keep it somewhere safe.`)).catch((e) => setMsg(String(e)));
  };
  const load = async () => {
    const path = await pickKitOpen();
    if (!path) return;
    try { setKit(parseKit(await api.kitLoad(path))); setStatus({}); setMsg("Kit opened."); }
    catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  };

  const writeAll = async () => {
    setConfirm(false);
    const queue = todo.map((p) => p.m.id);
    setStatus(Object.fromEntries(queue.map((id) => [id, { s: "waiting" } as Status])));
    // One radio at a time: each one restarts after its write, and a clear
    // order makes it easy to see which radio did what.
    for (const p of todo) {
      setStatus((x) => ({ ...x, [p.m.id]: { s: "writing" } }));
      try {
        const r = await api.write(p.m.id, kitPlan(p.m.read, kit, p.n));
        if (r.after) onWritten(p.m.id, r.after);
        setStatus((x) => ({ ...x, [p.m.id]: { s: "done", r } }));
      } catch (e) {
        setStatus((x) => ({ ...x, [p.m.id]: { s: "failed", msg: String(e) } }));
      }
    }
  };

  const regions = optionsOf(schema, "config.lora", "region").filter((r) => r !== "UNSET");
  const presets = optionsOf(schema, "config.lora", "modem_preset");
  const roles = optionsOf(schema, "config.device", "role");

  return (
    <div className="page team">
      <div className="lbl">Team kit</div>
      <h1>Set up a whole team at once</h1>
      <p className="sub">Plug in every radio, open them, and give them one kit: their names, shared channels and private keys. Forge writes them one at a time and checks each one. Each radio keeps its own device keys; only channel keys are shared.</p>

      <div className="teamgrid">
        <section className="card kit">
          <div className="row" style={{ justifyContent: "space-between", marginTop: 0 }}>
            <input type="text" aria-label="Kit name" value={kit.name} onChange={(e) => up({ name: e.target.value })} style={{ fontWeight: 600, flex: 1 }} />
            <button className="btn small" onClick={() => { if (window.confirm("Start a new kit? The current one's keys are gone unless you saved it.")) { setKit(newKit()); setStatus({}); } }}>New</button>
            <button className="btn small" onClick={load} disabled={!inApp}>Open…</button>
            <button className="btn small" onClick={save} disabled={!inApp}>Save…</button>
          </div>

          <div className="lbl" style={{ marginTop: 16 }}>Names</div>
          <div className="kitrow">
            <label>Long name <input type="text" value={kit.namePattern} onChange={(e) => up({ namePattern: e.target.value })} /></label>
            <label>Short name <input type="text" value={kit.shortPattern} onChange={(e) => up({ shortPattern: e.target.value })} /></label>
          </div>
          <small className="h">{"{n}"} is the radio's number: Tech{"{n}"} gives {memberNames(kit, 1).long}, {memberNames(kit, 2).long}, {memberNames(kit, 3).long}… Short names are up to {LIMITS.shortName} characters.</small>

          <div className="lbl" style={{ marginTop: 16 }}>Radio settings for everyone</div>
          <div className="kitrow">
            <label>Region
              <select value={kit.region ?? ""} onChange={(e) => up({ region: e.target.value || null })}>
                <option value="">Leave as is</option>{regions.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}
              </select></label>
            <label>Preset
              <select value={kit.modemPreset ?? ""} onChange={(e) => up({ modemPreset: e.target.value || null })}>
                <option value="">Leave as is</option>{presets.map((r) => <option key={r} value={r}>{nice(r)}</option>)}
              </select></label>
            <label>Frequency slot
              <input type="number" min={0} max={104} placeholder="Leave as is" value={kit.channelNum ?? ""} onChange={(e) => up({ channelNum: e.target.value === "" ? null : Number(e.target.value) })} />
              <small className="h">{kit.channelNum !== null && kit.region === "US" ? usSlotMHz(kit.channelNum) : kit.channelNum === 0 ? "0 = from the channel name" : ""}</small></label>
            <label>Hops
              <input type="number" min={1} max={7} placeholder="Leave as is" value={kit.hopLimit ?? ""} onChange={(e) => up({ hopLimit: e.target.value === "" ? null : Number(e.target.value) })} /></label>
            <label>Role
              <select value={kit.role ?? ""} onChange={(e) => up({ role: e.target.value || null })}>
                <option value="">Leave as is</option>{roles.map((r) => <option key={r} value={r}>{nice(r)}</option>)}
              </select></label>
          </div>

          <div className="lbl" style={{ marginTop: 16 }}>Channels</div>
          {kit.channels.map((c, i) => <KitChannelRow key={i} i={i} c={c} set={(p) => upCh(i, p)} remove={i > 0 ? () => up({ channels: kit.channels.filter((_, j) => j !== i) }) : undefined} />)}
          <div className="row" style={{ justifyContent: "space-between" }}>
            <label className="tick"><input type="checkbox" checked={kit.clearOtherSlots} onChange={(e) => up({ clearOtherSlots: e.target.checked })} /> Turn off any other channels on the radios</label>
            <button className="btn small" disabled={kit.channels.length >= LIMITS.slots} onClick={() => up({ channels: [...kit.channels, { name: `Ch${kit.channels.length}`, psk: randomKey(32), position_precision: 32 }] })}>+ Add channel</button>
          </div>
          <small className="h">Team channels are kept off MQTT, so the team's traffic never leaves the radios.</small>
        </section>

        <section className="members">
          <div className="row" style={{ justifyContent: "space-between", marginTop: 0, alignItems: "center" }}>
            <div className="lbl">Radios in this kit ({members.length})</div>
            <button className="btn small" onClick={onOpenAll} disabled={opening || running}>{opening ? "Opening…" : "Open every radio plugged in"}</button>
          </div>
          {members.length === 0 && <p className="empty">No radios open yet. Plug them in and press "Open every radio plugged in", or open them one by one on the Radios tab.</p>}
          {plans.map(({ m, n, names, changes }) => {
            const st = status[m.id];
            return (
              <div key={m.id} className={`member card${st?.s === "done" ? (st.r.verified ? " ok" : " warn") : st?.s === "failed" ? " bad" : ""}`}>
                <div className="mhead">
                  <input type="number" aria-label="Radio number" className="num" min={1} value={n} disabled={running}
                    onChange={(e) => setNums({ ...nums, [m.id]: Math.max(1, Number(e.target.value) || 1) })} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <b>{names.long}</b> <span className="pill">{names.short}</span>
                    <div><small>now {String(m.read.owner.long_name ?? "—")} · {m.read.node_id} · {m.id}</small></div>
                  </div>
                  <StatusPill st={st} n={changes.length} />
                  <button className="btn small" onClick={() => setOpen(open === m.id ? "" : m.id)}>{open === m.id ? "Hide" : "Changes"}</button>
                </div>
                {open === m.id && <div style={{ marginTop: 8 }}><ChangeList changes={changes} empty="This radio already matches the kit." /></div>}
                {st?.s === "failed" && <div className="errbox" style={{ marginTop: 8 }}>{st.msg}</div>}
                {st?.s === "done" && !st.r.verified && <div style={{ marginTop: 8 }}><ChangeList changes={st.r.mismatches} label="Radio reports" /></div>}
              </div>
            );
          })}
          {problems.length > 0 && members.length > 0 && (
            <div className="errbox">{problems.map((p, i) => <div key={i}><b>{p.where}:</b> {p.msg}</div>)}</div>
          )}
          {msg && <div className="banner">{msg}</div>}
          <div className="row">
            <button className="btn hot" disabled={!todo.length || problems.length > 0 || running} onClick={() => setConfirm(true)}>
              {running ? "Writing…" : todo.length ? `Review and write ${todo.length} radio${todo.length === 1 ? "" : "s"}` : "Every radio matches the kit"}
            </button>
          </div>
        </section>
      </div>

      {confirm && (
        <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="kit-h" onKeyDown={(e) => e.key === "Escape" && setConfirm(false)}>
          <div className="modal">
            <h2 id="kit-h">Write "{kit.name}" to {todo.length} radio{todo.length === 1 ? "" : "s"}?</h2>
            <p className="sub" style={{ margin: "0 0 10px" }}>One radio at a time, each in one transaction, then read back. Each radio restarts after its write. Nothing is written until you press Write.</p>
            <div className="diff">
              {todo.map((p) => <div className="d" key={p.m.id}><b>{p.names.long}</b> <code>{p.m.read.node_id}</code> {p.changes.length} change{p.changes.length === 1 ? "" : "s"}</div>)}
            </div>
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

function StatusPill({ st, n }: { st?: Status; n: number }) {
  if (!st) return <span className={`pill${n ? " heat" : " cool"}`}>{n ? `${n} change${n === 1 ? "" : "s"}` : "✓ matches kit"}</span>;
  if (st.s === "waiting") return <span className="pill">Waiting</span>;
  if (st.s === "writing") return <span className="pill heat">Writing…</span>;
  if (st.s === "failed") return <span className="pill bad">✕ Failed</span>;
  return st.r.verified ? <span className="pill cool">✓ Written and checked</span> : <span className="pill heat">! Check {st.r.mismatches.length}</span>;
}

function KitChannelRow({ i, c, set, remove }: { i: number; c: KitChannel; set: (p: Partial<KitChannel>) => void; remove?: () => void }) {
  const [shown, setShown] = useState(false);
  let kind: string;
  try { kind = keyKind(c.psk); } catch { kind = "bad"; }
  return (
    <div className="kitch">
      <div className="kitrow">
        <span className="pill">{i === 0 ? "0 · primary" : `${i}`}</span>
        <label style={{ flex: 1 }}>Name
          <input type="text" value={c.name} placeholder={i === 0 ? "Blank uses the preset's name" : ""} onChange={(e) => set({ name: e.target.value })} />
          <small className="h">{bytes(c.name)} of {LIMITS.channelName} bytes</small></label>
        <label>Position
          <select value={String(c.position_precision ?? 32)} onChange={(e) => set({ position_precision: Number(e.target.value) })}>
            <option value="32">Exact</option><option value="19">About 50 m</option><option value="16">About 360 m</option>
            <option value="13">About 2.9 km</option><option value="0">Don't share</option>
          </select></label>
        {remove && <button className="btn small" onClick={remove} aria-label={`Remove channel ${i}`}>✕</button>}
      </div>
      <div className="keyrow">
        <input type="text" readOnly aria-label={`Channel ${i} key`} value={shown || kind === "default" ? c.psk : `•••••••••••• ${c.psk.slice(-4)}`} />
        <button className="btn small" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
        <button className="btn small" onClick={() => navigator.clipboard?.writeText(c.psk).catch(() => {})}>Copy</button>
      </div>
      <div className="chips">
        <button className={`chip${kind === "aes256" ? " on" : ""}`} onClick={() => set({ psk: randomKey(32) })}>New AES-256</button>
        <button className={`chip${kind === "aes128" ? " on" : ""}`} onClick={() => set({ psk: randomKey(16) })}>New AES-128</button>
        <button className={`chip${kind === "default" ? " on" : ""}`} onClick={() => set({ psk: DEFAULT_KEY })}>Default (public)</button>
      </div>
    </div>
  );
}
