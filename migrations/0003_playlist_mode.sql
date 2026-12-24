-- Migration number: 0003 	 2026-12-24T00:00:00.000Z
-- Playlist mode: 'default' or 'keep' (🔒). Persisted so the mode travels
-- across browsers/devices and the server can decide whether a playlist's
-- stale videos get clock markers.
ALTER TABLE playlists ADD COLUMN mode TEXT NOT NULL DEFAULT 'default';
