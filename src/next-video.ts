// Pure selection logic for auto-play's next video. Mirrored in
// src/client/player-script.ts's pickNextVideo (which reads candidates from the
// rendered grid) — keep the two in sync.

export const NEXT_VIDEO_WEEKS = 3;
export const PROGRESS_PREFERENCE_THRESHOLD = 0.05;

export interface NextVideoCandidate {
  videoId: string;
  playlistId: string;
  week: string;
  publishedAt: string;
  /** Watched fraction, 0..1. */
  progressPercent: number;
  startSeconds: number;
}

/**
 * Picks the next auto-play video from all eligible (not done, not skipped)
 * videos:
 * 1. Consider only the 3 oldest weeks that still have eligible videos.
 * 2. Avoid repeating the currently playing playlist if any alternative exists.
 * 3. Prefer the playlist with the most candidate videos in that pool.
 * 4. Prefer a video with more than 5% progress; otherwise (or among those)
 *    choose the oldest video.
 */
export function pickNextVideo(
  candidates: NextVideoCandidate[],
  currentPlaylistId: string | null,
): NextVideoCandidate | null {
  if (candidates.length === 0) return null;

  const oldestWeeks = [...new Set(candidates.map((candidate) => candidate.week))]
    .sort()
    .slice(0, NEXT_VIDEO_WEEKS);
  const weekSet = new Set(oldestWeeks);
  let pool = candidates.filter((candidate) => weekSet.has(candidate.week));

  const otherPlaylists = pool.filter((candidate) => candidate.playlistId !== currentPlaylistId);
  if (otherPlaylists.length > 0) pool = otherPlaylists;

  const counts = new Map<string, number>();
  for (const candidate of pool) {
    counts.set(candidate.playlistId, (counts.get(candidate.playlistId) ?? 0) + 1);
  }
  const maxCount = Math.max(...counts.values());
  pool = pool.filter((candidate) => counts.get(candidate.playlistId) === maxCount);

  const inProgress = pool.filter(
    (candidate) => candidate.progressPercent > PROGRESS_PREFERENCE_THRESHOLD,
  );
  if (inProgress.length > 0) pool = inProgress;

  let oldest = pool[0]!;
  let oldestTime = publishedTime(oldest.publishedAt);
  for (const candidate of pool.slice(1)) {
    const time = publishedTime(candidate.publishedAt);
    if (time < oldestTime) {
      oldest = candidate;
      oldestTime = time;
    }
  }
  return oldest;
}

function publishedTime(publishedAt: string): number {
  const time = new Date(publishedAt).getTime();
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}
