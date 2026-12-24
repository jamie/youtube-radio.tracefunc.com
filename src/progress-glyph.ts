// Unicode block elements U+2581 (▁) through U+2588 (█), one per eighth of
// progress. Used to replace the old read-only "watched?" checkbox with a
// finer-grained indicator now that the embed gives us a real percentage
// instead of Plex's watched/unwatched boolean.
const BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

export const CLEANUP_PROGRESS_THRESHOLD = 0.95;

// A video with under 5% progress gets a clock marker once it's at least four
// weeks old: the hour hand reflects how many weeks old it is (🕓 = 4 weeks),
// capped at 🕛 once it's 12+ weeks old. Only applies outside 🔒 playlists.
export const STALE_PROGRESS_THRESHOLD = 0.05;
export const STALE_MIN_AGE_WEEKS = 4;
const WEEKS_MS = 7 * 24 * 60 * 60 * 1000;
const CLOCK_HOURS = ["🕐", "🕑", "🕒", "🕓", "🕔", "🕕", "🕖", "🕗", "🕘", "🕙", "🕚", "🕛"];

export type ProgressState = "unwatched" | "in-progress" | "done";

export interface ProgressGlyph {
  char: string;
  percent: number;
  state: ProgressState;
}

/**
 * Computes the grid indicator for a video. `durationSeconds` is null until
 * the video has actually been loaded into the embed at least once (we never
 * fetch duration up front from the YouTube API — see youtube/client.ts).
 */
export function computeProgressGlyph(
  progressSeconds: number,
  durationSeconds: number | null,
): ProgressGlyph {
  if (!durationSeconds || durationSeconds <= 0) {
    return { char: BLOCKS[0]!, percent: 0, state: "unwatched" };
  }

  const percent = Math.min(1, Math.max(0, progressSeconds / durationSeconds));

  if (percent >= CLEANUP_PROGRESS_THRESHOLD) {
    return { char: BLOCKS[7]!, percent, state: "done" };
  }
  if (percent === 0) {
    return { char: BLOCKS[0]!, percent, state: "unwatched" };
  }

  const level = Math.min(7, Math.max(1, Math.round(percent * 8)));
  return { char: BLOCKS[level - 1]!, percent, state: "in-progress" };
}

/** Whole weeks between `publishedAt` and `now`, rounded down. */
export function ageInWeeks(publishedAt: string, now: Date = new Date()): number {
  const published = new Date(publishedAt).getTime();
  return Math.floor((now.getTime() - published) / WEEKS_MS);
}

/**
 * The clock emoji to show instead of the progress glyph for a stale video,
 * or null if the video isn't eligible. Eligibility: at least 4 weeks old and
 * under 5% watched. Unknown duration counts as 0% watched (same as
 * computeProgressGlyph).
 */
export function computeStaleClock(
  progressSeconds: number,
  durationSeconds: number | null,
  publishedAt: string,
  now: Date = new Date(),
): string | null {
  const { percent } = computeProgressGlyph(progressSeconds, durationSeconds);
  if (percent >= STALE_PROGRESS_THRESHOLD) return null;

  const weeks = ageInWeeks(publishedAt, now);
  if (!Number.isFinite(weeks) || weeks < STALE_MIN_AGE_WEEKS) return null;

  const hour = Math.min(12, weeks);
  return CLOCK_HOURS[hour - 1]!;
}
