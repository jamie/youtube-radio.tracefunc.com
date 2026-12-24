import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { createPlaylist, getPlaylistById, getVideoByVideoId, insertNewVideos, recordProgress } from "../src/db/queries";

// See test/jobs-sync.test.ts: D1 storage is shared across tests in this
// file, and `videoid`/`youtube_playlist_id` are globally unique.

describe("GET /", () => {
  it("renders subscribed playlists and their videos", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLroutes1",
      url: "https://youtube.com/playlist?list=PLroutes1",
      title: "Route Test Playlist",
      channel: "Route Test Channel",
    });
    await insertNewVideos(env.DB, playlist.id, [
      { videoId: "route_v1", title: "Route Video 1", publishedAt: "2026-01-01T00:00:00Z" },
    ]);

    const res = await app.request("/", {}, env);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Route Test Playlist");
    expect(html).toContain("Route Video 1");
    expect(html).toContain('data-video-id="route_v1"');
    expect(html).toContain('data-title="Route Video 1"');
    expect(html).toContain('data-channel="Route Test Channel"');
    expect(html).toContain('class="playlist-name"');
    expect(html).toContain('data-title="Route Test Playlist"');
  });

  it("marks old, under-5%-watched videos with a week clock and leaves fresh ones alone", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLroutes_clock",
      url: "https://youtube.com/playlist?list=PLroutes_clock",
      title: "Clock Test Playlist",
      channel: "Clock Channel",
    });
    await insertNewVideos(env.DB, playlist.id, [
      { videoId: "route_stale_v1", title: "Stale Video", publishedAt: "2026-07-16T00:00:00Z" },
      { videoId: "route_fresh_v1", title: "Fresh Video", publishedAt: "2026-08-13T00:00:00Z" },
    ]);

    const html = await (await app.request("/", {}, env)).text();
    expect(html).toContain('data-stale-char="🕔"');
    expect(html).toContain('class="video-glyph stale">🕔</span>');
    expect(html).toMatch(/data-video-id="route_fresh_v1"[^>]*data-stale-char=""/);
  });

  it("serves the stylesheet unescaped so quoted CSS content survives", async () => {
    const html = await (await app.request("/", {}, env)).text();
    expect(html).toContain('content: "\\1F6AB"');
    expect(html).not.toContain("&quot;");
  });

  it("shows the deployed commit, or 'dev' when none was injected", async () => {
    const deployed = await (await app.request("/", {}, { ...env, GIT_COMMIT: "abc1234" })).text();
    expect(deployed).toContain("<code>abc1234</code>");
    const local = await (await app.request("/", {}, env)).text();
    expect(local).toContain("<code>dev</code>");
  });
});

describe("GET /player.js", () => {
  it("serves the client script as javascript", async () => {
    const res = await app.request("/player.js", {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("javascript");
    const body = await res.text();
    expect(body).toContain("onYouTubeIframeAPIReady");
  });
});

describe("POST /playlists", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("subscribes to a new playlist and redirects home", async () => {
    fetchSpy.mockImplementation((input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith("/playlists")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ items: [{ snippet: { title: "New Playlist", channelTitle: "New Channel" } }] }),
            { headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ items: [] }), { headers: { "content-type": "application/json" } }));
    });

    const form = new URLSearchParams({ url: "https://youtube.com/playlist?list=PLroutes2" });
    const res = await app.request(
      "/playlists",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
      env,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
  });

  it("rejects a request with no url", async () => {
    const res = await app.request(
      "/playlists",
      { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "" },
      env,
    );
    expect(res.status).toBe(400);
  });
});

describe("GET /playlists/:id/edit", () => {
  it("renders the edit form with the current name and url", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLeditget",
      url: "https://youtube.com/playlist?list=PLeditget",
      title: "Edit Me",
      channel: "Edit Channel",
    });

    const res = await app.request(`/playlists/${playlist.id}/edit`, {}, env);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('value="Edit Me"');
    expect(html).toContain('value="https://youtube.com/playlist?list=PLeditget"');
  });

  it("404s for an unknown playlist", async () => {
    const res = await app.request("/playlists/999999/edit", {}, env);
    expect(res.status).toBe(404);
  });
});

describe("POST /playlists/:id/edit", () => {
  it("updates the playlist and redirects home", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLeditpost",
      url: "https://youtube.com/playlist?list=PLeditpost",
      title: "Before",
      channel: "Edit Channel",
    });

    const form = new URLSearchParams({
      title: "After",
      url: "https://youtube.com/playlist?list=PLeditpostnew",
    });
    const res = await app.request(
      `/playlists/${playlist.id}/edit`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
      env,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");

    const home = await app.request("/", {}, env);
    const html = await home.text();
    expect(html).toContain("After");
  });

  it("rejects a request missing title or url", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLeditbad",
      url: "https://youtube.com/playlist?list=PLeditbad",
      title: "Before",
      channel: "Edit Channel",
    });

    const res = await app.request(
      `/playlists/${playlist.id}/edit`,
      { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "title=Only" },
      env,
    );
    expect(res.status).toBe(400);
  });
});

describe("POST /api/playlists/:id/mode/cycle", () => {
  it("cycles the persisted mode between default and keep", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLroutes_mode",
      url: "https://youtube.com/playlist?list=PLroutes_mode",
      title: "Mode Playlist",
      channel: "Mode Channel",
    });

    const toKeep = await app.request(`/api/playlists/${playlist.id}/mode/cycle`, { method: "POST" }, env);
    expect(toKeep.status).toBe(200);
    expect(await toKeep.json()).toMatchObject({
      id: playlist.id,
      mode: "keep",
      emoji: "🔒",
      showsStaleClock: false,
    });
    expect((await getPlaylistById(env.DB, playlist.id))?.mode).toBe("keep");

    const backToDefault = await app.request(`/api/playlists/${playlist.id}/mode/cycle`, { method: "POST" }, env);
    expect(backToDefault.status).toBe(200);
    expect(await backToDefault.json()).toMatchObject({
      id: playlist.id,
      mode: "default",
      emoji: "",
      showsStaleClock: true,
    });
    expect((await getPlaylistById(env.DB, playlist.id))?.mode).toBe("default");
  });

  it("hides stale clocks for a keep playlist when rendered", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLroutes_keep_render",
      url: "https://youtube.com/playlist?list=PLroutes_keep_render",
      title: "Kept Playlist",
      channel: "Kept Channel",
    });
    await insertNewVideos(env.DB, playlist.id, [
      { videoId: "route_kept_stale_v1", title: "Kept Stale Video", publishedAt: "2026-07-16T00:00:00Z" },
    ]);
    await app.request(`/api/playlists/${playlist.id}/mode/cycle`, { method: "POST" }, env);

    const html = await (await app.request("/", {}, env)).text();
    const match = html.match(/data-video-id="route_kept_stale_v1"[\s\S]*?<span class="video-glyph ([^"]*)">([^<]*)<\/span>/);
    expect(match?.[1]).toBe("unwatched");
    expect(match?.[2]).toBe("▁");
    expect(html).toContain('data-stale-clock="false"');
  });

  it("rejects invalid ids and 404s for unknown playlists", async () => {
    expect((await app.request("/api/playlists/nope/mode/cycle", { method: "POST" }, env)).status).toBe(400);
    expect((await app.request("/api/playlists/999999/mode/cycle", { method: "POST" }, env)).status).toBe(404);
  });
});

describe("POST /api/progress", () => {
  it("records progress for a known video", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLroutes3",
      url: "https://youtube.com/playlist?list=PLroutes3",
      title: "Progress Playlist",
      channel: "Progress Channel",
    });
    await insertNewVideos(env.DB, playlist.id, [
      { videoId: "route_progress_v1", title: "V", publishedAt: "2026-01-01T00:00:00Z" },
    ]);

    const res = await app.request(
      "/api/progress",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoId: "route_progress_v1", currentTime: 42, duration: 100 }),
      },
      env,
    );

    expect(res.status).toBe(204);
    const video = await getVideoByVideoId(env.DB, "route_progress_v1");
    expect(video?.progress_seconds).toBe(42);
    expect(video?.duration_seconds).toBe(100);
  });

  it("rejects a malformed payload", async () => {
    const res = await app.request(
      "/api/progress",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ videoId: "x" }) },
      env,
    );
    expect(res.status).toBe(400);
  });
});

describe("week column trash icon", () => {
  it("renders a trash button on columns containing old clock-marked videos", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLtrash_render",
      url: "https://youtube.com/playlist?list=PLtrash_render",
      title: "Trash Playlist",
      channel: "Trash Channel",
    });
    await insertNewVideos(env.DB, playlist.id, [
      { videoId: "trash_old_v1", title: "Old Video", publishedAt: "2026-05-11T00:00:00Z" },
    ]);

    const html = await (await app.request("/", {}, env)).text();
    expect(html).toContain('data-stale-char="🕛"');
    expect(html).toContain('class="week-trash" data-week="2026-05-11"');
  });

  it("does not render a trash button for a week whose only old videos are in a keep playlist", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLtrash_keep",
      url: "https://youtube.com/playlist?list=PLtrash_keep",
      title: "Kept Trash Playlist",
      channel: "Kept Channel",
    });
    await insertNewVideos(env.DB, playlist.id, [
      { videoId: "trash_kept_old_v1", title: "Kept Old Video", publishedAt: "2026-05-04T00:00:00Z" },
    ]);
    await app.request(`/api/playlists/${playlist.id}/mode/cycle`, { method: "POST" }, env);

    const html = await (await app.request("/", {}, env)).text();
    expect(html).not.toContain('class="week-trash" data-week="2026-05-04"');
  });
});

describe("POST /api/progress/complete", () => {
  it("marks the requested videos fully watched and returns their new progress", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLcomplete_route",
      url: "https://youtube.com/playlist?list=PLcomplete_route",
      title: "Complete Playlist",
      channel: "Complete Channel",
    });
    await insertNewVideos(env.DB, playlist.id, [
      { videoId: "route_complete_known", title: "Known", publishedAt: "2026-01-01T00:00:00Z" },
      { videoId: "route_complete_unknown", title: "Unknown", publishedAt: "2026-01-01T00:00:00Z" },
    ]);
    await recordProgress(env.DB, "route_complete_known", { progressSeconds: 4, durationSeconds: 100 });

    const res = await app.request(
      "/api/progress/complete",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoIds: ["route_complete_known", "route_complete_unknown"] }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ videoId: string; progressSeconds: number; durationSeconds: number }>;
    expect(body.find((row) => row.videoId === "route_complete_known")).toMatchObject({
      progressSeconds: 100,
      durationSeconds: 100,
    });
    expect(body.find((row) => row.videoId === "route_complete_unknown")).toMatchObject({
      progressSeconds: 1,
      durationSeconds: 1,
    });
    expect((await getVideoByVideoId(env.DB, "route_complete_known"))?.progress_seconds).toBe(100);
  });

  it("rejects a malformed payload", async () => {
    const res = await app.request(
      "/api/progress/complete",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ videoIds: [1] }) },
      env,
    );
    expect(res.status).toBe(400);
  });
});

describe("POST /api/progress/reset", () => {
  it("rewinds progress to 0 and keeps the known duration", async () => {
    const playlist = await createPlaylist(env.DB, {
      youtubePlaylistId: "PLroutes_reset",
      url: "https://youtube.com/playlist?list=PLroutes_reset",
      title: "Reset Playlist",
      channel: "Reset Channel",
    });
    await insertNewVideos(env.DB, playlist.id, [
      { videoId: "route_reset_v1", title: "V", publishedAt: "2026-01-01T00:00:00Z" },
    ]);
    await recordProgress(env.DB, "route_reset_v1", { progressSeconds: 98, durationSeconds: 100 });

    const res = await app.request(
      "/api/progress/reset",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ videoId: "route_reset_v1" }),
      },
      env,
    );

    expect(res.status).toBe(204);
    const video = await getVideoByVideoId(env.DB, "route_reset_v1");
    expect(video?.progress_seconds).toBe(0);
    expect(video?.duration_seconds).toBe(100);
  });

  it("rejects a malformed payload", async () => {
    const res = await app.request(
      "/api/progress/reset",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) },
      env,
    );
    expect(res.status).toBe(400);
  });
});
