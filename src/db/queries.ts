export interface PlaylistRow {
  id: number;
  youtube_playlist_id: string;
  url: string;
  title: string | null;
  channel: string | null;
  created_at: string;
  last_synced_at: string | null;
  last_sync_error: string | null;
  mode: string;
  source_type: string;
}

export interface VideoRow {
  id: number;
  playlist_id: number;
  videoid: string;
  title: string;
  published_at: string;
  duration_seconds: number | null;
  progress_seconds: number;
  last_watched_at: string | null;
  created_at: string;
  deleted_at: string | null;
}

export interface NewPlaylist {
  youtubePlaylistId: string;
  url: string;
  title: string;
  channel: string;
  /** "playlist" (default) or "streams". */
  sourceType?: string;
}

export interface NewVideo {
  videoId: string;
  title: string;
  publishedAt: string;
}

export async function createPlaylist(db: D1Database, playlist: NewPlaylist): Promise<PlaylistRow> {
  const row = await db
    .prepare(
      `INSERT INTO playlists (youtube_playlist_id, url, title, channel, source_type)
       VALUES (?, ?, ?, ?, ?)
       RETURNING *`,
    )
    .bind(
      playlist.youtubePlaylistId,
      playlist.url,
      playlist.title,
      playlist.channel,
      playlist.sourceType ?? "playlist",
    )
    .first<PlaylistRow>();
  if (!row) throw new Error("Failed to create playlist");
  return row;
}

export async function listPlaylists(db: D1Database): Promise<PlaylistRow[]> {
  const result = await db.prepare("SELECT * FROM playlists ORDER BY created_at ASC").all<PlaylistRow>();
  return result.results;
}

export async function getPlaylistById(db: D1Database, id: number): Promise<PlaylistRow | null> {
  return db.prepare("SELECT * FROM playlists WHERE id = ?").bind(id).first<PlaylistRow>();
}

export interface PlaylistUpdate {
  youtubePlaylistId: string;
  url: string;
  title: string;
  sourceType: string;
}

export async function updatePlaylist(
  db: D1Database,
  id: number,
  update: PlaylistUpdate,
): Promise<PlaylistRow | null> {
  return db
    .prepare(
      `UPDATE playlists SET youtube_playlist_id = ?, url = ?, title = ?, source_type = ?
       WHERE id = ?
       RETURNING *`,
    )
    .bind(update.youtubePlaylistId, update.url, update.title, update.sourceType, id)
    .first<PlaylistRow>();
}

export async function listVideosForPlaylist(db: D1Database, playlistId: number): Promise<VideoRow[]> {
  const result = await db
    .prepare("SELECT * FROM videos WHERE playlist_id = ? AND deleted_at IS NULL ORDER BY published_at ASC")
    .bind(playlistId)
    .all<VideoRow>();
  return result.results;
}

export interface PlaylistWithVideos extends PlaylistRow {
  videos: VideoRow[];
}

export async function listPlaylistsWithVideos(db: D1Database): Promise<PlaylistWithVideos[]> {
  const playlists = await listPlaylists(db);
  return Promise.all(
    playlists.map(async (playlist) => ({
      ...playlist,
      videos: await listVideosForPlaylist(db, playlist.id),
    })),
  );
}

/**
 * Deliberately not filtered by deleted_at: a soft-deleted video must still
 * count as "known" so a sync doesn't see its id as new and re-insert it.
 */
export async function getExistingVideoIds(db: D1Database, playlistId: number): Promise<Set<string>> {
  const result = await db
    .prepare("SELECT videoid FROM videos WHERE playlist_id = ?")
    .bind(playlistId)
    .all<{ videoid: string }>();
  return new Set(result.results.map((row) => row.videoid));
}

/**
 * Same as getExistingVideoIds, but for every playlist in one round trip —
 * syncing N playlists used to cost N D1 subrequests just for this lookup,
 * which combined with N playlists' worth of other D1/fetch calls in a
 * single cron invocation was enough to hit the Worker's per-invocation
 * subrequest limit (see syncAllPlaylists).
 */
export async function getAllExistingVideoIds(db: D1Database): Promise<Map<number, Set<string>>> {
  const result = await db
    .prepare("SELECT playlist_id, videoid FROM videos")
    .all<{ playlist_id: number; videoid: string }>();
  const byPlaylist = new Map<number, Set<string>>();
  for (const row of result.results) {
    let ids = byPlaylist.get(row.playlist_id);
    if (!ids) {
      ids = new Set();
      byPlaylist.set(row.playlist_id, ids);
    }
    ids.add(row.videoid);
  }
  return byPlaylist;
}

/**
 * Inserts any videos not already present for this playlist. Uses INSERT OR
 * IGNORE (keyed on the unique `videoid` column) rather than trusting the
 * caller's diff alone, so a race between two syncs can't produce duplicates
 * or crash on a unique-constraint violation.
 */
export async function insertNewVideos(
  db: D1Database,
  playlistId: number,
  videos: NewVideo[],
): Promise<number> {
  if (videos.length === 0) return 0;

  const statements = videos.map((video) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO videos (playlist_id, videoid, title, published_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(playlistId, video.videoId, video.title, video.publishedAt),
  );
  const results = await db.batch(statements);
  return results.reduce((count, result) => count + (result.meta.changes ?? 0), 0);
}

export interface NewVideoForPlaylist extends NewVideo {
  playlistId: number;
}

/**
 * Same idea as insertNewVideos, but inserts for every playlist in a single
 * batch/subrequest rather than one batch per playlist — see
 * getAllExistingVideoIds for why that matters. Returns inserted counts per
 * playlist id, since callers still need that for each playlist's SyncResult.
 */
export async function insertNewVideosBatch(
  db: D1Database,
  videos: NewVideoForPlaylist[],
): Promise<Map<number, number>> {
  const insertedByPlaylist = new Map<number, number>();
  if (videos.length === 0) return insertedByPlaylist;

  const statements = videos.map((video) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO videos (playlist_id, videoid, title, published_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(video.playlistId, video.videoId, video.title, video.publishedAt),
  );
  const results = await db.batch(statements);
  results.forEach((result, i) => {
    const { playlistId } = videos[i]!;
    insertedByPlaylist.set(playlistId, (insertedByPlaylist.get(playlistId) ?? 0) + (result.meta.changes ?? 0));
  });
  return insertedByPlaylist;
}

/**
 * Records the outcome of a sync attempt for a playlist — error on failure,
 * null to clear a previous error on success — so a playlist that's been
 * silently failing every run is visible without needing to catch it live in
 * the Worker's console output.
 */
export async function recordSyncAttempt(
  db: D1Database,
  playlistId: number,
  error: string | null,
): Promise<void> {
  await db
    .prepare(`UPDATE playlists SET last_synced_at = datetime('now'), last_sync_error = ? WHERE id = ?`)
    .bind(error, playlistId)
    .run();
}

/**
 * Same as recordSyncAttempt, but for every playlist in one batch/subrequest
 * — see getAllExistingVideoIds for why that matters.
 */
export async function recordSyncAttemptsBatch(
  db: D1Database,
  attempts: Array<{ playlistId: number; error: string | null }>,
): Promise<void> {
  if (attempts.length === 0) return;
  const statements = attempts.map((attempt) =>
    db
      .prepare(`UPDATE playlists SET last_synced_at = datetime('now'), last_sync_error = ? WHERE id = ?`)
      .bind(attempt.error, attempt.playlistId),
  );
  await db.batch(statements);
}

export async function setPlaylistMode(db: D1Database, id: number, mode: string): Promise<PlaylistRow | null> {
  return db
    .prepare("UPDATE playlists SET mode = ? WHERE id = ? RETURNING *")
    .bind(mode, id)
    .first<PlaylistRow>();
}

export async function getVideoByVideoId(db: D1Database, videoId: string): Promise<VideoRow | null> {
  return db.prepare("SELECT * FROM videos WHERE videoid = ?").bind(videoId).first<VideoRow>();
}

export async function recordProgress(
  db: D1Database,
  videoId: string,
  progress: { progressSeconds: number; durationSeconds: number },
): Promise<void> {
  await db
    .prepare(
      `UPDATE videos
       SET progress_seconds = ?, duration_seconds = ?, last_watched_at = datetime('now')
       WHERE videoid = ?`,
    )
    .bind(progress.progressSeconds, progress.durationSeconds, videoId)
    .run();
}

export interface CompletedVideo {
  videoid: string;
  progress_seconds: number;
  duration_seconds: number;
}

/**
 * Marks videos fully watched in one batch. Uses a 1-second placeholder
 * duration when a video has never been loaded into the embed (duration is
 * still NULL), since a fully watched row needs duration_seconds > 0 for the
 * progress glyph and cleanup threshold to read it as 100%.
 */
export async function markVideosFullyWatched(
  db: D1Database,
  videoIds: string[],
): Promise<CompletedVideo[]> {
  if (videoIds.length === 0) return [];
  const placeholders = videoIds.map(() => "?").join(", ");
  const result = await db
    .prepare(
      `UPDATE videos
       SET duration_seconds = CASE WHEN duration_seconds IS NOT NULL AND duration_seconds > 0
                                   THEN duration_seconds ELSE 1 END,
           progress_seconds = CASE WHEN duration_seconds IS NOT NULL AND duration_seconds > 0
                                   THEN duration_seconds ELSE 1 END,
           last_watched_at = datetime('now')
       WHERE videoid IN (${placeholders})
       RETURNING videoid, progress_seconds, duration_seconds`,
    )
    .bind(...videoIds)
    .all<CompletedVideo>();
  return result.results;
}

/**
 * Rewinds a video to unwatched. Separate from recordProgress because the
 * client may not know the duration at reset time (it only comes from the
 * live player), and the stored one should be kept rather than overwritten.
 */
export async function resetProgress(db: D1Database, videoId: string): Promise<void> {
  await db
    .prepare(`UPDATE videos SET progress_seconds = 0, last_watched_at = datetime('now') WHERE videoid = ?`)
    .bind(videoId)
    .run();
}

const CLEANUP_PROGRESS_THRESHOLD = 0.95;

/**
 * Videos eligible for cleanup: at least 95% watched, and at least
 * `graceDays` since the last progress update. The clock is measured from
 * `last_watched_at` (not from when the video first crossed 95%) so that an
 * idle-but-occasionally-rewatched video keeps resetting it and never gets
 * swept — a deliberate choice, not an oversight.
 */
export async function findCleanupEligibleVideos(
  db: D1Database,
  graceDays: number,
): Promise<VideoRow[]> {
  const result = await db
    .prepare(
      `SELECT * FROM videos
       WHERE deleted_at IS NULL
         AND duration_seconds IS NOT NULL
         AND duration_seconds > 0
         AND progress_seconds >= duration_seconds * ?
         AND last_watched_at IS NOT NULL
         AND last_watched_at <= datetime('now', ?)`,
    )
    .bind(CLEANUP_PROGRESS_THRESHOLD, `-${graceDays} days`)
    .all<VideoRow>();
  return result.results;
}

/**
 * Soft-deletes: sets deleted_at rather than removing the row, so the
 * videoid stays known to getExistingVideoIds and the sync job's diff can't
 * mistake a pruned video for a new one and re-insert it.
 */
export async function softDeleteVideos(db: D1Database, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const placeholders = ids.map(() => "?").join(", ");
  await db
    .prepare(`UPDATE videos SET deleted_at = datetime('now') WHERE id IN (${placeholders})`)
    .bind(...ids)
    .run();
}
