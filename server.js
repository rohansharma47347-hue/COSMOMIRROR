'use strict';
/**
 * CosmoMirror v2: no npm dependencies. Requires Node.js 18+.
 * Local development app. Accounts/rooms saved in ./data; sessions in memory.
 * Realtime playback uses Server-Sent Events (SSE) + HTTP requests.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const STATIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const USERS_FILE = path.join(DATA, 'users.json');
const ROOMS_FILE = path.join(DATA, 'rooms.json');
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const ROOM_TTL = 24 * 60 * 60 * 1000;
const PORT_START = parseInt(process.env.PORT || '3000', 10);
const PORT = Number.isInteger(PORT_START) && PORT_START > 0 && PORT_START < 65536 ? PORT_START : 3000;
const COOKIE_NAME = 'cm_session';

fs.mkdirSync(DATA, { recursive: true });
function readArray(file) {
  try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(value) ? value : []; }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new Error(`Cannot load ${file}: ${error.message}`);
  }
}
function writeJson(file, data) {
  const temp = file + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}
const users = readArray(USERS_FILE);
const rooms = new Map();
for (const room of readArray(ROOMS_FILE)) {
  if (/^[A-Z0-9]{6}$/.test(room.code) && Date.now() - (room.lastActive || room.updatedAt) < ROOM_TTL) {
    rooms.set(room.code, { ...room, playing: false, position: room.position || 0, updatedAt: Date.now(), viewers: new Set() });
  }
}
const sessions = new Map();
const loginAttempts = new Map();
function persistRooms() {
  writeJson(ROOMS_FILE, [...rooms.values()].map(({ code, url, position, playing, updatedAt, lastActive }) => (
    { code, url, position: Math.max(0, position), playing, updatedAt, lastActive }
  )));
}
function publicUser(user) { return { id: user.id, name: user.name, email: user.email }; }
function passwordHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
}
function passwordMatches(password, stored) {
  try {
    const [salt, hex] = stored.split(':');
    const a = Buffer.from(hex, 'hex');
    if (a.length !== 64) return false;
    const b = crypto.scryptSync(password, salt, 64);
    return crypto.timingSafeEqual(a, b);
  } catch { return false; }
}
const dummyPasswordHash = passwordHash('not-a-real-user');
function sessionToken(req) {
  const cookie = String(req.headers.cookie || '').split(';').map(x => x.trim())
    .find(x => x.startsWith(COOKIE_NAME + '='));
  const token = cookie?.slice(COOKIE_NAME.length + 1);
  return /^[a-f0-9]{64}$/.test(token || '') ? token : null;
}
function currentUser(req) {
  const token = sessionToken(req);
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expires < Date.now()) { sessions.delete(token); return null; }
  return users.find(u => u.id === session.id) || null;
}
function startSession(res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { id: user.id, expires: Date.now() + SESSION_TTL });
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL / 1000}`);
}
function endSession(req, res) {
  sessions.delete(sessionToken(req));
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function redirect(res, location) { res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' }); res.end(); }
function allowedOrigin(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;
  if (!req.headers.origin) return true;
  return req.headers.origin === 'http://' + req.headers.host || req.headers.origin === 'https://' + req.headers.host;
}
async function readJson(req) {
  let size = 0; const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20_000) { const error = new Error('Request body is too large.'); error.status = 413; throw error; }
    parts.push(chunk);
  }
  try { const value = JSON.parse(Buffer.concat(parts).toString('utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  catch { const error = new Error('Invalid JSON.'); error.status = 400; throw error; }
}
function needLogin(req, res) {
  const user = currentUser(req);
  if (!user) json(res, 401, { error: 'Please log in first.', loginRequired: true });
  return user;
}
function mimeFor(file) {
  const ext = path.extname(file);
  return { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8', '.webm': 'video/webm', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream';
}
function sendFile(req, res, file) {
  const stat = fs.statSync(file);
  const headers = { 'Content-Type': mimeFor(file), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  const range = req.headers.range;
  if (range && mimeFor(file) === 'video/webm') {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end(); }
    let start = match[1] ? Number(match[1]) : undefined;
    let end = match[2] ? Number(match[2]) : stat.size - 1;
    if (start === undefined) { const suffix = end; start = Math.max(0, stat.size - suffix); end = stat.size - 1; }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= stat.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end();
    }
    end = Math.min(end, stat.size - 1);
    res.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}` });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }
}
function roomSnapshot(room) {
  return { code: room.code, url: room.url,
    playing: room.playing, position: Math.max(0, room.position + (room.playing ? (Date.now() - room.updatedAt) / 1000 : 0)) };
}
function roomByCode(code) { return /^[A-Z0-9]{6}$/.test(code) ? rooms.get(code) : null; }
function randomCode() {
  let code;
  do { code = Array.from({ length: 6 }, () => ROOM_ALPHABET[crypto.randomInt(ROOM_ALPHABET.length)]).join(''); }
  while (rooms.has(code));
  return code;
}
// Accept a direct video file or normalize recognized YouTube links.
// Do not attempt to download or extract streams from video websites.
function normalizeVideoURL(value) {
  if (value === '/demo.webm') return value;
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const host = url.hostname.toLowerCase();
    const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be', 'www.youtu.be']);
    if (youtubeHosts.has(host)) {
      let id = '';
      if (host === 'youtu.be' || host === 'www.youtu.be') id = url.pathname.slice(1).split('/')[0];
      else if (url.pathname === '/watch') id = url.searchParams.get('v') || '';
      else {
        const match = /^\/(?:shorts|live|embed|v)\/([^/]+)/.exec(url.pathname);
        if (match) id = match[1];
      }
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
    }
    // A regular website page (such as a streaming-service watch page) is not a video file.
    return /\.(mp4|webm|ogg|ogv)$/i.test(url.pathname) ? url.toString() : null;
  } catch { return null; }
}
function sseSend(res, event, value) { res.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`); }
function emitState(room) { for (const res of room.viewers) sseSend(res, 'state', roomSnapshot(room)); }
function emitViewers(room) { for (const res of room.viewers) sseSend(res, 'viewers', { count: room.viewers.size }); }

async function route(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const name = url.pathname;
  if (req.method === 'GET' && name === '/health') return json(res, 200, { ok: true, project: 'CosmoMirror', version: 2 });

  const staticFiles = new Map([
    ['/', 'index.html'], ['/index.html', 'index.html'], ['/login', 'login.html'], ['/signup', 'signup.html'],
    ['/style.css', 'style.css'], ['/auth.js', 'auth.js'], ['/room.js', 'room.js'], ['/demo.webm', 'demo.webm']
  ]);
  if ((req.method === 'GET' || req.method === 'HEAD') && staticFiles.has(name)) {
    return sendFile(req, res, path.join(STATIC, staticFiles.get(name)));
  }
  const pageRoom = /^\/room\/([A-Za-z0-9]{6})\/?$/.exec(name);
  if ((req.method === 'GET' || req.method === 'HEAD') && pageRoom) {
    const code = pageRoom[1].toUpperCase();
    if (!currentUser(req)) return redirect(res, `/login?next=${encodeURIComponent('/room/' + code)}`);
    if (!roomByCode(code)) return redirect(res, '/?error=room-not-found');
    return sendFile(req, res, path.join(STATIC, 'room.html'));
  }

  if (req.method === 'GET' && name === '/api/auth/me') {
    const user = currentUser(req);
    return json(res, 200, { authenticated: !!user, user: user ? publicUser(user) : null });
  }
  if (req.method === 'POST' && !allowedOrigin(req)) return json(res, 403, { error: 'Cross-site request rejected.' });
  if (req.method === 'POST' && name === '/api/auth/signup') {
    const { name: rawName, email, password } = await readJson(req);
    if (![rawName, email, password].every(x => typeof x === 'string')) return json(res, 400, { error: 'Enter your name, email and password.' });
    const cleanName = rawName.trim().replace(/\s+/g, ' ');
    const cleanEmail = email.trim().toLowerCase();
    if (cleanName.length < 2 || cleanName.length > 40) return json(res, 400, { error: 'Name must be 2–40 characters.' });
    if (cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return json(res, 400, { error: 'Enter a valid email.' });
    if (password.length < 8 || password.length > 128) return json(res, 400, { error: 'Password must be 8–128 characters.' });
    if (users.some(u => u.email === cleanEmail)) return json(res, 409, { error: 'Email already registered. Please log in.' });
    const user = { id: crypto.randomBytes(16).toString('hex'), name: cleanName, email: cleanEmail, passwordHash: passwordHash(password), createdAt: new Date().toISOString() };
    users.push(user);
    try { writeJson(USERS_FILE, users); } catch (error) { users.pop(); console.error(error); return json(res, 500, { error: 'Could not save account.' }); }
    startSession(res, user);
    return json(res, 201, { ok: true, user: publicUser(user) });
  }
  if (req.method === 'POST' && name === '/api/auth/login') {
    const { email, password } = await readJson(req);
    if (typeof email !== 'string' || typeof password !== 'string' || email.length > 254 || password.length > 128) {
      return json(res, 400, { error: 'Enter your email and password.' });
    }
    const cleanEmail = email.trim().toLowerCase();
    const key = `${req.socket.remoteAddress}:${cleanEmail}`;
    const previous = loginAttempts.get(key);
    if (previous && previous.expires > Date.now() && previous.count >= 8) return json(res, 429, { error: 'Too many attempts. Try again in 15 minutes.' });
    const user = users.find(u => u.email === cleanEmail);
    const passOK = passwordMatches(password, user ? user.passwordHash : dummyPasswordHash);
    if (!user || !passOK) {
      const count = previous && previous.expires > Date.now() ? previous.count + 1 : 1;
      loginAttempts.set(key, { count, expires: Date.now() + 15 * 60 * 1000 });
      return json(res, 401, { error: 'Incorrect email or password.' });
    }
    loginAttempts.delete(key);
    startSession(res, user);
    return json(res, 200, { ok: true, user: publicUser(user) });
  }
  if (req.method === 'POST' && name === '/api/auth/logout') {
    endSession(req, res);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && name === '/api/rooms') {
    if (!needLogin(req, res)) return;
    const code = randomCode();
    rooms.set(code, { code, url: '', playing: false, position: 0, updatedAt: Date.now(), lastActive: Date.now(), viewers: new Set() });
    persistRooms();
    return json(res, 201, { code, link: `/room/${code}` });
  }
  const match = /^\/api\/rooms\/([A-Za-z0-9]{6})(?:\/(events|state|video|control))?$/.exec(name);
  if (match) {
    if (!needLogin(req, res)) return;
    const room = roomByCode(match[1].toUpperCase());
    if (!room) return json(res, 404, { exists: false, error: 'Room not found. Create a room first.' });
    const action = match[2] || '';
    room.lastActive = Date.now();
    if (!action && req.method === 'GET') return json(res, 200, { exists: true });
    if (action === 'state' && req.method === 'GET') return json(res, 200, roomSnapshot(room));
    if (action === 'events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(': connected\n\n');
      room.viewers.add(res);
      sseSend(res, 'state', roomSnapshot(room));
      emitViewers(room);
      const timer = setInterval(() => {
        if (!currentUser(req)) { res.end(); return; }
        res.write(': keep-alive\n\n');
      }, 18000);
      req.on('close', () => {
        clearInterval(timer);
        room.viewers.delete(res);
        room.lastActive = Date.now();
        emitViewers(room);
      });
      return;
    }
    if (action === 'video' && req.method === 'POST') {
      const { url: videoURL } = await readJson(req);
      const normalizedURL = normalizeVideoURL(videoURL);
      if (!normalizedURL) return json(res, 400, { error: 'Paste a YouTube watch/Shorts link or a direct HTTPS .mp4, .webm or .ogg file URL. Links to ordinary webpages will not play.' });
      room.url = normalizedURL;
      room.playing = false;
      room.position = 0;
      room.updatedAt = Date.now();
      persistRooms();
      emitState(room);
      return json(res, 200, { ok: true });
    }
    if (action === 'control' && req.method === 'POST') {
      const { type, position } = await readJson(req);
      if (!room.url) return json(res, 400, { error: 'Load a video first.' });
      if (!['play', 'pause', 'seek'].includes(type) || typeof position !== 'number' || !Number.isFinite(position) || position < 0 || position > 86400) {
        return json(res, 400, { error: 'Invalid playback command.' });
      }
      room.position = position;
      if (type === 'play') room.playing = true;
      if (type === 'pause') room.playing = false;
      room.updatedAt = Date.now();
      persistRooms();
      emitState(room);
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: 'Unsupported request.' });
  }
  if (name.startsWith('/api/')) return json(res, 404, { error: 'API route not found.' });
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Page not found. Visit the homepage.');
}
const server = http.createServer((req, res) => {
  route(req, res).catch(err => {
    console.error('Request error:', err);
    if (!res.headersSent) json(res, err.status || 500, { error: err.status ? err.message : 'Server error. Check the terminal.' });
    else res.end();
  });
});
server.requestTimeout = 0; // SSE stays connected while viewers are watching.
let currentPort = PORT;
let attempts = 0;
server.on('error', error => {
  if (error.code === 'EADDRINUSE' && attempts < 20) {
    console.log(`Port ${currentPort} is busy. Trying ${currentPort + 1}...`);
    currentPort += 1;
    attempts += 1;
    setTimeout(() => server.listen(currentPort, '0.0.0.0'), 40);
  } else {
    console.error('Could not start server:', error.message);
    process.exitCode = 1;
  }
});
server.on('listening', () => {
  console.log('\n=============================================');
  console.log(' CosmoMirror is running!');
  console.log(` OPEN IN YOUR BROWSER: http://localhost:${currentPort}`);
  console.log(' Login and Signup are included.');
  console.log(' Press Ctrl+C to stop the server.');
  console.log('=============================================\n');
});
server.listen(currentPort, '0.0.0.0');
setInterval(() => {
  let changed = false;
  for (const [code, room] of rooms) {
    if (room.viewers.size === 0 && Date.now() - room.lastActive > ROOM_TTL) {
      rooms.delete(code); changed = true;
    }
  }
  if (changed) persistRooms();
  for (const [token, session] of sessions) if (session.expires < Date.now()) sessions.delete(token);
  for (const [key, attempt] of loginAttempts) if (attempt.expires < Date.now()) loginAttempts.delete(key);
}, 60000).unref();
