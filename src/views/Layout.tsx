import type { FC, PropsWithChildren } from "hono/jsx";

export const Layout: FC<PropsWithChildren<{ commit?: string }>> = ({ commit, children }) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Radio YT</title>
      {/* Raw, not escaped: JSX would turn the quotes in `content: "..."` into &quot;, breaking the CSS. */}
      <style dangerouslySetInnerHTML={{ __html: `
        body { font-family: system-ui, sans-serif; margin: 1.5rem; }
        .player-row { display: flex; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.5rem; }
        #player { flex: none; max-width: 100%; }
        .side-panel { flex: 1 1 20rem; min-width: 0; height: 390px; display: flex; flex-direction: column;
                      border: 1px solid #ddd; font-size: 0.8rem; }
        .side-panel .deploy { padding: 0.3rem 0.5rem; background: #f5f5f5; border-bottom: 1px solid #ddd;
                              color: #555; }
        .side-panel code { font-size: 0.85em; }
        #log { flex: 1; overflow-y: auto; margin: 0; padding: 0.3rem 0.5rem; list-style: none; }
        #log li { padding: 0.1rem 0; border-bottom: 1px solid #f0f0f0; overflow-wrap: anywhere; }
        #log time { color: #999; margin-right: 0.4rem; font-variant-numeric: tabular-nums; }
        #log li.error { color: #c0392b; }
        table { border-collapse: collapse; width: 100%; }
        th, td { border: 1px solid #ddd; padding: 0.4rem; vertical-align: top; text-align: left; }
        th { background: #f5f5f5; font-weight: 600; white-space: nowrap; }
        tbody td { background: #fff; }
        tbody td:nth-child(odd) { background: #f5f5f5; }
        .video-cell { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.4rem;
                      padding: 0.15rem 0; }
        .video { display: inline-block; flex: none; cursor: pointer; background: none;
                 border: 2px solid transparent; border-radius: 3px; padding: 0; font-size: 1rem; }
        .video.playing { border-color: #ff0000; }
        .video-glyph { display: inline-block; width: 1.2em; border-radius: 2px; }
        .video-glyph.unwatched { color: #bbb; }
        .video-glyph.in-progress { color: #d18b00; }
        .video-glyph.done { color: #2a8f4d; }
        .playlist-mode { margin-left: 0.25rem; }
        .week-trash { border: none; background: none; cursor: pointer; padding: 0 0 0 0.25rem; font-size: 0.9rem; }
        .video-skip { display: none; width: 1.2em; }
        .video.unavailable .video-glyph, .video.stalled .video-glyph { display: none; }
        .video.unavailable .video-skip, .video.stalled .video-skip { display: inline-block; }
        .video.unavailable .video-skip::before { content: "\\1F6AB"; }
        .video.stalled .video-skip::before { content: "\\26A0\\FE0F"; }
        form.subscribe { margin-bottom: 1.5rem; display: flex; gap: 0.5rem; }
        form.subscribe input { flex: 1; padding: 0.4rem; }
        form.edit-playlist { display: flex; flex-direction: column; gap: 0.75rem; max-width: 32rem; }
        form.edit-playlist label { display: flex; flex-direction: column; gap: 0.25rem; }
        form.edit-playlist input { padding: 0.4rem; }
        .playlist-actions { white-space: nowrap; }
        .playlist-actions a { margin-right: 0.6rem; }
      ` }} />
    </head>
    <body>
      <div class="player-row">
        <div id="player"></div>
        <aside class="side-panel">
          <div class="deploy">
            Deploy <code>{commit ?? "dev"}</code>
          </div>
          <ul id="log"></ul>
        </aside>
      </div>
      {children}
      <script src="/player.js"></script>
    </body>
  </html>
);
