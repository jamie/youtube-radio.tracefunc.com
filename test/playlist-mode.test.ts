import { describe, expect, it } from "vitest";
import { nextPlaylistMode, playlistModeInfo } from "../src/playlist-mode";

describe("playlist modes", () => {
  it("cycles through modes in order and wraps around", () => {
    expect(nextPlaylistMode("default")).toMatchObject({ id: "keep", emoji: "🔒", showsStaleClock: false });
    expect(nextPlaylistMode("keep")).toMatchObject({ id: "default", emoji: "", showsStaleClock: true });
  });

  it("falls back to default for unknown stored values", () => {
    expect(playlistModeInfo("something-else")).toMatchObject({ id: "default", showsStaleClock: true });
  });
});
