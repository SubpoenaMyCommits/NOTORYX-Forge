import { describe, expect, it } from "vitest";
import { parseSaved, pick, toggleNight, FRESH } from "./lookState";

describe("looks", () => {
  it("new installs start on BLACKOUT", () => {
    expect(parseSaved(null)).toEqual(FRESH);
    expect(parseSaved(null).look).toBe("blackout");
  });

  it("keeps a saved look that still exists", () => {
    expect(parseSaved(JSON.stringify({ look: "forge", dim: 0.5 })).look).toBe("forge");
    expect(parseSaved(JSON.stringify({ look: "nvg", dim: 0.4, lastNight: "nvg" }))).toMatchObject({ look: "nvg", dim: 0.4, lastNight: "nvg" });
  });

  it("falls back to BLACKOUT for removed, unknown or broken settings", () => {
    expect(parseSaved(JSON.stringify({ look: "removed-look" })).look).toBe("blackout");
    expect(parseSaved(JSON.stringify({ look: 7 })).look).toBe("blackout");
    expect(parseSaved("not json").look).toBe("blackout");
    expect(parseSaved("null").look).toBe("blackout");
    expect(parseSaved(JSON.stringify({ look: "red", lastDay: "gone" })).lastDay).toBe("blackout");
  });

  it("clamps the night dimmer", () => {
    expect(parseSaved(JSON.stringify({ dim: 5 })).dim).toBe(1);
    expect(parseSaved(JSON.stringify({ dim: 0 })).dim).toBe(0.2);
  });

  it("night toggle returns to the last normal look", () => {
    const s = pick(FRESH, "day");
    const night = toggleNight(s);
    expect(night.look).toBe("red");
    expect(toggleNight(night).look).toBe("day");
    expect(toggleNight(toggleNight(FRESH)).look).toBe("blackout");
  });
});
