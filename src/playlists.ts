import { createPlaylist, insertNewVideos, updatePlaylist, type PlaylistRow } from "./db/queries";
import {
  fetchAllChannelStreams,
  fetchAllPlaylistItems,
  fetchPlaylistMetadata,
  parseYouTubeSource,
  fetchStreamsMetadata,
  type PlaylistItem,
} from "./youtube/client";

// Matches the Rails app's PlaylistUpdateVideosJob behavior for a brand new
// subscription: seed it with the most recent 10 videos rather than the
// playlist's entire history.
const INITIAL_VIDEO_COUNT = 10;

/**
 * Subscribes to a new playlist: records it, then seeds it with the most
 * recent INITIAL_VIDEO_COUNT videos (by publishedAt — the YouTube API's
 * item order isn't assumed to mean anything, so we always fetch everything
 * and sort ourselves; see youtube/client.ts).
 */
export async function subscribeToPlaylist(
  db: D1Database,
  apiKey: string,
  url: string,
): Promise<PlaylistRow> {
  const source = parseYouTubeSource(url);
  let youtubePlaylistId: string;
  let metadata: { title: string; channel: string };
  let items: PlaylistItem[];

  if (source.kind === "streams") {
    const channel = await fetchStreamsMetadata(apiKey, source);
    youtubePlaylistId = channel.channelId;
    metadata = { title: channel.title, channel: channel.channel };
    items = await fetchAllChannelStreams(apiKey, channel.channelId);
  } else {
    youtubePlaylistId = source.playlistId;
    metadata = await fetchPlaylistMetadata(apiKey, youtubePlaylistId);
    items = await fetchAllPlaylistItems(apiKey, youtubePlaylistId);
  }

  const playlist = await createPlaylist(db, {
    youtubePlaylistId,
    url,
    title: metadata.title,
    channel: metadata.channel,
    sourceType: source.kind,
  });

  const mostRecent = [...items]
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, INITIAL_VIDEO_COUNT);

  await insertNewVideos(
    db,
    playlist.id,
    mostRecent.map((item) => ({ videoId: item.videoId, title: item.title, publishedAt: item.publishedAt })),
  );

  return playlist;
}

/**
 * Updates a playlist's name and/or URL. The URL is re-parsed for its playlist
 * or channel id (resolving a streams-tab handle if needed) so a corrected URL
 * also fixes which source the sync job follows, not just the link shown.
 */
export async function updatePlaylistDetails(
  db: D1Database,
  apiKey: string,
  id: number,
  details: { url: string; title: string },
): Promise<PlaylistRow> {
  const source = parseYouTubeSource(details.url);
  let youtubePlaylistId: string;
  if (source.kind === "streams") {
    const channel = await fetchStreamsMetadata(apiKey, source);
    youtubePlaylistId = channel.channelId;
  } else {
    youtubePlaylistId = source.playlistId;
  }
  const updated = await updatePlaylist(db, id, {
    youtubePlaylistId,
    url: details.url,
    title: details.title,
    sourceType: source.kind,
  });
  if (!updated) throw new Error(`Playlist not found: ${id}`);
  return updated;
}
