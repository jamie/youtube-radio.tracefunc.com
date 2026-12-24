import { describe, expect, it } from "vitest";
import { ageInWeeks, computeProgressGlyph, computeStaleClock } from "../src/progress-glyph";

describe("computeProgressGlyph", () => {
  it("treats unknown duration as unwatched, regardless of progress_seconds", () => {
    expect(computeProgressGlyph(0, null)).toEqual({ char: "▁", percent: 0, state: "unwatched" });
    expect(computeProgressGlyph(50, null)).toEqual({ char: "▁", percent: 0, state: "unwatched" });
  });

  it("treats zero progress as unwatched", () => {
    expect(computeProgressGlyph(0, 100)).toEqual({ char: "▁", percent: 0, state: "unwatched" });
  });

  it("scales the block character with percent while in progress", () => {
    expect(computeProgressGlyph(50, 100)).toMatchObject({ percent: 0.5, state: "in-progress" });
    expect(computeProgressGlyph(10, 100).char).toBe("▁");
    expect(computeProgressGlyph(90, 100).char).toBe("▇");
  });

  it("never shows the full block below the 95% done threshold", () => {
    const glyph = computeProgressGlyph(94, 100);
    expect(glyph.state).toBe("in-progress");
    expect(glyph.char).not.toBe("█");
  });

  it("is done at exactly 95% and above", () => {
    expect(computeProgressGlyph(95, 100)).toMatchObject({ char: "█", state: "done" });
    expect(computeProgressGlyph(100, 100)).toMatchObject({ char: "█", state: "done" });
  });

  it("clamps percent to 100% if progress somehow exceeds duration", () => {
    expect(computeProgressGlyph(150, 100)).toMatchObject({ percent: 1, state: "done" });
  });
});

describe("computeStaleClock", () => {
  const now = new Date("2026-08-20T00:00:00Z");

  it("counts whole weeks since publication", () => {
    expect(ageInWeeks("2026-08-20T00:00:00Z", now)).toBe(0);
    expect(ageInWeeks("2026-07-23T00:00:00Z", now)).toBe(4);
    expect(ageInWeeks("2026-07-23T00:00:01Z", now)).toBe(3);
  });

  it("returns null for videos under 4 weeks old", () => {
    expect(computeStaleClock(0, 100, "2026-07-23T00:00:01Z", now)).toBeNull();
    expect(computeStaleClock(0, 100, "2026-08-13T00:00:00Z", now)).toBeNull();
  });

  it("shows a clock whose hour hand matches the video's age in weeks", () => {
    // 4 weeks old -> 4 o'clock, 5 weeks -> 5 o'clock, etc.
    expect(computeStaleClock(0, 100, "2026-07-23T00:00:00Z", now)).toBe("🕓");
    expect(computeStaleClock(0, 100, "2026-07-16T00:00:00Z", now)).toBe("🕔");
    expect(computeStaleClock(0, 100, "2026-06-04T00:00:00Z", now)).toBe("🕚");
  });

  it("caps the hour hand at 12 for videos 12+ weeks old", () => {
    expect(computeStaleClock(0, 100, "2026-05-28T00:00:00Z", now)).toBe("🕛");
    expect(computeStaleClock(0, 100, "2026-01-01T00:00:00Z", now)).toBe("🕛");
  });

  it("only applies to videos under 5% watched", () => {
    const fiveWeeksOld = "2026-07-16T00:00:00Z";
    expect(computeStaleClock(0, 100, fiveWeeksOld, now)).toBe("🕔");
    expect(computeStaleClock(4, 100, fiveWeeksOld, now)).toBe("🕔");
    expect(computeStaleClock(5, 100, fiveWeeksOld, now)).toBeNull();
    expect(computeStaleClock(50, 100, fiveWeeksOld, now)).toBeNull();
  });

  it("treats unknown duration as 0% watched", () => {
    expect(computeStaleClock(50, null, "2026-07-16T00:00:00Z", now)).toBe("🕔");
  });
});
