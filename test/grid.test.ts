import { describe, expect, it } from "vitest";
import {
  buildWeekColumns,
  formatWeekLabel,
  groupVideosByWeek,
  sortPlaylists,
  weekKey,
  type PlaylistWithVideos,
} from "../src/grid";
import type { VideoRow } from "../src/db/queries";

function video(overrides: Partial<VideoRow>): VideoRow {
  return {
    id: 1,
    playlist_id: 1,
    videoid: "v1",
    title: "Video",
    published_at: "2026-01-01T00:00:00Z",
    duration_seconds: null,
    progress_seconds: 0,
    last_watched_at: null,
    created_at: "2026-01-01T00:00:00Z",
    deleted_at: null,
    ...overrides,
  };
}

describe("weekKey", () => {
  it("returns the Monday of the containing week, in UTC", () => {
    // 2026-01-01 is a Thursday.
    expect(weekKey("2026-01-01T12:00:00Z")).toBe("2025-12-29");
    // A Monday should map to itself.
    expect(weekKey("2025-12-29T00:00:00Z")).toBe("2025-12-29");
    // A Sunday belongs to the week that started the previous Monday.
    expect(weekKey("2026-01-04T23:59:00Z")).toBe("2025-12-29");
  });
});

describe("buildWeekColumns / groupVideosByWeek", () => {
  it("collects distinct sorted week columns across playlists and groups videos into them", () => {
    const playlists: PlaylistWithVideos[] = [
      {
        id: 1,
        youtube_playlist_id: "PL1",
        url: "u1",
        title: "P1",
        channel: "C1",
        created_at: "x",
        last_synced_at: null,
        last_sync_error: null,
        mode: "default",
        source_type: "playlist",
        videos: [
          video({ id: 1, videoid: "a", published_at: "2026-01-01T00:00:00Z" }),
          video({ id: 2, videoid: "b", published_at: "2026-01-02T00:00:00Z" }),
        ],
      },
      {
        id: 2,
        youtube_playlist_id: "PL2",
        url: "u2",
        title: "P2",
        channel: "C2",
        created_at: "x",
        last_synced_at: null,
        last_sync_error: null,
        mode: "default",
        source_type: "playlist",
        videos: [video({ id: 3, videoid: "c", published_at: "2026-01-15T00:00:00Z" })],
      },
    ];

    const columns = buildWeekColumns(playlists);
    expect(columns).toEqual(["2025-12-29", "2026-01-12"]);

    const grouped = groupVideosByWeek(playlists[0]!);
    expect(grouped.get("2025-12-29")?.map((v) => v.videoid)).toEqual(["a", "b"]);
    expect(grouped.has("2026-01-12")).toBe(false);
  });
});

describe("formatWeekLabel", () => {
  it("drops the year", () => {
    expect(formatWeekLabel("2026-08-24")).toBe("08-24");
  });
});

describe("sortPlaylists", () => {
  const playlist = (id: number, title: string | null, videoCount: number): PlaylistWithVideos => ({
    id,
    youtube_playlist_id: `PL${id}`,
    url: `u${id}`,
    title,
    channel: null,
    created_at: "x",
    last_synced_at: null,
    last_sync_error: null,
    mode: "default",
    source_type: "playlist",
    videos: Array.from({ length: videoCount }, (_, i) => video({ id: i, videoid: `v${id}-${i}` })),
  });

  it("puts playlists without videos last, alphabetical within each group", () => {
    const sorted = sortPlaylists([
      playlist(1, "Alpha (empty)", 0),
      playlist(2, "Zeta", 1),
      playlist(3, "Beta", 2),
      playlist(4, "Aardvark (empty)", 0),
      playlist(5, null, 1),
    ]);
    expect(sorted.map((p) => p.id)).toEqual([3, 5, 2, 4, 1]);
  });
});
