// CosmoMirror watch room: direct video files + YouTube IFrame Player API.
// Playback state is shared through the local Node server (SSE + HTTP requests).
'use strict';
const roomCode = location.pathname.split('/')[2]?.toUpperCase();
const video = document.getElementById('video');
const ytWrap = document.getElementById('ytWrap');
const statusEl = document.getElementById('status');
const seek = document.getElementById('seek');
const videoUrlInput = document.getElementById('videoUrl');
const playButton = document.getElementById('play');
const pauseButton = document.getElementById('pause');
const timeNow = document.getElementById('currentTime');
const timeEnd = document.getElementById('duration');
const emptyVideo = document.getElementById('emptyVideo');
const base = '/api/rooms/' + encodeURIComponent(roomCode);

let currentUrl = '';
let videoType = 'none'; // 'file', 'youtube', or 'none'
let desiredState = null;
let seekDragging = false;
let events = null;
let stateRequestRunning = false;
let ytPlayer = null;
let ytReady = false;
let ytApiRequested = false;
let ytWantedId = '';

function setStatus(message) { statusEl.textContent = message; }
function timeText(value) {
  if (!Number.isFinite(value)) return '0:00';
  const seconds = Math.max(0, Math.floor(value));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function errorMessage(error) { return error instanceof Error ? error.message : 'Something went wrong.'; }

// Our backend normalizes YouTube URLs to /watch?v=ID, but support Shorts and short links too.
function youtubeId(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (!['www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'www.youtu.be', 'youtube-nocookie.com', 'www.youtube-nocookie.com'].includes(host)) return null;
    const id = host.endsWith('youtu.be') ? url.pathname.split('/')[1]
      : url.pathname === '/watch' ? url.searchParams.get('v')
      : /^\/(?:shorts|live|embed|v)\/([^/]+)/.exec(url.pathname)?.[1];
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

async function sendAction(action, data) {
  const response = await fetch(`${base}/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin', body: JSON.stringify(data)
  });
  const body = await response.json();
  if (!response.ok) {
    if (response.status === 401) location.href = '/login?next=' + encodeURIComponent(location.pathname);
    throw new Error(body.error || 'Request failed.');
  }
  return body;
}

function playerDuration() {
  if (videoType === 'youtube') return ytReady ? Number(ytPlayer.getDuration()) : 0;
  if (videoType === 'file') return Number.isFinite(video.duration) ? video.duration : 0;
  return 0;
}
function playerTime() {
  if (videoType === 'youtube') return ytReady ? Number(ytPlayer.getCurrentTime()) || 0 : 0;
  if (videoType === 'file') return video.currentTime || 0;
  return 0;
}
function updateClock() {
  const duration = playerDuration();
  const current = playerTime();
  timeEnd.textContent = timeText(duration);
  if (duration > 0) seek.max = String(duration);
  if (!seekDragging) {
    timeNow.textContent = timeText(current);
    if (duration > 0) seek.value = String(Math.min(duration, current));
  }
}

function ensureYouTubeAPI() {
  if (window.YT && window.YT.Player) { createYouTubePlayer(); return; }
  if (ytApiRequested) return;
  ytApiRequested = true;
  setStatus('Loading YouTube player (internet connection needed)…');
  // YouTube's official IFrame API calls this after the script finishes loading.
  window.onYouTubeIframeAPIReady = () => createYouTubePlayer();
  const script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  script.async = true;
  script.onerror = () => setStatus('YouTube player could not load. Check internet / browser blockers, then refresh.');
  document.head.appendChild(script);
}
function createYouTubePlayer() {
  if (ytPlayer || !window.YT?.Player) return;
  ytPlayer = new window.YT.Player('youtubePlayer', {
    width: '100%', height: '100%', videoId: ytWantedId,
    playerVars: { playsinline: 1, controls: 1, origin: location.origin, rel: 0 },
    events: {
      onReady: () => {
        ytReady = true;
        if (videoType !== 'youtube') { ytPlayer.stopVideo(); return; }
        // If a different URL arrived while the iframe was loading, cue the latest one.
        ytPlayer.cueVideoById(ytWantedId);
        setStatus('YouTube video ready. Use ▶ Play below.');
        updateClock();
        applyPlayback(desiredState);
      },
      onStateChange: event => {
        if (videoType !== 'youtube') return;
        updateClock();
        if (event.data === window.YT.PlayerState.CUED) applyPlayback(desiredState);
        if (event.data === window.YT.PlayerState.ENDED) void control('pause', playerDuration());
      },
      onAutoplayBlocked: () => {
        if (videoType === 'youtube') setStatus('Browser blocked autoplay. Click ▶ Play below to start the video.');
      },
      onError: event => {
        if (videoType !== 'youtube') return;
        if (event.data === 101 || event.data === 150)
          setStatus('This YouTube video does not allow playback on other websites. Try another public video.');
        else if (event.data === 100)
          setStatus('This YouTube video is private, removed, or unavailable.');
        else if (event.data === 153)
          setStatus('YouTube requires an allowed website/player identification. Try Chrome or another allowed video.');
        else setStatus(`YouTube could not play this video (error ${event.data}). Try another public video.`);
      }
    }
  });
}

// Align local player with server playback. Browser autoplay restrictions can
// still prevent automatic starting on another viewer's machine.
function applyPlayback(state) {
  if (!state || !currentUrl || seekDragging) return;
  if (videoType === 'youtube') {
    if (!ytReady) return;
    const duration = playerDuration();
    const pos = duration > 0 ? Math.min(state.position, Math.max(0, duration - 0.25)) : state.position;
    if (Math.abs(playerTime() - pos) > 1.5) ytPlayer.seekTo(pos, true);
    const currentState = ytPlayer.getPlayerState();
    if (state.playing && currentState !== window.YT.PlayerState.PLAYING && currentState !== window.YT.PlayerState.BUFFERING) {
      ytPlayer.playVideo();
    } else if (!state.playing && (currentState === window.YT.PlayerState.PLAYING || currentState === window.YT.PlayerState.BUFFERING)) {
      ytPlayer.pauseVideo();
    }
    updateClock();
    return;
  }
  if (videoType !== 'file' || video.readyState < 1) return;
  const duration = video.duration;
  const pos = Number.isFinite(duration) ? Math.min(state.position, Math.max(0, duration - 0.1)) : state.position;
  if (Math.abs(video.currentTime - pos) > 1.2) {
    try { video.currentTime = pos; } catch { /* video metadata is not yet ready */ }
  }
  if (state.playing && video.paused) {
    video.play().then(() => setStatus('Playing together ✓')).catch(() => {
      setStatus('Autoplay blocked. Click ▶ Play below to start the video.');
    });
  } else if (!state.playing && !video.paused) {
    video.pause();
    setStatus('Paused for everyone.');
  }
}
function applyState(state) {
  if (!state) return;
  desiredState = state;
  if (state.url === currentUrl) { applyPlayback(state); return; }

  currentUrl = state.url;
  const hasVideo = !!currentUrl;
  const id = youtubeId(currentUrl);
  videoType = !hasVideo ? 'none' : id ? 'youtube' : 'file';
  videoUrlInput.value = currentUrl === '/demo.webm' ? '' : currentUrl;
  emptyVideo.hidden = hasVideo;
  playButton.disabled = !hasVideo;
  pauseButton.disabled = !hasVideo;
  seek.disabled = !hasVideo;
  seek.value = '0';
  seek.max = '100';
  timeNow.textContent = '0:00';
  timeEnd.textContent = '0:00';

  if (videoType === 'youtube') {
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.hidden = true;
    ytWrap.hidden = false;
    ytWantedId = id;
    if (ytReady) {
      ytPlayer.cueVideoById(id);
      setStatus('YouTube video loaded. Click ▶ Play below.');
    } else ensureYouTubeAPI();
  } else {
    if (ytReady) ytPlayer.stopVideo();
    ytWrap.hidden = true;
    video.hidden = false;
    if (hasVideo) {
      video.src = currentUrl;
      video.load();
      setStatus('Video loaded. Click ▶ Play to watch together.');
    } else {
      video.pause();
      video.removeAttribute('src');
      video.load();
      setStatus('Room connected. Load a YouTube video, a direct video URL, or the demo.');
    }
  }
}
function connect() {
  events = new EventSource(`${base}/events`);
  events.addEventListener('open', () => { setStatus('Connected to the room ✓'); void refreshState(); });
  events.addEventListener('state', event => {
    try { applyState(JSON.parse(event.data)); } catch { /* malformed state */ }
  });
  events.addEventListener('viewers', event => {
    try { document.getElementById('viewerCount').textContent = JSON.parse(event.data).count; } catch { /* ignore */ }
  });
  events.addEventListener('error', () => setStatus('Connection lost; reconnecting automatically…'));
}
async function refreshState() {
  if (stateRequestRunning || seekDragging) return;
  stateRequestRunning = true;
  try {
    const response = await fetch(`${base}/state`, { cache: 'no-store' });
    if (response.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); return; }
    if (!response.ok) throw new Error('Room unavailable.');
    applyState(await response.json());
  } catch (error) { setStatus('Connection issue: ' + errorMessage(error)); }
  finally { stateRequestRunning = false; }
}
async function loadURL(value) {
  try { await sendAction('video', { url: value }); }
  catch (error) { setStatus(errorMessage(error)); }
}
async function control(type, position) {
  try { await sendAction('control', { type, position }); }
  catch (error) { setStatus(errorMessage(error)); }
}

document.getElementById('roomCode').textContent = roomCode;
fetch('/api/auth/me', { cache: 'no-store' }).then(r => r.json()).then(auth => {
  if (auth.authenticated) document.getElementById('roomUser').textContent = '✦ ' + auth.user.name;
}).catch(() => {});
connect();
video.addEventListener('loadedmetadata', () => { if (videoType === 'file') { updateClock(); applyPlayback(desiredState); } });
video.addEventListener('timeupdate', () => { if (videoType === 'file') updateClock(); });
video.addEventListener('error', () => {
  if (videoType === 'file' && currentUrl) setStatus('Video could not load. Use a direct video file link; check permissions and CORS.');
});
video.addEventListener('ended', () => { if (videoType === 'file') void control('pause', playerDuration()); });
document.getElementById('videoForm').addEventListener('submit', event => {
  event.preventDefault();
  void loadURL(videoUrlInput.value.trim());
});
document.getElementById('demo').addEventListener('click', () => { void loadURL('/demo.webm'); });
playButton.addEventListener('click', () => {
  if (!currentUrl) return;
  if (videoType === 'youtube') {
    if (!ytReady) { setStatus('YouTube player is loading. Check your internet connection.'); return; }
    ytPlayer.playVideo(); // A user's click allows playback on browsers that block autoplay.
  } else video.play().catch(() => setStatus('This video could not play; try a different direct URL.'));
  void control('play', playerTime());
});
pauseButton.addEventListener('click', () => {
  if (!currentUrl) return;
  if (videoType === 'youtube') { if (ytReady) ytPlayer.pauseVideo(); }
  else video.pause();
  void control('pause', playerTime());
});
seek.addEventListener('input', () => {
  seekDragging = true;
  timeNow.textContent = timeText(Number(seek.value));
});
seek.addEventListener('change', () => {
  const position = Number(seek.value);
  seekDragging = false;
  if (videoType === 'youtube') { if (ytReady) ytPlayer.seekTo(position, true); }
  else if (videoType === 'file') video.currentTime = position;
  void control('seek', position);
});
document.getElementById('copyLink').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(location.href); setStatus('Invite link copied ✓'); }
  catch { window.prompt('Copy invite link:', location.href); }
});
setInterval(() => {
  if (document.hidden || !currentUrl) return;
  updateClock();
}, 500);
setInterval(() => { if (!document.hidden && currentUrl) void refreshState(); }, 8000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshState(); });
window.addEventListener('beforeunload', () => events?.close());
