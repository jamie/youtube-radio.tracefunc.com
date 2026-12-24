export interface PlaylistModeDefinition {
  id: string;
  label: string;
  emoji: string;
  showsStaleClock: boolean;
}

// Playlist modes, cycled in order by right-clicking a playlist name.
// "default" marks stale low-progress videos with clock emojis; "keep" (🔒)
// leaves them with their normal progress glyphs.
export const PLAYLIST_MODES: readonly PlaylistModeDefinition[] = [
  { id: "default", label: "default", emoji: "", showsStaleClock: true },
  { id: "keep", label: "keep", emoji: "🔒", showsStaleClock: false },
];

export function playlistModeInfo(mode: string): PlaylistModeDefinition {
  return PLAYLIST_MODES.find((candidate) => candidate.id === mode) ?? PLAYLIST_MODES[0]!;
}

export function nextPlaylistMode(mode: string): PlaylistModeDefinition {
  const current = playlistModeInfo(mode);
  const index = PLAYLIST_MODES.findIndex((candidate) => candidate.id === current.id);
  return PLAYLIST_MODES[(index + 1) % PLAYLIST_MODES.length]!;
}
