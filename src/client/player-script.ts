// Plain browser JS, served as-is via GET /player.js (see src/index.ts).
// Deliberately not bundled/transpiled — this is a small spike, and keeping
// it as a template string avoids needing a separate client build step.
export const PLAYER_SCRIPT = `
(function () {
  "use strict";

  var PROGRESS_INTERVAL_MS = 30000;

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

  function refreshUnavailableMarker(videoId) {
    var el = findVideoElement(videoId);
    if (el) el.classList.toggle("unavailable", isSkipped(videoId));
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
      console.warn("Video " + videoId + " made no progress " + (STALL_TIMEOUT_MS / 1000) + "s after loading; skipping");
      setStalled(videoId, true);
      playNext();
    }, STALL_TIMEOUT_MS);
  }

  function applyUnavailableMarkers() {
    var map = readUnavailable();
    var elements = document.querySelectorAll(".video[data-video-id]");
    for (var i = 0; i < elements.length; i++) {
      if (map[elements[i].getAttribute("data-video-id")]) {
        elements[i].classList.add("unavailable");
      }
    }
  }

  // Outlines the video currently loaded in the player (see .video.playing).
  function markPlaying(videoId) {
    var previous = currentVideoId && findVideoElement(currentVideoId);
    if (previous) previous.classList.remove("playing");
    var el = findVideoElement(videoId);
    if (el) el.classList.add("playing");
  }

  function loadVideo(videoId, startSeconds, playlistId) {
    clearStallTimer();
    if (!playerReady) {
      pendingLoad = { videoId: videoId, startSeconds: startSeconds, playlistId: playlistId };
      return;
    }
    markPlaying(videoId);
    currentVideoId = videoId;
    currentPlaylistId = playlistId || null;
    player.loadVideoById({ videoId: videoId, startSeconds: startSeconds || 0 });
    startStallTimer(videoId, startSeconds || 0);
  }

  // Finds a random not-yet-done video from the oldest week bucket that still
  // has incomplete videos, preferring one from a different playlist than
  // what's currently playing so we don't just binge one show back-to-back.
  function pickNextVideo() {
    var buckets = {};
    var unavailable = readUnavailable();
    var elements = document.querySelectorAll(".video[data-video-id]");
    for (var i = 0; i < elements.length; i++) {
      var el = elements[i];
      var glyph = el.querySelector(".video-glyph");
      if (glyph && glyph.classList.contains("done")) continue;
      if (isSkipped(el.getAttribute("data-video-id"), unavailable)) continue;
      var week = el.getAttribute("data-week");
      if (!week) continue;
      var entry = {
        videoId: el.getAttribute("data-video-id"),
        playlistId: el.getAttribute("data-playlist-id"),
        startSeconds: parseFloat(el.getAttribute("data-progress-seconds") || "0"),
      };
      if (!buckets[week]) buckets[week] = [];
      buckets[week].push(entry);
    }

    var weeks = Object.keys(buckets).sort();
    if (weeks.length === 0) return null;

    var candidates = buckets[weeks[0]];
    var otherPlaylists = candidates.filter(function (entry) {
      return entry.playlistId !== currentPlaylistId;
    });
    var pool = otherPlaylists.length > 0 ? otherPlaylists : candidates;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  function playNext() {
    var next = pickNextVideo();
    if (!next) return;
    loadVideo(next.videoId, next.startSeconds, next.playlistId);
  }

  // Mirrors progress-glyph.ts's classification so the grid can react
  // immediately, without waiting on a round trip and a full page reload.
  var PROGRESS_BLOCKS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
  var DONE_THRESHOLD = 0.95;

  function computeGlyph(progressSeconds, durationSeconds) {
    if (!durationSeconds || durationSeconds <= 0) {
      return { char: PROGRESS_BLOCKS[0], state: "unwatched" };
    }
    var percent = Math.min(1, Math.max(0, progressSeconds / durationSeconds));
    if (percent >= DONE_THRESHOLD) {
      return { char: PROGRESS_BLOCKS[7], state: "done" };
    }
    if (percent === 0) {
      return { char: PROGRESS_BLOCKS[0], state: "unwatched" };
    }
    var level = Math.min(7, Math.max(1, Math.round(percent * 8)));
    return { char: PROGRESS_BLOCKS[level - 1], state: "in-progress" };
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
    var glyphEl = el.querySelector(".video-glyph");
    if (glyphEl) {
      glyphEl.className = "video-glyph " + glyph.state;
      glyphEl.textContent = glyph.char;
    }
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
    updateLocalProgress(currentVideoId, currentTime, duration);
    fetch("/api/progress", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ videoId: currentVideoId, currentTime: currentTime, duration: duration }),
      keepalive: !!isFinal,
    }).catch(function () {
      // Best-effort; the next 30s tick (or the next page load) will retry.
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
    console.warn("YouTube player error " + event.data + " for video " + currentVideoId);
    if (!currentVideoId || UNAVAILABLE_ERROR_CODES.indexOf(event.data) === -1) return;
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
            loadVideo(pendingLoad.videoId, pendingLoad.startSeconds, pendingLoad.playlistId);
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
    loadVideo(videoId, startSeconds, playlistId);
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
    fetch("/api/progress/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ videoId: videoId }),
    }).catch(function () {
      // Best-effort; playback from 0 will overwrite it on the next 30s tick.
    });
    loadVideo(videoId, 0, playlistId);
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
