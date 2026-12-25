import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlaylistById, listVideosForPlaylist } from "../src/db/queries";
import { subscribeToPlaylist, updatePlaylistDetails } from "../src/playlists";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

describe("subscribeToPlaylist", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("records the playlist and seeds only the 10 most recent videos", async () => {
    fetchSpy.mockImplementation((input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith("/playlists")) {
        return Promise.resolve(
          jsonResponse({ items: [{ snippet: { title: "ASOT", channelTitle: "Armin van Buuren" } }] }),
        );
      }
      // 15 videos, published one day apart (all inside the rolling publish
      // cutoff) — only the newest 10 should be kept.
      const items = Array.from({ length: 15 }, (_, i) => ({
        snippet: {
          resourceId: { videoId: `v${i}` },
          title: `Episode ${i}`,
          publishedAt: new Date(Date.UTC(2026, 7, i + 1)).toISOString(),
        },
      }));
      return Promise.resolve(jsonResponse({ items }));
    });

    const playlist = await subscribeToPlaylist(
      env.DB,
      "key",
      "https://youtube.com/playlist?list=PLxyz",
    );

    expect(playlist.title).toBe("ASOT");
    expect(playlist.channel).toBe("Armin van Buuren");

    const videos = await listVideosForPlaylist(env.DB, playlist.id);
    expect(videos).toHaveLength(10);
    // Newest 10 of 0..14 are 5..14.
    const ids = videos.map((v) => v.videoid).sort();
    expect(ids).toEqual(["v10", "v11", "v12", "v13", "v14", "v5", "v6", "v7", "v8", "v9"]);
  });

  it("subscribes to a channel streams URL by resolving the handle and searching past streams", async () => {
    fetchSpy.mockImplementation((input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith("/channels")) {
        expect(url.searchParams.get("forHandle")).toBe("@alyandfila");
        return Promise.resolve(
          jsonResponse({ items: [{ id: "UCaly", snippet: { title: "Aly & Fila" } }] }),
        );
      }
      if (url.pathname.endsWith("/search")) {
        expect(url.searchParams.get("channelId")).toBe("UCaly");
        expect(url.searchParams.get("eventType")).toBe("completed");
        const items = Array.from({ length: 15 }, (_, i) => ({
          id: { videoId: `stream_v${i}` },
          snippet: {
            title: `Stream ${i}`,
            publishedAt: new Date(Date.UTC(2026, 7, i + 1)).toISOString(),
          },
        }));
        return Promise.resolve(jsonResponse({ items }));
      }
      throw new Error(`Unexpected fetch: ${input}`);
    });

    const playlist = await subscribeToPlaylist(
      env.DB,
      "key",
      "https://www.youtube.com/@alyandfila/streams",
    );

    expect(playlist.title).toBe("Aly & Fila");
    expect(playlist.channel).toBe("Aly & Fila");
    expect(playlist.youtube_playlist_id).toBe("UCaly");
    expect(playlist.source_type).toBe("streams");

    const videos = await listVideosForPlaylist(env.DB, playlist.id);
    expect(videos).toHaveLength(10);
    expect(videos.map((v) => v.videoid).sort()).toEqual([
      "stream_v10",
      "stream_v11",
      "stream_v12",
      "stream_v13",
      "stream_v14",
      "stream_v5",
      "stream_v6",
      "stream_v7",
      "stream_v8",
      "stream_v9",
    ]);
  });
});

describe("updatePlaylistDetails", () => {
  it("updates the title and re-derives the youtube playlist id from the new url", async () => {
    const fetchSpy = vi.fn().mockImplementation((input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith("/playlists")) {
        return Promise.resolve(jsonResponse({ items: [{ snippet: { title: "Old", channelTitle: "Old Channel" } }] }));
      }
      return Promise.resolve(jsonResponse({ items: [] }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const playlist = await subscribeToPlaylist(env.DB, "key", "https://youtube.com/playlist?list=PLold");

    const updated = await updatePlaylistDetails(env.DB, "key", playlist.id, {
      url: "https://youtube.com/playlist?list=PLnew",
      title: "New Name",
    });

    expect(updated.title).toBe("New Name");
    expect(updated.youtube_playlist_id).toBe("PLnew");
    expect(updated.source_type).toBe("playlist");

    const fetched = await getPlaylistById(env.DB, playlist.id);
    expect(fetched?.url).toBe("https://youtube.com/playlist?list=PLnew");

    vi.unstubAllGlobals();
  });

  it("switches a playlist to a streams source by resolving the new channel handle", async () => {
    const fetchSpy = vi.fn().mockImplementation((input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith("/channels")) {
        return Promise.resolve(
          jsonResponse({ items: [{ id: "UCupdatedstreams", snippet: { title: "Aly & Fila" } }] }),
        );
      }
      if (url.pathname.endsWith("/playlists")) {
        return Promise.resolve(
          jsonResponse({ items: [{ snippet: { title: "Old", channelTitle: "Old Channel" } }] }),
        );
      }
      return Promise.resolve(jsonResponse({ items: [] }));
    });
    vi.stubGlobal("fetch", fetchSpy);

    const playlist = await subscribeToPlaylist(env.DB, "key", "https://youtube.com/playlist?list=PLoldstreams");

    const updated = await updatePlaylistDetails(env.DB, "key", playlist.id, {
      url: "https://www.youtube.com/@alyandfila/streams",
      title: "Aly Streams",
    });

    expect(updated.youtube_playlist_id).toBe("UCupdatedstreams");
    expect(updated.source_type).toBe("streams");
    expect(updated.url).toBe("https://www.youtube.com/@alyandfila/streams");

    vi.unstubAllGlobals();
  });
});
