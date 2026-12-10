(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WardenMediaResource = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  const PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{10,80}$/;
  const ALLOWED_HOSTS = new Set(['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com']);
  const VIDEO_EXT_RE = /\.(mp4|webm|ogg|ogv|m4v|mov|mkv)$/i;

  function parseYouTubeResource(rawUrl) {
    const trimmed = String(rawUrl || '').trim();
    if (!trimmed) {
      return { ok: false, error: 'Paste a YouTube video or playlist URL.' };
    }

    let u;
    try {
      u = new URL(trimmed);
    } catch (_err) {
      return { ok: false, error: 'Invalid URL format. Include https:// (for example https://youtu.be/...).' };
    }

    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return { ok: false, error: 'Only http/https YouTube links are supported.' };
    }

    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    let videoId = null;
    let playlistId = null;

    if (host === 'youtu.be') {
      const candidate = u.pathname.replace(/^\/+/, '').split('/')[0];
      if (VIDEO_ID_RE.test(candidate)) {
        videoId = candidate;
      }
      const listParam = u.searchParams.get('list');
      if (listParam && PLAYLIST_ID_RE.test(listParam)) {
        playlistId = listParam;
      }
    } else if (ALLOWED_HOSTS.has(host)) {
      const pathParts = u.pathname.split('/').filter(Boolean);
      const vParam = u.searchParams.get('v');
      const listParam = u.searchParams.get('list');

      if (vParam && VIDEO_ID_RE.test(vParam)) {
        videoId = vParam;
      } else if (pathParts.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(pathParts[0])) {
        if (VIDEO_ID_RE.test(pathParts[1])) {
          videoId = pathParts[1];
        }
      }

      if (listParam && PLAYLIST_ID_RE.test(listParam)) {
        playlistId = listParam;
      }
    } else {
      return { ok: false, error: 'Only YouTube links (youtube.com or youtu.be) are supported here.' };
    }

    if (playlistId) {
      const canonicalUrl = 'https://www.youtube.com/playlist?list=' + encodeURIComponent(playlistId);
      return {
        ok: true,
        resource: {
          kind: 'playlist',
          type: 'playlist',
          id: playlistId,
          playlistId: playlistId,
          videoId: videoId,
          video: videoId,
          canonicalUrl: canonicalUrl,
          thumbnailUrl: videoId ? ('https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg') : null
        }
      };
    }

    if (videoId) {
      const canonicalUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(videoId);
      return {
        ok: true,
        resource: {
          kind: 'video',
          type: 'video',
          id: videoId,
          playlistId: null,
          videoId: videoId,
          video: videoId,
          canonicalUrl: canonicalUrl,
          thumbnailUrl: 'https://i.ytimg.com/vi/' + videoId + '/hqdefault.jpg'
        }
      };
    }

    return {
      ok: false,
      error: 'Could not identify a specific YouTube video or playlist ID (channel/feed/search pages cannot be locked).'
    };
  }

  function validateLocalVideo(file) {
    if (!file || !file.name) {
      return { ok: false, error: 'No local video file selected.' };
    }
    const mime = String(file.type || '');
    const isVideoMime = mime.startsWith('video/');
    const isVideoExt = VIDEO_EXT_RE.test(file.name);
    if (!isVideoMime && !isVideoExt) {
      return { ok: false, error: 'Unsupported file type. Choose a standard video file (MP4, WebM, OGG, MOV).' };
    }
    return {
      ok: true,
      resource: {
        kind: 'local',
        type: 'local',
        id: file.name,
        name: file.name,
        size: Number(file.size) || 0,
        mimeType: mime || 'video/*'
      }
    };
  }

  function describeYouTubeError(code) {
    const num = Number(code);
    if (num === 2) {
      return 'Invalid YouTube video or playlist parameter (Error 2).';
    }
    if (num === 5) {
      return 'HTML5 player error — this browser cannot play the video format (Error 5).';
    }
    if (num === 100) {
      return 'Video unavailable: it may be private, deleted, or removed (Error 100).';
    }
    if (num === 101 || num === 150) {
      return 'Embedded playback is disabled by the video owner (Error ' + num + ').';
    }
    return 'YouTube playback error. Check your link, network connection, or embedding permissions.';
  }

  function formatDurationClock(seconds) {
    const safe = Math.max(0, Math.floor(Number(seconds) || 0));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    if (hrs > 0) {
      return String(hrs) + ':' + String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
    }
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function formatVideoProgress(currentSec, durationSec, playlistInfo) {
    const cur = Math.max(0, Number(currentSec) || 0);
    const dur = Math.max(0, Number(durationSec) || 0);
    const pct = dur > 0 ? Math.min(100, Math.round((cur / dur) * 100)) : 0;
    let prefix = '';
    if (playlistInfo && typeof playlistInfo.index === 'number' && playlistInfo.index >= 0) {
      const totalItems = Number(playlistInfo.count) > 0 ? (' / ' + playlistInfo.count) : '';
      prefix = 'Item ' + (playlistInfo.index + 1) + totalItems + ' · ';
    }
    const timeText = dur > 0
      ? (formatDurationClock(cur) + ' / ' + formatDurationClock(dur) + ' (' + pct + '%)')
      : (formatDurationClock(cur) + ' elapsed');
    return {
      currentSec: cur,
      durationSec: dur,
      percent: pct,
      label: prefix + timeText
    };
  }

  function verifyPlayingResource(lockedSession, observedPlayerInfo) {
    if (!lockedSession || !observedPlayerInfo) return { ok: true };
    if (lockedSession.sourceType === 'local') return { ok: true };

    const expectedId = lockedSession.declaredResourceId || (lockedSession.yt && lockedSession.yt.id);
    if (!expectedId) return { ok: true };

    if (lockedSession.sourceType === 'video') {
      const actualVideoId = observedPlayerInfo.videoId;
      if (actualVideoId && actualVideoId !== expectedId) {
        return {
          ok: false,
          reason: 'Declared video mismatch',
          expected: expectedId,
          actual: actualVideoId
        };
      }
      return { ok: true };
    }

    if (lockedSession.sourceType === 'playlist') {
      const actualListId = observedPlayerInfo.playlistId;
      if (actualListId && actualListId !== expectedId) {
        return {
          ok: false,
          reason: 'Declared playlist mismatch',
          expected: expectedId,
          actual: actualListId
        };
      }
      return { ok: true };
    }

    return { ok: true };
  }

  return {
    parseYouTubeResource: parseYouTubeResource,
    validateLocalVideo: validateLocalVideo,
    describeYouTubeError: describeYouTubeError,
    formatDurationClock: formatDurationClock,
    formatVideoProgress: formatVideoProgress,
    verifyPlayingResource: verifyPlayingResource
  };
}));
