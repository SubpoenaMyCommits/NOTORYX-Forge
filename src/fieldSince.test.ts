import { describe, expect, it } from "vitest";
import { needsNewer, parseKey } from "./fieldSince";

describe("needsNewer", () => {
  it("marks a 2.8 setting on a 2.7 radio", () => {
    expect(needsNewer("Config.SecurityConfig", "packet_signature_policy", "2.7.26.54e0d8d")).toBe("2.8.0");
  });
  it("allows it on a new enough radio", () => {
    expect(needsNewer("Config.SecurityConfig", "packet_signature_policy", "2.8.3.65961e2")).toBeNull();
  });
  it("never blocks old settings or unknown firmware", () => {
    expect(needsNewer("Config.LoRaConfig", "hop_limit", "2.5.0")).toBeNull();
    expect(needsNewer("Config.SecurityConfig", "packet_signature_policy", "")).toBeNull();
    expect(needsNewer("Config.SecurityConfig", "packet_signature_policy", "unknown")).toBeNull();
  });
});

describe("parseKey", () => {
  const k16 = btoa(String.fromCharCode(...Array.from({ length: 16 }, (_, i) => i + 1)));
  it("takes base64 keys of 16 and 32 bytes", () => {
    expect(parseKey(k16)).toMatchObject({ ok: true, key: k16 });
    const k32 = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 200 - i)));
    expect(parseKey(` ${k32}\n`)).toMatchObject({ ok: true, key: k32 });
  });
  it("takes hex and the base64: prefix", () => {
    expect(parseKey("0102030405060708090a0b0c0d0e0f10")).toMatchObject({ ok: true, key: k16 });
    expect(parseKey(`base64:${k16}`)).toMatchObject({ ok: true, key: k16 });
  });
  it("refuses wrong sizes, junk, zeros and the one-byte shorthand", () => {
    expect(parseKey("AQ==").ok).toBe(false);
    expect(parseKey("abc$%").ok).toBe(false);
    expect(parseKey(btoa("short")).ok).toBe(false);
    expect(parseKey("00".repeat(16)).ok).toBe(false);
    expect(parseKey("").ok).toBe(false);
  });
});
