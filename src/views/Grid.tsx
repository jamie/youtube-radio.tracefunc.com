import type { FC } from "hono/jsx";
import { buildWeekColumns, formatWeekLabel, groupVideosByWeek, sortPlaylists, weekKey, type PlaylistWithVideos } from "../grid";
import { computeProgressGlyph, computeStaleClock } from "../progress-glyph";
import { playlistModeInfo } from "../playlist-mode";
import type { VideoRow } from "../db/queries";

const VideoIndicator: FC<{
  video: VideoRow;
  week: string;
  channel: string;
  now: Date;
  showStaleClock: boolean;
}> = ({ video, week, channel, now, showStaleClock }) => {
  const glyph = computeProgressGlyph(video.progress_seconds, video.duration_seconds);
  const clock = computeStaleClock(video.progress_seconds, video.duration_seconds, video.published_at, now);
  const showClock = showStaleClock && clock !== null;
  return (
    <button
      type="button"
      class="video"
      data-video-id={video.videoid}
      data-progress-seconds={video.progress_seconds}
      data-progress-percent={glyph.percent}
      data-published-at={video.published_at}
      data-glyph-char={glyph.char}
      data-glyph-state={glyph.state}
      data-stale-char={clock ?? ""}
      data-playlist-id={video.playlist_id}
      data-week={week}
      data-title={video.title}
      data-channel={channel}
      title={video.title}
    >
      <span class={`video-glyph ${showClock ? "stale" : glyph.state}`}>
        {showClock && clock ? clock : glyph.char}
      </span>
      <span class="video-skip" />
    </button>
  );
};

// A week's videos for one playlist, all in a single wrapping flex row.
const VideoCell: FC<{
  videos: VideoRow[];
  week: string;
  channel: string;
  now: Date;
  showStaleClock: boolean;
}> = ({ videos, week, channel, now, showStaleClock }) => (
  <div class="video-cell">
    {videos.map((video) => (
      <VideoIndicator
        key={video.videoid}
        video={video}
        week={week}
        channel={channel}
        now={now}
        showStaleClock={showStaleClock}
      />
    ))}
  </div>
);

const playlistLabel = (playlist: PlaylistWithVideos) => playlist.title ?? playlist.youtube_playlist_id;

export const Grid: FC<{ playlists: PlaylistWithVideos[] }> = ({ playlists }) => {
  const weeks = buildWeekColumns(playlists);
  const sortedPlaylists = sortPlaylists(playlists);
  const now = new Date();
  const weeksWithOldVideos = new Set<string>();
  for (const playlist of playlists) {
    if (!playlistModeInfo(playlist.mode).showsStaleClock) continue;
    for (const video of playlist.videos) {
      if (computeStaleClock(video.progress_seconds, video.duration_seconds, video.published_at, now)) {
        weeksWithOldVideos.add(weekKey(video.published_at));
      }
    }
  }

  return (
    <div>
      <form class="subscribe" method="post" action="/playlists">
        <input type="url" name="url" placeholder="YouTube playlist or channel streams URL" required />
        <button type="submit">Subscribe</button>
      </form>

      {playlists.length === 0 ? (
        <p>No playlists yet — subscribe to one above.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Playlist</th>
              <th>Links</th>
              {weeks.map((week) => (
                <th>
                  {formatWeekLabel(week)}
                  {weeksWithOldVideos.has(week) && (
                    <button
                      type="button"
                      class="week-trash"
                      data-week={week}
                      title="Mark old and partially-played videos in this column as fully watched"
                    >
                      🗑️
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedPlaylists.map((playlist) => {
              const grouped = groupVideosByWeek(playlist);
              const label = playlistLabel(playlist);
              const mode = playlistModeInfo(playlist.mode);
              return (
                <tr>
                  <th
                    class="playlist-name"
                    data-playlist-id={playlist.id}
                    data-title={label}
                    data-mode={mode.id}
                    data-stale-clock={mode.showsStaleClock ? "true" : "false"}
                    title="Right-click to cycle playlist mode"
                  >
                    {label}
                    <span class="playlist-mode">{mode.emoji}</span>
                  </th>
                  <td class="playlist-actions">
                    <a href={`/playlists/${playlist.id}/edit`}>Edit</a>
                    <a href={playlist.url} target="_blank" rel="noopener noreferrer">
                      YouTube
                    </a>
                  </td>
                  {weeks.map((week) => (
                    <td>
                      <VideoCell
                        videos={grouped.get(week) ?? []}
                        week={week}
                        channel={playlist.channel ?? label}
                        now={now}
                        showStaleClock={mode.showsStaleClock}
                      />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
};
