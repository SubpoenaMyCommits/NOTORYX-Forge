import { useState } from "react";
import type { Field, Json, Obj, Plan, RadioState, Schema } from "./types";
import { bytes, DEFAULT_KEY, getPath, keyKind, pretty, randomKey, usSlotMHz } from "./model";
import type { Group, Pick } from "./groups";

type Area = "owner" | "config" | "module_config";

interface Ctx {
  schema: Schema;
  read: RadioState;
  draft: Plan;
  query: string;
  set: (area: Area | "channel", key: string | number | undefined, path: string[], v: Json) => void;
}

const msgFor = (s: Schema, area: Area, section?: string) =>
  s.messages[s.sections[area === "owner" ? "owner" : `${area}.${section}`]] ?? [];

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

function Input({ f, v, onChange, id }: { f: Field; v: Json; onChange: (v: Json) => void; id: string }) {
  const [shown, setShown] = useState(false);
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
      return <button id={id} className="sw" role="switch" aria-checked={v === true} onClick={() => onChange(!(v === true))} />;
    case "enum":
      return (
        <select id={id} value={String(v ?? "")} onChange={(e) => onChange(e.target.value)}>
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

function FieldBox({ c, area, section, f, path, hint }: { c: Ctx; area: Area; section?: string; f: Field; path: string[]; hint?: string }) {
  const before = getPath(readSection(c.read, area, section), path);
  const now = getPath(readSection(c.draft, area, section), path);
  const changed = JSON.stringify(before) !== JSON.stringify(now);
  // Radios often store 0 for "use the default", so only judge values you change.
  const err = changed ? validate(f, now) : null;
  const id = `f-${area}-${section ?? ""}-${path.join("-")}`;
  const isBool = f.kind === "bool" && !f.repeated;
  return (
    <div className={`f${changed ? " chg" : ""}${err ? " bad" : ""}`}>
      {isBool ? (
        <div className="tog"><span className="name" id={`${id}-l`}>{labelOf(f)}</span>
          <Input f={f} v={now} id={id} onChange={(v) => c.set(area, section, path, v)} />
        </div>
      ) : (
        <>
          <label htmlFor={id}>{labelOf(f)}</label>
          <Input f={f} v={now} id={id} onChange={(v) => c.set(area, section, path, v)} />
        </>
      )}
      {f.name === "channel_num" && typeof now === "number" && <span className="h">{usSlotMHz(now)} on the US band plan</span>}
      {(hint || f.description) && <span className="h">{hint ?? f.description}</span>}
      {f.sensitive && <span className="h">Kept exactly as read unless you change it on purpose.</span>}
      {err && <span className="err">{err}</span>}
      {changed && !f.sensitive && <span className="was">was {pretty(before)}</span>}
      <span className="tech">{[area === "owner" ? "owner" : `${area === "config" ? "config" : "module"}.${section}`, ...path].join(".")}</span>
    </div>
  );
}

function Fields({ c, area, section, msg, prefix = [] }: { c: Ctx; area: Area; section?: string; msg: Field[]; prefix?: string[] }) {
  const flat = msg.filter((f) => f.kind !== "message" || f.repeated);
  const nested = msg.filter((f) => f.kind === "message" && !f.repeated && f.message);
  const shown = flat.filter((f) => !f.deprecated && matches(c.query, f));
  return (
    <>
      <div className="fields">
        {shown.map((f) => <FieldBox key={f.name} c={c} area={area} section={section} f={f} path={[...prefix, f.name]} />)}
      </div>
      {nested.map((f) => (
        <div key={f.name}>
          <h2>{labelOf(f)}</h2>
          <Fields c={c} area={area} section={section} msg={c.schema.messages[f.message!] ?? []} prefix={[...prefix, f.name]} />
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
        return <FieldBox key={`${p.area}.${p.section}.${p.field}`} c={c} area={p.area} section={p.section} f={f} path={[p.field]} hint={p.hint} />;
      })}
    </div>
  );
}

function Channels({ c }: { c: Ctx }) {
  const [slot, setSlot] = useState(0);
  const [shown, setShown] = useState(false);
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
            <button key={i} className={`slot${used ? " used" : ""}${i === slot ? " on" : ""}${dirty ? " chg" : ""}`} onClick={() => { setSlot(i); setShown(false); }}>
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
          </div>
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
      {g.special === "channels" && <Channels c={c} />}
      {g.picks && <Picks c={c} picks={g.picks} />}
      {g.section && <Fields c={c} area={g.section.area} section={g.section.key} msg={msgFor(c.schema, g.section.area, g.section.key)} />}
    </section>
  );
}

export type { Ctx };
