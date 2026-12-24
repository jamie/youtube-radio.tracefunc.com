import { describe, expect, it } from "vitest";
import { pickNextVideo, type NextVideoCandidate } from "../src/next-video";

function candidate(overrides: Partial<NextVideoCandidate>): NextVideoCandidate {
  return {
    videoId: "v1",
    playlistId: "p1",
    week: "2026-08-03",
    publishedAt: "2026-08-03T00:00:00Z",
    progressPercent: 0,
    startSeconds: 0,
    ...overrides,
  };
}

describe("pickNextVideo", () => {
  it("returns null when there are no eligible videos", () => {
    expect(pickNextVideo([], null)).toBeNull();
  });

  it("only considers candidates in the 3 oldest weeks", () => {
    const picked = pickNextVideo(
      [
        candidate({ videoId: "w1", week: "2026-08-03", publishedAt: "2026-08-03T00:00:00Z" }),
        candidate({ videoId: "w4", week: "2026-08-24", publishedAt: "2026-08-24T00:00:00Z" }),
      ],
      "p1",
    );
    expect(picked?.videoId).toBe("w1");
  });

  it("avoids repeating the currently playing playlist when another has candidates", () => {
    const picked = pickNextVideo(
      [
        candidate({ videoId: "a1", playlistId: "a" }),
        candidate({ videoId: "a2", playlistId: "a" }),
        candidate({ videoId: "b1", playlistId: "b", publishedAt: "2026-08-04T00:00:00Z" }),
      ],
      "a",
    );
    expect(picked?.videoId).toBe("b1");
  });

  it("falls back to the current playlist if it is the only one with candidates", () => {
    const picked = pickNextVideo([candidate({ videoId: "a1", playlistId: "a" })], "a");
    expect(picked?.videoId).toBe("a1");
  });

  it("prefers the playlist with the most candidate videos", () => {
    const picked = pickNextVideo(
      [
        candidate({ videoId: "a1", playlistId: "a" }),
        candidate({ videoId: "b1", playlistId: "b" }),
        candidate({ videoId: "b2", playlistId: "b", publishedAt: "2026-08-04T00:00:00Z" }),
      ],
      null,
    );
    expect(picked?.videoId).toBe("b1");
  });

  it("prefers a video with more than 5% progress", () => {
    const picked = pickNextVideo(
      [
        candidate({ videoId: "old", publishedAt: "2026-08-03T00:00:00Z", progressPercent: 0 }),
        candidate({ videoId: "new", publishedAt: "2026-08-04T00:00:00Z", progressPercent: 0.06 }),
      ],
      null,
    );
    expect(picked?.videoId).toBe("new");
  });

  it("does not count exactly 5% as more than 5%, falling back to the oldest", () => {
    const picked = pickNextVideo(
      [
        candidate({ videoId: "older", publishedAt: "2026-08-03T00:00:00Z", progressPercent: 0 }),
        candidate({ videoId: "at-five", publishedAt: "2026-08-04T00:00:00Z", progressPercent: 0.05 }),
      ],
      null,
    );
    expect(picked?.videoId).toBe("older");
  });

  it("otherwise chooses the oldest video", () => {
    const picked = pickNextVideo(
      [
        candidate({ videoId: "newer", publishedAt: "2026-08-05T00:00:00Z" }),
        candidate({ videoId: "oldest", publishedAt: "2026-08-03T00:00:00Z" }),
        candidate({ videoId: "middle", publishedAt: "2026-08-04T00:00:00Z" }),
      ],
      null,
    );
    expect(picked?.videoId).toBe("oldest");
  });
});
