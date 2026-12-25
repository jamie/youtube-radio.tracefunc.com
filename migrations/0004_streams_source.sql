-- Migration number: 0004 	 2026-12-24T01:00:00.000Z
-- Playlists can now follow either a normal YouTube playlist or a channel's
-- streams tab. source_type tells the sync job which kind of listing to read;
-- youtube_playlist_id holds the playlist id or, for streams, the channel id.
ALTER TABLE playlists ADD COLUMN source_type TEXT NOT NULL DEFAULT 'playlist';
