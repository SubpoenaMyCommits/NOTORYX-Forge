// Sharing: channel links and QR codes, passphrase-locked files, secret-free
// templates and printable radio cards. Pure logic, tested in share.test.ts.
import qrcode from "qrcode-generator";
import { clone, draftOf, keyKind } from "./model";
import { KEEP_SECTIONS } from "./clone";
import type { Json, Obj, Plan, RadioState } from "./types";

// ---------- QR codes ----------

/** A QR code as an SVG string (dark modules on white, with the quiet zone). */
export function qrSvg(text: string, cell = 4): string {
  const q = qrcode(0, "M");
  q.addData(text, "Byte");
  q.make();
  return q.createSvgTag({ cellSize: cell, margin: cell * 4, scalable: true });
}

// ---------- Joining channels from a link ----------

/** What a channel link holds, as Forge's Rust side decodes it. */
export interface ChannelSet { settings: Obj[]; lora_config?: Obj }

/** LoRa settings a link may carry that decide whether radios can hear each other. */
const LINK_LORA = ["use_preset", "modem_preset", "bandwidth", "spread_factor", "coding_rate", "region", "channel_num", "hop_limit", "tx_enabled"];

/**
 * Put a link's channels into the radio's draft: slot 0 becomes the primary,
 * the rest secondary, and the radio's other slots are emptied so it matches
 * the link exactly. With `lora`, the link's radio settings come too.
 */
export function joinDraft(d: Plan, set: ChannelSet, lora: boolean): Plan {
  const out = clone(d) as Plan;
  out.channels = out.channels.map((was, i) => {
    const s = set.settings[i];
    return s ? { ...was, index: was.index ?? i, role: i === 0 ? "PRIMARY" : "SECONDARY", settings: clone(s) as Obj }
      : { ...was, index: was.index ?? i, role: i === 0 ? "PRIMARY" : "DISABLED" };
  });
  if (lora && set.lora_config && out.config.lora) {
    for (const k of LINK_LORA) {
      const v = set.lora_config[k];
      // A link without a region leaves the radio's own (UNSET would silence it).
      if (v === undefined || (k === "region" && (v === "UNSET" || v === 0))) continue;
      out.config.lora[k] = clone(v);
    }
  }
  return out;
}

// ---------- Passphrase-locked files ----------

/** A file locked with a passphrase: PBKDF2-SHA-256 to an AES-256-GCM key. */
export interface Sealed { kind: "notoryx-forge-sealed"; version: 1; holds: string; kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string }; iv: string; data: string }

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const ITERATIONS = 600_000;

async function keyFrom(pass: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass.normalize("NFC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** How good a passphrase is, as advice; null when it's fine. */
export function passphraseProblem(pass: string): string | null {
  if (pass.length < 10) return "Use at least 10 characters. A few unrelated words work well.";
  if (/^(.)\1+$/.test(pass) || /^(0123456789|1234567890|password|passphrase)/i.test(pass)) return "That's too easy to guess.";
  return null;
}

/** Lock `text` (a kit or other file) with a passphrase. `holds` names what's inside. */
export async function seal(text: string, pass: string, holds: string, iterations = ITERATIONS): Promise<Sealed> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFrom(pass, salt, iterations);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(holds) }, key, new TextEncoder().encode(text));
  return { kind: "notoryx-forge-sealed", version: 1, holds, kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: b64(salt) }, iv: b64(iv), data: b64(data) };
}

export const isSealed = (v: unknown): v is Sealed => !!v && typeof v === "object" && (v as Sealed).kind === "notoryx-forge-sealed";

/** Unlock a sealed file. Throws a plain message for a wrong passphrase or a damaged file. */
export async function unseal(s: Sealed, pass: string): Promise<string> {
  if (s.version !== 1 || s.kdf?.name !== "PBKDF2" || s.kdf.hash !== "SHA-256") throw new Error("This file was locked by a newer Forge. Update Forge to open it.");
  if (!(s.kdf.iterations >= 100_000 && s.kdf.iterations <= 10_000_000)) throw new Error("This locked file is damaged.");
  const key = await keyFrom(pass, unb64(s.kdf.salt), s.kdf.iterations);
  try {
    const out = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(s.iv), additionalData: new TextEncoder().encode(s.holds) }, key, unb64(s.data));
    return new TextDecoder().decode(out);
  } catch {
    throw new Error("Wrong passphrase, or the file was changed.");
  }
}

// ---------- Templates: settings without anything secret ----------

export interface Template {
  kind: "notoryx-forge-template";
  version: 1;
  name: string;
  made: string;
  from: { firmware: string; hardware: string };
  config: Record<string, Obj>;
  module_config: Record<string, Obj>;
  /** Channel settings; private keys are left out and marked "private". */
  channels: { index: number; role: string; settings: Obj; key: "default" | "open" | "private" }[];
}

/** Field names that hold passwords or keys anywhere in the settings. */
const SECRET_FIELD = /psk|password|private_key|admin_key|wifi_psk|secret|token/i;

function stripSecrets(v: Json): Json {
  if (Array.isArray(v)) return v.map(stripSecrets);
  if (v && typeof v === "object") {
    const o: Obj = {};
    for (const [k, x] of Object.entries(v)) if (!SECRET_FIELD.test(k)) o[k] = stripSecrets(x);
    return o;
  }
  return v;
}

/**
 * A template of a radio's settings that's safe to share: no name, no keys, no
 * passwords, no Wi-Fi network, no Bluetooth pairing, no private channel keys.
 */
export function makeTemplate(st: RadioState, name: string, made = new Date().toISOString()): Template {
  const config: Record<string, Obj> = {};
  for (const [k, v] of Object.entries(st.config)) if (!KEEP_SECTIONS.includes(k)) config[k] = stripSecrets(v) as Obj;
  const module_config: Record<string, Obj> = {};
  for (const [k, v] of Object.entries(st.module_config)) module_config[k] = stripSecrets(v) as Obj;
  const channels = st.channels.map((c, i) => {
    const s = (c.settings ?? {}) as Obj;
    const kind = keyKind(String(s.psk ?? ""));
    const key: Template["channels"][number]["key"] = kind === "default" ? "default" : kind === "open" ? "open" : "private";
    const settings = stripSecrets(s) as Obj;
    if (key !== "private") settings.psk = String(s.psk ?? "");
    return { index: Number(c.index ?? i), role: String(c.role ?? "DISABLED"), settings, key };
  });
  return {
    kind: "notoryx-forge-template", version: 1, name, made,
    from: { firmware: String(st.metadata?.firmware_version ?? ""), hardware: String(st.metadata?.hw_model ?? "") },
    config, module_config, channels,
  };
}

export const isTemplate = (v: unknown): v is Template => !!v && typeof v === "object" && (v as Template).kind === "notoryx-forge-template";

/**
 * A radio's draft with a template laid over it. The radio keeps its own name,
 * keys, passwords, Wi-Fi and pairing. A private channel keeps the radio's own
 * key when that slot already has one; otherwise it's listed in `needKeys`.
 */
export function applyTemplate(t: Template, target: RadioState): { draft: Plan; needKeys: number[] } {
  const d = draftOf(target);
  const merge = (into: Obj, from: Obj) => {
    for (const [k, v] of Object.entries(from)) {
      if (v && typeof v === "object" && !Array.isArray(v) && into[k] && typeof into[k] === "object" && !Array.isArray(into[k])) merge(into[k] as Obj, v as Obj);
      else into[k] = clone(v);
    }
  };
  for (const [k, v] of Object.entries(t.config)) if (d.config[k] && !KEEP_SECTIONS.includes(k)) merge(d.config[k], v);
  for (const [k, v] of Object.entries(t.module_config)) if (d.module_config[k]) merge(d.module_config[k], v);
  const needKeys: number[] = [];
  d.channels = d.channels.map((was, i) => {
    const tc = t.channels.find((c) => c.index === Number(was.index ?? i));
    if (!tc) return was;
    const own = String(((was.settings ?? {}) as Obj).psk ?? "");
    const settings = { ...(clone(tc.settings) as Obj) };
    if (tc.key === "private") {
      const ownKind = keyKind(own);
      if (ownKind === "aes128" || ownKind === "aes256") settings.psk = own;
      else { settings.psk = own; if (tc.role !== "DISABLED") needKeys.push(i); }
    }
    return { ...was, role: tc.role, settings };
  });
  return { draft: d, needKeys };
}

// ---------- Printable radio cards ----------

export interface Card { name: string; short: string; nodeId: string; hardware: string; owner: string; place: string; channels: string[]; qr?: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A printable page of radio cards (HTML). QR codes are only added when asked for. */
export function cardsHtml(cards: Card[], title = "Radio cards"): string {
  const card = (c: Card) => `<section class="card">
  <div class="top"><b>${esc(c.name || "Unnamed")}</b><span>${esc(c.short)}</span></div>
  <dl>
    <dt>Node</dt><dd class="mono">${esc(c.nodeId)}</dd>
    ${c.hardware ? `<dt>Hardware</dt><dd>${esc(c.hardware)}</dd>` : ""}
    ${c.owner ? `<dt>Carried by</dt><dd>${esc(c.owner)}</dd>` : ""}
    ${c.place ? `<dt>Lives at</dt><dd>${esc(c.place)}</dd>` : ""}
    <dt>Channels</dt><dd>${c.channels.length ? c.channels.map(esc).join(", ") : "—"}</dd>
  </dl>
  ${c.qr ? `<div class="qr">${qrSvg(c.qr, 3)}<small>Scan in the Meshtastic app to join these channels. This code holds the channel keys: keep the card safe.</small></div>` : ""}
</section>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body { font: 13px/1.4 -apple-system, "Segoe UI", Roboto, sans-serif; margin: 12mm; color: #111; }
  h1 { font-size: 16px; margin: 0 0 8mm; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6mm; }
  .card { border: 1px solid #222; border-radius: 3mm; padding: 4mm 5mm; break-inside: avoid; }
  .top { display: flex; justify-content: space-between; align-items: baseline; font-size: 16px; border-bottom: 1px solid #ccc; padding-bottom: 2mm; margin-bottom: 2mm; }
  .top span { font: 600 14px ui-monospace, Menlo, monospace; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 1mm 4mm; margin: 0; }
  dt { color: #555; } dd { margin: 0; } .mono { font-family: ui-monospace, Menlo, monospace; }
  .qr { display: flex; gap: 4mm; align-items: center; margin-top: 3mm; } .qr svg { width: 32mm; height: 32mm; flex: none; }
  .qr small { color: #555; }
  @media print { body { margin: 8mm; } h1 { display: none; } }
</style></head><body>
<h1>${esc(title)} · print this page</h1>
<div class="grid">
${cards.map(card).join("\n")}
</div>
</body></html>
`;
}
