import { useState } from "react";
import { api, inApp } from "./api";
import { joinDraft, qrSvg } from "./share";
import type { Field, Json, Obj, Plan, RadioState, Schema } from "./types";
import { bytes, DEFAULT_KEY, getPath, keyKind, pretty, randomKey, usSlotMHz } from "./model";
import type { Group, Pick } from "./groups";
import { needsNewer, parseKey } from "./fieldSince";

type Area = "owner" | "config" | "module_config";

interface Ctx {
  schema: Schema;
  read: RadioState;
  draft: Plan;
  query: string;
  set: (area: Area | "channel", key: string | number | undefined, path: string[], v: Json) => void;
  /** Replace the whole draft (joining channels from a link). */
  replace?: (fn: (d: Plan) => Plan) => void;
}

const msgName = (s: Schema, area: Area, section?: string) => s.sections[area === "owner" ? "owner" : `${area}.${section}`] ?? "";
const msgFor = (s: Schema, area: Area, section?: string) => s.messages[msgName(s, area, section)] ?? [];
/** The firmware version the open radio reports, e.g. "2.7.26.54e0d8d". */
const fwOf = (c: Ctx) => String(c.read.metadata?.firmware_version ?? "");

const readSection = (st: RadioState | Plan, area: Area, section?: string): Obj =>
  area === "owner" ? ((st.owner ?? {}) as Obj) : ((st[area] as Record<string, Obj>)[section ?? ""] ?? {});

/** Turn "hop_limit" into "Hop limit" when the protobuf gives no label. */
const human = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
const labelOf = (f: Field) => (f.label ? f.label.charAt(0) + f.label.slice(1).toLowerCase() : human(f.name));

function matches(q: string, f: Field) {
  if (!q) return true;
  const s = `${f.name} ${f.label ?? ""} ${f.description ?? ""}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => s.includes(w));
}

export function validate(f: Field, v: Json): string | null {
  if (typeof v === "number") {
    if (f.min !== undefined && v < f.min) return `Lowest allowed is ${f.min}`;
    if (f.max !== undefined && v > f.max) return `Highest allowed is ${f.max}`;
  }
  if (f.name === "short_name" && typeof v === "string" && bytes(v) > 4) return "Up to 4 bytes";
  if (f.name === "long_name" && typeof v === "string" && bytes(v) > 39) return "Up to 39 bytes";
  return null;
}

function Input({ f, v, onChange, id, off, labelId }: { f: Field; v: Json; onChange: (v: Json) => void; id: string; off?: boolean; labelId?: string }) {
  const [shown, setShown] = useState(false);
  if (off) return <input id={id} type="text" readOnly value={pretty(v)} aria-describedby={`${id}-new`} />;
  if (f.repeated) {
    const list = Array.isArray(v) ? v : [];
    return (
      <textarea
        id={id}
        rows={Math.max(2, list.length + 1)}
        value={list.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join("\n")}
        onChange={(e) => {
          const lines = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean);
          onChange(f.kind === "int" || f.kind === "float" ? lines.map(Number) : lines);
        }}
        placeholder="One per line"
      />
    );
  }
  switch (f.kind) {
    case "bool":
      return <button id={id} className="sw" role="switch" aria-labelledby={labelId} aria-checked={v === true} onClick={() => onChange(!(v === true))} />;
    case "enum":
      return (
        <select id={id} value={String(v ?? "")} onChange={(e) => onChange(e.target.value)}>
          {v != null && v !== "" && !(f.options ?? []).includes(String(v)) && <option value={String(v)}>{String(v).replace(/_/g, " ")} (from the radio)</option>}
          {(f.options ?? []).map((o) => <option key={o} value={o}>{o.replace(/_/g, " ")}</option>)}
        </select>
      );
    case "int":
    case "float":
      return (
        <div className="unit">
          <input id={id} type="number" value={typeof v === "number" ? v : 0} step={f.kind === "float" ? "any" : 1}
            min={f.min} max={f.max}
            onChange={(e) => onChange(e.target.value === "" ? 0 : Number(e.target.value))} />
          {f.unit && <em>{f.unit}</em>}
        </div>
      );
    default: {
      const secret = f.sensitive || f.kind === "bytes";
      if (secret && f.sensitive) {
        return (
          <div className="keyrow">
            <input id={id} type="text" readOnly value={shown ? String(v ?? "") : v ? "•••••••••••••••• hidden" : "(none)"} />
            <button className="btn small" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
          </div>
        );
      }
      return <input id={id} type="text" value={String(v ?? "")} onChange={(e) => onChange(e.target.value)} />;
    }
  }
}

function FieldBox({ c, area, section, f, path, hint, msg }: { c: Ctx; area: Area; section?: string; f: Field; path: string[]; hint?: string; msg: string }) {
  const before = getPath(readSection(c.read, area, section), path);
  const now = getPath(readSection(c.draft, area, section), path);
  const changed = JSON.stringify(before) !== JSON.stringify(now);
  // Radios often store 0 for "use the default", so only judge values you change.
  const err = changed ? validate(f, now) : null;
  const id = `f-${area}-${section ?? ""}-${path.join("-")}`;
  const isBool = f.kind === "bool" && !f.repeated;
  // Settings newer than the radio's firmware: the radio would ignore them, so they can't be changed.
  const since = needsNewer(msg, f.name, fwOf(c));
  const off = !!since && !changed;
  return (
    <div className={`f${changed ? " chg" : ""}${err ? " bad" : ""}`}>
      {isBool ? (
        <div className="tog"><span className="name" id={`${id}-l`}>{labelOf(f)}</span>
          <Input f={f} v={now} id={id} off={off} labelId={`${id}-l`} onChange={(v) => c.set(area, section, path, v)} />
        </div>
      ) : (
        <>
          <label htmlFor={id}>{labelOf(f)}</label>
          <Input f={f} v={now} id={id} off={off} onChange={(v) => c.set(area, section, path, v)} />
        </>
      )}
      {f.name === "channel_num" && typeof now === "number" && <span className="h">{usSlotMHz(now)} on the US band plan</span>}
      {(hint || f.description) && <span className="h">{hint ?? f.description}</span>}
      {since && <span className="h" id={`${id}-new`}><span className="pill heat">Needs firmware {since}+</span> This radio runs {fwOf(c).split(".").slice(0, 3).join(".")}, which doesn't have this setting. Update its firmware to use it.</span>}
      {f.sensitive && <span className="h">Kept exactly as read unless you change it on purpose.</span>}
      {err && <span className="err">{err}</span>}
      {changed && !f.sensitive && <span className="was">was {pretty(before)}</span>}
      <span className="tech">{[area === "owner" ? "owner" : `${area === "config" ? "config" : "module"}.${section}`, ...path].join(".")}</span>
    </div>
  );
}

function Fields({ c, area, section, msg, name, prefix = [] }: { c: Ctx; area: Area; section?: string; msg: Field[]; name: string; prefix?: string[] }) {
  const flat = msg.filter((f) => f.kind !== "message" || f.repeated);
  const nested = msg.filter((f) => f.kind === "message" && !f.repeated && f.message);
  const shown = flat.filter((f) => !f.deprecated && matches(c.query, f));
  return (
    <>
      <div className="fields">
        {shown.map((f) => <FieldBox key={f.name} c={c} area={area} section={section} f={f} msg={name} path={[...prefix, f.name]} />)}
      </div>
      {nested.filter((f) => !c.query || countFields(c, c.schema.messages[f.message!] ?? []) > 0).map((f) => (
        <div key={f.name}>
          <h2>{labelOf(f)}</h2>
          <Fields c={c} area={area} section={section} msg={c.schema.messages[f.message!] ?? []} name={f.message!} prefix={[...prefix, f.name]} />
        </div>
      ))}
    </>
  );
}

function Picks({ c, picks }: { c: Ctx; picks: Pick[] }) {
  return (
    <div className="fields">
      {picks.map((p) => {
        const f = msgFor(c.schema, p.area, p.section).find((x) => x.name === p.field);
        if (!f || !matches(c.query, f)) return null;
        return <FieldBox key={`${p.area}.${p.section}.${p.field}`} c={c} area={p.area} section={p.section} f={f} msg={msgName(c.schema, p.area, p.section)} path={[p.field]} hint={p.hint} />;
      })}
    </div>
  );
}

function Channels({ c }: { c: Ctx }) {
  const [slot, setSlot] = useState(0);
  const [shown, setShown] = useState(false);
  const [paste, setPaste] = useState<string | null>(null);
  const ch = c.draft.channels[slot];
  const was = c.read.channels[slot];
  if (!ch) return <p className="empty">This radio reported no channels.</p>;
  const s = (ch.settings ?? {}) as Obj;
  const psk = String(s.psk ?? "");
  const set = (path: string[], v: Json) => c.set("channel", slot, path, v);
  const changed = (path: string[]) => JSON.stringify(getPath(was, path)) !== JSON.stringify(getPath(ch, path));
  const kind = keyKind(psk);
  const name = String(s.name ?? "");
  const precision = getPath(ch, ["settings", "module_settings", "position_precision"]);
  return (
    <>
      <div className="slots">
        {c.draft.channels.map((x, i) => {
          const st = (x.settings ?? {}) as Obj;
          const used = x.role !== "DISABLED";
          const dirty = JSON.stringify(x) !== JSON.stringify(c.read.channels[i]);
          return (
            <button key={i} className={`slot${used ? " used" : ""}${i === slot ? " on" : ""}${dirty ? " chg" : ""}`} onClick={() => { setSlot(i); setShown(false); setPaste(null); }}>
              <b>{i}</b>{used ? (String(st.name ?? "") || (i === 0 ? "Default" : "Unnamed")) : "empty"}
            </button>
          );
        })}
      </div>
      <div className="fields">
        <div className={`f${changed(["role"]) ? " chg" : ""}`}>
          <label htmlFor="c-role">Slot use</label>
          <select id="c-role" value={String(ch.role ?? "DISABLED")} onChange={(e) => set(["role"], e.target.value)} disabled={slot === 0}>
            {slot === 0 ? <option value="PRIMARY">Primary</option> : <><option value="SECONDARY">In use</option><option value="DISABLED">Empty</option></>}
          </select>
          <span className="h">{slot === 0 ? "Slot 0 is always the primary channel." : "Empty slots are ignored by the radio."}</span>
        </div>
        <div className={`f${changed(["settings", "name"]) ? " chg" : ""}${bytes(name) > 11 ? " bad" : ""}`}>
          <label htmlFor="c-name">Channel name</label>
          <input id="c-name" type="text" value={name} onChange={(e) => set(["settings", "name"], e.target.value)} />
          <span className="h">{bytes(name)} of 11 bytes{slot === 0 && !name ? " · blank uses the preset's name" : ""}</span>
          {bytes(name) > 11 && <span className="err">Too long for the radio</span>}
        </div>
        <div className={`f${changed(["settings", "psk"]) ? " chg" : ""}`}>
          <span className="name">Key</span>
          <div className="keyrow">
            <input type="text" readOnly aria-label="Channel key" value={shown || kind === "default" || kind === "open" ? psk || "(no key)" : `•••••••••••• ${psk.slice(-4)}`} />
            <button className="btn small" onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
            <button className="btn small" onClick={() => navigator.clipboard?.writeText(psk).catch(() => {})}>Copy</button>
            <button className="btn small" onClick={() => setPaste(paste === null ? "" : null)}>{paste === null ? "Enter a key" : "Cancel"}</button>
          </div>
          {paste !== null && (() => {
            const k = parseKey(paste);
            return (
              <form className="keyrow" style={{ flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); if (k.ok) { set(["settings", "psk"], k.key); setPaste(null); } }}>
                <input type="text" aria-label="Key to use" autoFocus placeholder="Paste a key: base64 or hex" value={paste} onChange={(e) => setPaste(e.target.value)} spellCheck={false} autoComplete="off" />
                <button className="btn small" disabled={!k.ok}>Use key</button>
                <span className={k.ok || !paste ? "h" : "err"} style={{ flexBasis: "100%" }}>{paste ? k.msg : "Every radio on this channel needs the same key: 16 bytes (AES-128) or 32 bytes (AES-256)."}</span>
              </form>
            );
          })()}
          <div className="chips">
            <button className={`chip${kind === "default" ? " on" : ""}`} onClick={() => set(["settings", "psk"], DEFAULT_KEY)}>Default</button>
            <button className={`chip${kind === "aes128" ? " on" : ""}`} onClick={() => set(["settings", "psk"], randomKey(16))}>New AES-128</button>
            <button className={`chip${kind === "aes256" ? " on" : ""}`} onClick={() => set(["settings", "psk"], randomKey(32))}>New AES-256</button>
            <button className={`chip${kind === "open" ? " on" : ""}`} onClick={() => set(["settings", "psk"], "")}>Open</button>
          </div>
          <span className="h">{kind === "default" ? "The well-known default key: anyone on this channel name can read it." : kind === "open" ? "No encryption at all." : "A private key: only radios with this key can read the channel."}</span>
        </div>
        <div className={`f${changed(["settings", "uplink_enabled"]) ? " chg" : ""}`}>
          <div className="tog"><span className="name">Send to MQTT</span>
            <button className="sw" role="switch" aria-label="Send to MQTT" aria-checked={s.uplink_enabled === true} onClick={() => set(["settings", "uplink_enabled"], !(s.uplink_enabled === true))} /></div>
          <span className="h">Off keeps this channel off the internet.</span>
        </div>
        <div className={`f${changed(["settings", "module_settings", "position_precision"]) ? " chg" : ""}`}>
          <label htmlFor="c-prec">Position shared</label>
          <select id="c-prec" value={String(precision ?? 0)} onChange={(e) => set(["settings", "module_settings", "position_precision"], Number(e.target.value))}>
            <option value="32">Exact</option><option value="19">About 50 m</option><option value="16">About 360 m</option>
            <option value="13">About 2.9 km</option><option value="11">About 12 km</option><option value="0">Don't share</option>
            {![32, 19, 16, 13, 11, 0].includes(Number(precision ?? 0)) && <option value={String(precision)}>{String(precision)} bits (set elsewhere)</option>}
          </select>
          <span className="h">How precisely your location goes out on this channel.</span>
        </div>
      </div>
    </>
  );
}

export function GroupView({ c, g }: { c: Ctx; g: Group }) {
  return (
    <section>
      <div className="lbl">{g.title}</div>
      <h1>{g.heading}</h1>
      <p className="sub">{g.lede}</p>
      {g.special === "channels" && <><Channels c={c} /><ShareChannels c={c} /></>}
      {g.picks && <Picks c={c} picks={g.picks} />}
      {g.section && <Fields c={c} area={g.section.area} section={g.section.key} msg={msgFor(c.schema, g.section.area, g.section.key)} name={msgName(c.schema, g.section.area, g.section.key)} />}
    </section>
  );
}

/** How many fields in a message (and the messages inside it) match the search. */
function countFields(c: Ctx, msg: Field[]): number {
  let n = 0;
  for (const f of msg) {
    if (f.kind === "message" && !f.repeated && f.message) n += countFields(c, c.schema.messages[f.message] ?? []);
    else if (!f.deprecated && matches(c.query, f)) n++;
  }
  return n;
}

const CHANNEL_WORDS = ["channel", "channels", "key", "keys", "psk", "encryption", "mqtt", "uplink", "precision", "position"];

/** How many settings in a group match the search. */
export function groupMatches(c: Ctx, g: Group): number {
  const q = c.query.trim().toLowerCase();
  if (g.special === "channels") return q.length > 1 && q.split(/\s+/).every((w) => CHANNEL_WORDS.some((x) => x.startsWith(w))) ? 1 : 0;
  if (g.picks) return g.picks.filter((p) => { const f = msgFor(c.schema, p.area, p.section).find((x) => x.name === p.field); return f && matches(c.query, f); }).length;
  if (g.section) return countFields(c, msgFor(c.schema, g.section.area, g.section.key));
  return 0;
}

/** Search results from every section, so "Search every setting" means every setting. */
export function SearchView({ c, groups, onOpen }: { c: Ctx; groups: Group[]; onOpen: (id: string) => void }) {
  // "Start here" pages repeat fields from the full sections, except the owner's
  // name: show each field once, in its full section.
  const hits = groups.filter((g) => !g.picks || g.picks.some((p) => p.area === "owner")).map((g) => ({ g, n: groupMatches(c, g) })).filter((x) => x.n > 0);
  const total = hits.reduce((a, x) => a + x.n, 0);
  return (
    <section>
      <div className="lbl">Search</div>
      <h1>{total ? `${total} setting${total === 1 ? "" : "s"} match "${c.query.trim()}"` : `Nothing matches "${c.query.trim()}"`}</h1>
      <p className="sub">{total ? "From every section. Change them here, or open the section." : "Try a shorter word, like gps, power or mqtt."}</p>
      {hits.map(({ g }) => (
        <div key={g.id} style={{ marginTop: 18 }}>
          <div className="row" style={{ justifyContent: "space-between", marginTop: 0 }}>
            <h2 style={{ margin: 0 }}>{g.title}</h2>
            <button className="btn small" onClick={() => onOpen(g.id)}>Open section</button>
          </div>
          {g.special === "channels" ? <p className="sub">Channel names, keys, MQTT and position sharing are on the Channels and keys page.</p>
            : g.picks ? <Picks c={c} picks={g.picks.filter((p) => p.area === "owner")} />
            : g.section && <Fields c={c} area={g.section.area} section={g.section.key} msg={msgFor(c.schema, g.section.area, g.section.key)} name={msgName(c.schema, g.section.area, g.section.key)} />}
        </div>
      ))}
    </section>
  );
}

export type { Ctx };

/** Share this radio's channels as a link and QR code, or join channels from a link. */
function ShareChannels({ c }: { c: Ctx }) {
  const [withRadio, setWithRadio] = useState(true);
  const [link, setLink] = useState("");
  const [err, setErr] = useState("");
  const [shownQr, setShownQr] = useState(false);
  const [join, setJoin] = useState("");
  const [joinRadio, setJoinRadio] = useState(true);
  const [joined, setJoined] = useState("");
  const edited = JSON.stringify(c.draft.channels) !== JSON.stringify(c.read.channels);
  const make = async () => {
    setErr(""); setShownQr(false);
    try { setLink(await api.channelUrl(c.read.channels, withRadio ? (c.read.config.lora ?? null) : null)); }
    catch (e) { setLink(""); setErr(String(e)); }
  };
  const doJoin = async () => {
    setErr(""); setJoined("");
    try {
      const set = await api.parseChannelUrl(join);
      c.replace?.((d) => joinDraft(d, set, joinRadio));
      setJoined(`${set.settings.length} channel${set.settings.length === 1 ? "" : "s"} from the link are in your changes${joinRadio && set.lora_config ? ", with its radio settings" : ""}. Review them, then write.`);
      setJoin("");
    } catch (e) { setErr(String(e)); }
  };
  return (
    <div className="card" style={{ marginTop: 18 }}>
      <div className="lbl">Share with phones and other radios</div>
      <p className="sub" style={{ margin: "6px 0 10px" }}>A channel link or QR code is how the phone apps join channels. It holds the channel keys, so share it only with people who should be on these channels.</p>
      <div className="row" style={{ justifyContent: "flex-start", flexWrap: "wrap", marginTop: 0 }}>
        <label className="tog" style={{ gap: 8 }}><input type="checkbox" checked={withRadio} onChange={(e) => { setWithRadio(e.target.checked); setLink(""); }} /> Include radio settings (region and preset)</label>
        <button className="btn small" onClick={make}>Make a share link</button>
      </div>
      {edited && <p className="h">The link shows the channels on the radio now, not your unwritten changes.</p>}
      {link && (
        <div style={{ marginTop: 10 }}>
          <div className="keyrow">
            <input type="text" readOnly aria-label="Channel link" value={shownQr ? link : `${link.slice(0, 34)}… (holds keys)`} />
            <button className="btn small" onClick={() => navigator.clipboard?.writeText(link).catch(() => {})}>Copy link</button>
            <button className="btn small" onClick={() => setShownQr(!shownQr)}>{shownQr ? "Hide" : "Show QR code"}</button>
          </div>
          {shownQr && <div style={{ background: "#fff", padding: 8, width: 232, marginTop: 10, borderRadius: 6 }} role="img" aria-label="QR code of the channel link" dangerouslySetInnerHTML={{ __html: qrSvg(link, 4).replace("<svg", '<svg width="216" height="216"') }} />}
        </div>
      )}
      <div className="lbl" style={{ marginTop: 16 }}>Join channels from a link</div>
      <form className="keyrow" style={{ marginTop: 6, flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); if (join.trim()) doJoin(); }}>
        <input type="text" aria-label="Channel link to join" placeholder="https://meshtastic.org/e/#…" value={join} onChange={(e) => setJoin(e.target.value)} spellCheck={false} autoComplete="off" />
        <button className="btn small" disabled={!join.trim() || !inApp} title={inApp ? "" : "Works in the app"}>Use these channels</button>
        <label className="tog" style={{ gap: 8, flexBasis: "100%" }}><input type="checkbox" checked={joinRadio} onChange={(e) => setJoinRadio(e.target.checked)} /> Also use the link's radio settings (preset; region only if the link sets one)</label>
      </form>
      <p className="h">The link's channels replace this radio's channels, in order. Nothing is written until you review the changes.</p>
      {joined && <div className="banner" style={{ marginTop: 8 }}>{joined}</div>}
      {err && <div className="errbox" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  );
}
