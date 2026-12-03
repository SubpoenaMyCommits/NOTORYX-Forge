import { describe, expect, it } from "vitest";
import { buildFleet, csvCell, fleetCsv, updateDue } from "./fleet";
import type { SnapshotEntry } from "./types";

const e = (node_id: string, read_at: string, name = "", system?: "meshtastic" | "meshcore"): SnapshotEntry =>
  ({ file: `${node_id}-${read_at}.json`, node_id, read_at, name, label: "read", system });

describe("buildFleet", () => {
  it("makes one row per radio with its newest read, oldest read and count", () => {
    const rows = buildFleet([
      e("!aaaa0001", "2026-11-01T10:00:00Z", "Base"),
      e("aaaa0001", "2026-12-01T10:00:00Z", "Base renamed"),
      e("!AAAA0001", "2026-10-01T10:00:00Z", ""),
      e("!bbbb0002", "2026-11-15T10:00:00Z", "Truck"),
      e("deadbeef", "2026-11-20T10:00:00Z", "Hill", "meshcore"),
    ]);
    expect(rows.map((r) => r.name)).toEqual(["Base renamed", "Hill", "Truck"]);
    expect(rows[0]).toMatchObject({ reads: 3, firstSeen: "2026-10-01T10:00:00Z", system: "meshtastic" });
    expect(rows[1].system).toBe("meshcore");
  });
  it("keeps a Meshtastic and a MeshCore radio with the same id apart", () => {
    expect(buildFleet([e("abcd", "2026-01-01"), e("abcd", "2026-01-02", "", "meshcore")])).toHaveLength(2);
  });
});

describe("updateDue", () => {
  it("compares the radio with the pack", () => {
    expect(updateDue("2.7.24.1a2b3c4", "2.7.26.54e0d8d")).toBe(true);
    expect(updateDue("2.7.26.54e0d8d", "2.7.26.54e0d8d")).toBe(false);
    expect(updateDue("v1.18.0", "1.19.0")).toBe(true);
    expect(updateDue("", "1.19.0")).toBe(false);
    expect(updateDue("1.19.0", undefined)).toBe(false);
  });
});

describe("CSV", () => {
  it("quotes, and defuses cells that look like formulas", () => {
    expect(csvCell("Base, camp")).toBe('"Base, camp"');
    expect(csvCell('Say "hi"')).toBe('"Say ""hi"""');
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("-5")).toBe("'-5");
    expect(csvCell(3)).toBe("3");
  });
  it("writes a header and one line per radio", () => {
    const [row] = buildFleet([e("!aaaa0001", "2026-12-01T10:00:00Z", "Base")]);
    const csv = fleetCsv([{ row, due: true, note: { owner: "Sam", place: "Hut", notes: "" } }]);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[0].startsWith("Name,System,Node")).toBe(true);
    expect(lines[1]).toContain("Base,Meshtastic,!aaaa0001");
    expect(lines[1]).toContain(",yes,");
    expect(lines[1]).toContain("Sam,Hut");
  });
});
