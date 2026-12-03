// Which firmware version first has each setting, and checks on keys typed in by
// hand. Pure logic, tested in fieldSince.test.ts.
import since from "./fieldSince.json";
import { atLeast, versionParts } from "./fwNotes";

const SINCE = since as Record<string, string>;

/**
 * The firmware version a setting needs, when the radio's firmware is older than
 * that; otherwise null. `msg` is the protobuf message ("Config.LoRaConfig").
 * Unknown radio versions never block anything.
 */
export function needsNewer(msg: string, field: string, radioFw: string): string | null {
  const need = SINCE[`${msg}.${field}`];
  if (!need || !versionParts(radioFw)) return null;
  return atLeast(radioFw, need) ? null : need;
}

export type ParsedKey = { ok: true; key: string; msg: string } | { ok: false; msg: string };

/**
 * A channel key pasted by hand, as base64 (what Meshtastic shows) or hex.
 * Returns it as base64, which is how Forge stores keys.
 */
export function parseKey(text: string): ParsedKey {
  const t = text.trim().replace(/^base64:/i, "");
  if (!t) return { ok: false, msg: "Paste a key." };
  let bytes: number[] | null = null;
  const hex = t.replace(/^0x/i, "").replace(/[\s:-]/g, "");
  if (/^[0-9a-f]+$/i.test(hex) && (hex.length === 32 || hex.length === 64)) {
    bytes = hex.match(/../g)!.map((h) => parseInt(h, 16));
  } else {
    const b64 = t.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return { ok: false, msg: "That isn't a key: use base64 (like the Meshtastic app shows) or hex." };
    try {
      const pad = b64.length % 4 ? b64 + "=".repeat(4 - (b64.length % 4)) : b64;
      bytes = [...atob(pad)].map((ch) => ch.charCodeAt(0));
    } catch {
      return { ok: false, msg: "That isn't valid base64." };
    }
  }
  if (bytes.length === 1) return { ok: false, msg: "That's a one-byte shorthand for a well-known key, not a private one. Use the Default button for it." };
  if (bytes.length !== 16 && bytes.length !== 32) return { ok: false, msg: `That's ${bytes.length} bytes; a key is 16 bytes (AES-128) or 32 bytes (AES-256).` };
  if (bytes.every((b) => b === 0)) return { ok: false, msg: "All zeros isn't a usable key." };
  const key = btoa(String.fromCharCode(...bytes));
  return { ok: true, key, msg: `A ${bytes.length === 16 ? "AES-128" : "AES-256"} key. Every radio on this channel needs the same one.` };
}
