// Plain browser JS, served as-is via GET /player.js (see src/index.ts).
// Deliberately not bundled/transpiled — this is a small spike, and keeping
// it as a template string avoids needing a separate client build step.
export const PLAYER_SCRIPT = `
(function () {
  "use strict";

  var PROGRESS_INTERVAL_MS = 30000;
  var NEXT_VIDEO_WEEKS = 3;
  var PROGRESS_PREFERENCE_THRESHOLD = 0.05;

  var player = null;
  var playerReady = false;
  var pendingLoad = null; // { videoId, startSeconds, playlistId } queued before the player is ready
  var currentVideoId = null;
  var currentPlaylistId = null;
  var progressTimer = null;

  // Videos this browser couldn't play (e.g. blocked by YouTube Restricted
  // Mode on a work network). Kept in localStorage rather than the database
  // on purpose: being blocked is a property of the machine/network, not of
  // the video, so another machine should still auto-play it.
  var UNAVAILABLE_STORAGE_KEY = "unavailableVideoIds";
  // YT onError codes that mean "this video can't play here": 100 removed or
  // private, 101/150 embedding disallowed, 151 seen for Restricted Mode.
  // Not 2 (bad parameter), 5 (HTML5 player error) or 153 (missing referrer)
  // — those are our setup's fault and would mark every video in turn.
  var UNAVAILABLE_ERROR_CODES = [100, 101, 150, 151];

  // Videos that loaded but never started playing — seen on a
  // work network behind Zscaler, where the embed loads but the stream
  // stalls without ever raising onError. Kept in memory only (not
  // localStorage): a stall looks transient, so a page reload gives these
  // videos another chance.
  var STALL_TIMEOUT_MS = 10000;
  var stalledVideoIds = {};
  var stallTimer = null;

  // On-page log (the side panel next to the player), mirrored to the
  // console. Newest entries at the bottom, scrolled into view; capped so
  // a long session doesn't grow the page without bound.
  var LOG_LIMIT = 200;

  function pad2(n) {
    return (n < 10 ? "0" : "") + n;
  }

  function log(message, isError) {
    if (isError) {
      console.warn(message);
    } else {
      console.log(message);
    }
    var list = document.getElementById("log");
    if (!list) return;
    var now = new Date();
    var item = document.createElement("li");
    if (isError) item.className = "error";
    var time = document.createElement("time");
    time.textContent = pad2(now.getHours()) + ":" + pad2(now.getMinutes()) + ":" + pad2(now.getSeconds());
    item.appendChild(time);
    item.appendChild(document.createTextNode(message));
    list.appendChild(item);
    while (list.children.length > LOG_LIMIT) list.removeChild(list.firstChild);
    list.scrollTop = list.scrollHeight;
  }

  // "Title (Channel)", from the grid's data attributes; falls back to the
  // bare video id for anything not on the page.
  function describeVideo(videoId) {
    var el = findVideoElement(videoId);
    var title = el && el.getAttribute("data-title");
    if (!title) return videoId;
    var channel = el.getAttribute("data-channel");
    return channel ? title + " (" + channel + ")" : title;
  }

  // What YT onError codes mean, per the IFrame Player API docs.
  var ERROR_DESCRIPTIONS = {
    2: "invalid parameter",
    5: "HTML5 player error",
    100: "not found or private",
    101: "embedding not allowed",
    150: "embedding not allowed",
    151: "blocked (likely Restricted Mode)",
    153: "missing referrer",
  };

  function readUnavailable() {
    try {
      var parsed = JSON.parse(localStorage.getItem(UNAVAILABLE_STORAGE_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writeUnavailable(map) {
    try {
      localStorage.setItem(UNAVAILABLE_STORAGE_KEY, JSON.stringify(map));
    } catch (e) {
      // Storage blocked/full — the skip just won't persist past this page.
    }
  }

  function setUnavailable(videoId, unavailable) {
    var map = readUnavailable();
    if (unavailable) {
      map[videoId] = new Date().toISOString();
    } else {
      delete map[videoId];
    }
    writeUnavailable(map);
    refreshUnavailableMarker(videoId);
  }

  function setStalled(videoId, stalled) {
    if (stalled) {
      stalledVideoIds[videoId] = true;
    } else {
      delete stalledVideoIds[videoId];
    }
    refreshUnavailableMarker(videoId);
  }

  function isSkipped(videoId, unavailableMap) {
    return !!(stalledVideoIds[videoId] || (unavailableMap || readUnavailable())[videoId]);
  }

  // 🚫 (persistent, localStorage) wins over ⚠️ (this page load only); the
  // emoji themselves are drawn by CSS from these two classes.
  function refreshUnavailableMarker(videoId, unavailableMap) {
    var el = findVideoElement(videoId);
    if (!el) return;
    var persistent = !!(unavailableMap || readUnavailable())[videoId];
    el.classList.toggle("unavailable", persistent);
    el.classList.toggle("stalled", !persistent && !!stalledVideoIds[videoId]);
  }

  function clearStallTimer() {
    if (stallTimer) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  }

  // After loading a video (clicked or auto-queued), check back in
  // STALL_TIMEOUT_MS: if the playhead hasn't moved off where it started,
  // flag it as stalled and move on. Only started from loadVideo, so later
  // play/pause presses on an already-loaded video never trigger a check.
  function startStallTimer(videoId, startSeconds) {
    clearStallTimer();
    stallTimer = setTimeout(function () {
      stallTimer = null;
      if (currentVideoId !== videoId) return;
      var currentTime = (player && typeof player.getCurrentTime === "function" && player.getCurrentTime()) || 0;
      if (currentTime > startSeconds + 0.5) return;
      log("No progress " + (STALL_TIMEOUT_MS / 1000) + "s after loading " + describeVideo(videoId) + "; skipping until reload", true);
      setStalled(videoId, true);
      playNext();
    }, STALL_TIMEOUT_MS);
  }

  function applyUnavailableMarkers() {
    var map = readUnavailable();
    var elements = document.querySelectorAll(".video[data-video-id]");
    for (var i = 0; i < elements.length; i++) {
      refreshUnavailableMarker(elements[i].getAttribute("data-video-id"), map);
    }
  }

  // Playlist modes are server-persisted: right-clicking a playlist's name
  // POSTs to cycle its mode, and the response carries the new mode's display
  // info so the header and its videos' glyphs can update in place.
  function findPlaylistHeader(playlistId) {
    var headers = document.querySelectorAll(".playlist-name[data-playlist-id]");
    for (var i = 0; i < headers.length; i++) {
      if (headers[i].getAttribute("data-playlist-id") === playlistId) return headers[i];
    }
    return null;
  }

  function playlistShowsStaleClock(playlistId) {
    var header = playlistId ? findPlaylistHeader(playlistId) : null;
    return !header || header.getAttribute("data-stale-clock") !== "false";
  }

  function applyPlaylistMode(playlistId, info) {
    var header = findPlaylistHeader(playlistId);
    if (header) {
      header.setAttribute("data-mode", info.mode);
      header.setAttribute("data-stale-clock", info.showsStaleClock ? "true" : "false");
      var marker = header.querySelector(".playlist-mode");
      if (marker) marker.textContent = info.emoji || "";
    }
    var videos = document.querySelectorAll(".video[data-video-id]");
    for (var i = 0; i < videos.length; i++) {
      if (videos[i].getAttribute("data-playlist-id") === playlistId) applyVideoGlyph(videos[i]);
    }
  }

  function applyVideoGlyph(el) {
    var glyphEl = el.querySelector(".video-glyph");
    if (!glyphEl) return;
    var staleChar = el.getAttribute("data-stale-char");
    var percent = parseFloat(el.getAttribute("data-progress-percent") || "0");
    var playlistId = el.getAttribute("data-playlist-id");
    var showClock =
      !!staleChar && percent < STALE_PROGRESS_THRESHOLD && playlistShowsStaleClock(playlistId);
    if (showClock) {
      glyphEl.className = "video-glyph stale";
      glyphEl.textContent = staleChar;
    } else {
      glyphEl.className = "video-glyph " + (el.getAttribute("data-glyph-state") || "unwatched");
      glyphEl.textContent = el.getAttribute("data-glyph-char") || "▁";
    }
  }

  // Videos the column trash button clears: old ones currently showing a clock
  // emoji plus partially-played ones (in-progress progress glyphs). Fresh,
  // never-started videos are left alone.
  function videosToCompleteInWeek(week) {
    var videos = [];
    var elements = document.querySelectorAll(".video[data-video-id][data-week]");
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      if (el.getAttribute("data-week") !== week) continue;
      var glyphEl = el.querySelector(".video-glyph");
      if (!glyphEl) continue;
      if (glyphEl.classList.contains("stale") || glyphEl.classList.contains("in-progress")) {
        videos.push(el);
      }
    }
    return videos;
  }

  // Outlines the video currently loaded in the player (see .video.playing).
  function markPlaying(videoId) {
    var previous = currentVideoId && findVideoElement(currentVideoId);
    if (previous) previous.classList.remove("playing");
    var el = findVideoElement(videoId);
    if (el) el.classList.add("playing");
  }

  // "reason" is just for the log: "clicked", "auto" or "restart".
  function loadVideo(videoId, startSeconds, playlistId, reason) {
    clearStallTimer();
    if (!playerReady) {
      pendingLoad = { videoId: videoId, startSeconds: startSeconds, playlistId: playlistId, reason: reason };
      return;
    }
    if (reason === "restart") {
      log("Restarting " + describeVideo(videoId) + " from 0");
    } else if (videoId !== currentVideoId) {
      // Re-clicking the current video (including the two clicks ahead of a
      // double-click) isn't a switch, so it isn't logged.
      var at = startSeconds > 0 ? " at " + formatSeconds(startSeconds) : "";
      log((reason === "auto" ? "Auto-playing " : "Playing ") + describeVideo(videoId) + at);
    }
    markPlaying(videoId);
    currentVideoId = videoId;
    currentPlaylistId = playlistId || null;
    player.loadVideoById({ videoId: videoId, startSeconds: startSeconds || 0 });
    startStallTimer(videoId, startSeconds || 0);
  }

  // Mirrors src/next-video.ts's selection logic (keep the two in sync):
  // consider the 3 oldest weeks with eligible videos, avoid repeating the
  // current playlist, prefer the playlist with the most candidate videos,
  // prefer >5% progress, and otherwise take the oldest video.
  function publishedTime(candidate) {
    var time = Date.parse(candidate.publishedAt);
    return isNaN(time) ? Infinity : time;
  }

  function pickNextVideo() {
    var candidates = [];
    var unavailable = readUnavailable();
    var elements = document.querySelectorAll(".video[data-video-id]");
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      var glyph = el.querySelector(".video-glyph");
      if (glyph && glyph.classList.contains("done")) continue;
      if (isSkipped(el.getAttribute("data-video-id"), unavailable)) continue;
      var week = el.getAttribute("data-week");
      if (!week) continue;
      candidates.push({
        videoId: el.getAttribute("data-video-id"),
        playlistId: el.getAttribute("data-playlist-id"),
        week: week,
        publishedAt: el.getAttribute("data-published-at") || "",
        progressPercent: parseFloat(el.getAttribute("data-progress-percent") || "0"),
        startSeconds: parseFloat(el.getAttribute("data-progress-seconds") || "0"),
      });
    }
    if (candidates.length === 0) return null;

    var weekKeys = [];
    for (var w = 0; w < candidates.length; w++) {
      if (weekKeys.indexOf(candidates[w].week) === -1) weekKeys.push(candidates[w].week);
    }
    weekKeys.sort();
    var oldestWeeks = weekKeys.slice(0, NEXT_VIDEO_WEEKS);
    var pool = candidates.filter(function (candidate) {
      return oldestWeeks.indexOf(candidate.week) !== -1;
    });

    var otherPlaylists = pool.filter(function (candidate) {
      return candidate.playlistId !== currentPlaylistId;
    });
    if (otherPlaylists.length > 0) pool = otherPlaylists;

    var counts = {};
    for (var c = 0; c < pool.length; c++) {
      var playlistId = pool[c].playlistId;
      counts[playlistId] = (counts[playlistId] || 0) + 1;
    }
    var maxCount = 0;
    for (var key in counts) {
      if (counts[key] > maxCount) maxCount = counts[key];
    }
    pool = pool.filter(function (candidate) {
      return counts[candidate.playlistId] === maxCount;
    });

    var inProgress = pool.filter(function (candidate) {
      return candidate.progressPercent > PROGRESS_PREFERENCE_THRESHOLD;
    });
    if (inProgress.length > 0) pool = inProgress;

    var oldest = pool[0];
    var oldestTime = publishedTime(oldest);
    for (var j = 1; j < pool.length; j++) {
      var time = publishedTime(pool[j]);
      if (time < oldestTime) {
        oldest = pool[j];
        oldestTime = time;
      }
    }
    return oldest;
  }

  function playNext() {
    var next = pickNextVideo();
    if (!next) {
      log("Nothing left to auto-play");
      return;
    }
    loadVideo(next.videoId, next.startSeconds, next.playlistId, "auto");
  }

  function formatSeconds(totalSeconds) {
    var t = Math.floor(totalSeconds);
    var h = Math.floor(t / 3600);
    var m = Math.floor((t % 3600) / 60);
    return (h > 0 ? h + ":" + pad2(m) : String(m)) + ":" + pad2(t % 60);
  }

  // Mirrors progress-glyph.ts's classification so the grid can react
  // immediately, without waiting on a round trip and a full page reload.
  var PROGRESS_BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
  var DONE_THRESHOLD = 0.95;
  var STALE_PROGRESS_THRESHOLD = 0.05;

  function computeGlyph(progressSeconds, durationSeconds) {
    if (!durationSeconds || durationSeconds <= 0) {
      return { char: PROGRESS_BLOCKS[0], percent: 0, state: "unwatched" };
    }
    var percent = Math.min(1, Math.max(0, progressSeconds / durationSeconds));
    if (percent >= DONE_THRESHOLD) {
      return { char: PROGRESS_BLOCKS[7], percent: percent, state: "done" };
    }
    if (percent === 0) {
      return { char: PROGRESS_BLOCKS[0], percent: percent, state: "unwatched" };
    }
    var level = Math.min(7, Math.max(1, Math.round(percent * 8)));
    return { char: PROGRESS_BLOCKS[level - 1], percent: percent, state: "in-progress" };
  }

  function findVideoElement(videoId) {
    var elements = document.querySelectorAll("[data-video-id]");
    for (var i = 0; i < elements.length; i++) {
      if (elements[i].getAttribute("data-video-id") === videoId) return elements[i];
    }
    return null;
  }

  // Updates the grid's own bookkeeping (data-progress-seconds, used to
  // resume playback and to decide what's "incomplete" for auto-queueing)
  // and its visual glyph, so both reflect what we've just told the server
  // without waiting for a page reload.
  function updateLocalProgress(videoId, currentTime, duration) {
    var el = findVideoElement(videoId);
    if (!el) return;
    el.setAttribute("data-progress-seconds", String(currentTime));
    var glyph = computeGlyph(currentTime, duration);
    el.setAttribute("data-progress-percent", String(glyph.percent));
    el.setAttribute("data-glyph-char", glyph.char);
    el.setAttribute("data-glyph-state", glyph.state);
    applyVideoGlyph(el);
  }

  // "forceEnded" reports (and reflects locally) the video as fully watched,
  // regardless of the player's reported currentTime — used when playback
  // reaches the end, so the just-finished video isn't picked as "incomplete"
  // and re-queued against itself.
  function reportProgress(isFinal, forceEnded) {
    if (!currentVideoId || !player || typeof player.getDuration !== "function") return;
    var duration = player.getDuration();
    if (!duration) return; // duration is 0 for a moment right after loadVideoById
    var currentTime = forceEnded ? duration : player.getCurrentTime();
    var videoId = currentVideoId;
    updateLocalProgress(videoId, currentTime, duration);
    // Best-effort; the next 30s tick (or the next page load) will retry.
    postJson("/api/progress", { videoId: videoId, currentTime: currentTime, duration: duration }, !!isFinal)
      .catch(function (error) {
        log("Couldn't save progress for " + describeVideo(videoId) + ": " + error.message, true);
      });
  }

  // Rejects on a non-2xx response too, so callers can log either failure.
  function postJson(url, body, keepalive) {
    return fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive: !!keepalive,
    }).then(function (res) {
      if (!res.ok) throw new Error("HTTP " + res.status);
    });
  }

  function stopProgressTimer() {
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
  }

  function onPlayerStateChange(event) {
    // YT.PlayerState: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued
    if (event.data === 1) {
      // Played fine after all (clicked manually, or from a different
      // network than when it was marked) — make it eligible again.
      if (currentVideoId && readUnavailable()[currentVideoId]) {
        setUnavailable(currentVideoId, false);
      }
      if (currentVideoId && stalledVideoIds[currentVideoId]) {
        setStalled(currentVideoId, false);
      }
      stopProgressTimer();
      progressTimer = setInterval(function () {
        reportProgress(false);
      }, PROGRESS_INTERVAL_MS);
    } else {
      stopProgressTimer();
      // A deliberate pause during the stall window isn't a stall.
      if (event.data === 2) clearStallTimer();
      if (event.data === 0) {
        // Natural end: mark the video fully watched (rather than whatever
        // currentTime the player last reported) so it isn't re-queued as
        // its own "next incomplete video".
        reportProgress(true, true);
        playNext();
      } else if (event.data === 2) {
        // Flush a report on pause so progress isn't missed by up to
        // PROGRESS_INTERVAL_MS if the tab closes shortly after.
        reportProgress(true);
      }
    }
  }

  function onPlayerError(event) {
    var skip = !!currentVideoId && UNAVAILABLE_ERROR_CODES.indexOf(event.data) !== -1;
    log(
      "YouTube error " + event.data + " (" + (ERROR_DESCRIPTIONS[event.data] || "unknown") + ") on " +
        (currentVideoId ? describeVideo(currentVideoId) : "no video") +
        (skip ? "; skipping on this browser" : ""),
      true,
    );
    if (!skip) return;
    stopProgressTimer();
    clearStallTimer();
    setUnavailable(currentVideoId, true);
    playNext();
  }

  window.onYouTubeIframeAPIReady = function () {
    player = new YT.Player("player", {
      height: "390",
      width: "640",
      events: {
        onReady: function () {
          playerReady = true;
          if (pendingLoad) {
            loadVideo(pendingLoad.videoId, pendingLoad.startSeconds, pendingLoad.playlistId, pendingLoad.reason);
            pendingLoad = null;
          }
        },
        onStateChange: onPlayerStateChange,
        onError: onPlayerError,
      },
    });
  };

  applyUnavailableMarkers();

  document.addEventListener("click", function (event) {
    var button = event.target.closest(".week-trash[data-week]");
    if (!button) return;
    event.preventDefault();
    var week = button.getAttribute("data-week");
    var videos = videosToCompleteInWeek(week);
    if (videos.length === 0) return;
    var videoIds = videos.map(function (el) {
      return el.getAttribute("data-video-id");
    });
    button.disabled = true;
    fetch("/api/progress/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ videoIds: videoIds }),
    })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (updated) {
        var byId = {};
        for (var i = 0; i < updated.length; i++) byId[updated[i].videoId] = updated[i];
        for (var j = 0; j < videos.length; j++) {
          var el = videos[j];
          var row = byId[el.getAttribute("data-video-id")];
          if (row) el.setAttribute("data-progress-seconds", String(row.progressSeconds));
          el.setAttribute("data-progress-percent", "1");
          el.setAttribute("data-glyph-char", "█");
          el.setAttribute("data-glyph-state", "done");
          applyVideoGlyph(el);
        }
        log("Marked " + videos.length + " video" + (videos.length === 1 ? "" : "s") + " watched in week " + week);
        if (videosToCompleteInWeek(week).length === 0) {
          button.remove();
        } else {
          button.disabled = false;
        }
      })
      .catch(function (error) {
        button.disabled = false;
        log("Couldn't mark week " + week + " videos watched: " + error.message, true);
      });
  });

  document.addEventListener("click", function (event) {
    var target = event.target.closest("[data-video-id]");
    if (!target) return;
    event.preventDefault();
    var videoId = target.getAttribute("data-video-id");
    var startSeconds = parseFloat(target.getAttribute("data-progress-seconds") || "0");
    var playlistId = target.getAttribute("data-playlist-id");
    if (currentVideoId && currentVideoId !== videoId) {
      // Preempting whatever's currently playing — sync its progress before
      // switching away, rather than waiting for the next 30s tick.
      reportProgress(true);
    }
    loadVideo(videoId, startSeconds, playlistId, "clicked");
  });

  // Double-click restarts a video from 0. The two preceding "click" events
  // have already loaded it at its saved position; this just rewinds it.
  document.addEventListener("dblclick", function (event) {
    var target = event.target.closest("[data-video-id]");
    if (!target) return;
    event.preventDefault();
    var videoId = target.getAttribute("data-video-id");
    var playlistId = target.getAttribute("data-playlist-id");
    updateLocalProgress(videoId, 0, 0);
    // Best-effort; playback from 0 will overwrite it on the next 30s tick.
    postJson("/api/progress/reset", { videoId: videoId }).catch(function (error) {
      log("Couldn't reset progress for " + describeVideo(videoId) + ": " + error.message, true);
    });
    loadVideo(videoId, 0, playlistId, "restart");
  });

  // Right-click toggles the persistent skip by hand: skipped (🚫 or ⚠️) ->
  // cleared, otherwise -> 🚫. Clearing also drops a session stall so the
  // video really does become eligible again.
  document.addEventListener("contextmenu", function (event) {
    var target = event.target.closest(".video[data-video-id]");
    if (!target) return;
    event.preventDefault();
    var videoId = target.getAttribute("data-video-id");
    if (isSkipped(videoId)) {
      delete stalledVideoIds[videoId];
      setUnavailable(videoId, false);
      log("Un-skipped " + describeVideo(videoId));
    } else {
      setUnavailable(videoId, true);
      log("Skipping " + describeVideo(videoId) + " on this browser");
    }
  });

  // Right-click a playlist name to cycle its mode (default -> keep 🔒 -> ...).
  // Mode is persisted server-side; the response tells us what to show.
  document.addEventListener("contextmenu", function (event) {
    var target = event.target.closest(".playlist-name[data-playlist-id]");
    if (!target) return;
    event.preventDefault();
    var playlistId = target.getAttribute("data-playlist-id");
    var name = target.getAttribute("data-title") || playlistId;
    fetch("/api/playlists/" + encodeURIComponent(playlistId) + "/mode/cycle", { method: "POST" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (info) {
        applyPlaylistMode(playlistId, info);
        log("Playlist " + name + " mode: " + info.label + (info.emoji ? " " + info.emoji : ""));
      })
      .catch(function (error) {
        log("Couldn't change mode for playlist " + name + ": " + error.message, true);
      });
  });

  function isTypingTarget(element) {
    if (!element) return false;
    var tag = element.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || element.isContentEditable;
  }

  document.addEventListener("keydown", function (event) {
    if (event.code !== "Space" && event.key !== " ") return;
    if (isTypingTarget(document.activeElement)) return;
    if (event.repeat) return;
    if (!player || typeof player.getPlayerState !== "function") return;
    event.preventDefault();
    if (player.getPlayerState() === 1) {
      player.pauseVideo();
    } else {
      player.playVideo();
    }
  });

  var iframeApiTag = document.createElement("script");
  iframeApiTag.src = "https://www.youtube.com/iframe_api";
  document.head.appendChild(iframeApiTag);
})();
`;
