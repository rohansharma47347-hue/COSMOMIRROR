'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { mkdtempSync, cpSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const ROOT = path.resolve(__dirname, '..');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitForServer(port, child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error('Server exited early: ' + child.exitCode);
    try { const res = await fetch(`http://127.0.0.1:${port}/health`); if (res.ok) return; }
    catch { /* starting */ }
    await delay(40);
  }
  throw new Error(`Server didn't start on ${port}`);
}
async function request(base, uri, options = {}, cookie) {
  const headers = { ...(options.headers || {}) };
  if (cookie) headers.Cookie = cookie;
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + uri, { ...options, headers, redirect: 'manual' });
  const body = res.headers.get('content-type')?.includes('application/json') ? await res.json() : null;
  return { res, body, cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

test('CosmoMirror runs without dependencies and handles accounts, rooms, events, video and busy ports', { timeout: 40_000 }, async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'cosmomirror-test-'));
  cpSync(path.join(ROOT, 'server.js'), path.join(directory, 'server.js'));
  cpSync(path.join(ROOT, 'public'), path.join(directory, 'public'), { recursive: true });
  const occupied = createServer((_req, res) => res.end('other site'));
  await new Promise((resolve, reject) => occupied.listen(0, '127.0.0.1', error => error ? reject(error) : resolve()));
  const occupiedPort = occupied.address().port;
  const child = spawn(process.execPath, ['server.js'], { cwd: directory, env: { ...process.env, PORT: String(occupiedPort) }, stdio: 'pipe' });
  let logs = '';
  child.stdout.on('data', d => logs += d.toString());
  child.stderr.on('data', d => logs += d.toString());
  t.after(async () => {
    child.kill();
    await Promise.race([once(child, 'exit').catch(() => {}), delay(600)]);
    await new Promise(resolve => occupied.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  });
  // Port reservation was on 127.0.0.1; server binds on 0.0.0.0, so fallback is required.
  const port = occupiedPort + 1;
  await waitForServer(port, child);
  assert.match(logs, /Port \d+ is busy/);
  const base = `http://127.0.0.1:${port}`;

  const front = await request(base, '/');
  assert.equal(front.res.status, 200);
  const signupHTML = await request(base, '/signup');
  assert.equal(signupHTML.res.status, 200);
  assert.equal((await request(base, '/login')).res.status, 200);
  assert.equal((await request(base, '/room/ABC123')).res.status, 302);
  assert.equal((await request(base, '/api/rooms', { method: 'POST' })).res.status, 401);

  const weak = await request(base, '/api/auth/signup', { method: 'POST', body: JSON.stringify({ name: 'B', email: 'bad', password: '123' }) });
  assert.equal(weak.res.status, 400);
  const email = 'dev-' + Date.now() + '@example.com';
  const signup = await request(base, '/api/auth/signup', {
    method: 'POST', body: JSON.stringify({ name: 'Test User', email, password: 'CorrectHorse123!' })
  });
  assert.equal(signup.res.status, 201);
  assert.equal(signup.body.user.name, 'Test User');
  assert.ok(signup.cookie?.startsWith('cm_session='));
  const cookie = signup.cookie;
  assert.equal((await request(base, '/api/auth/me', {}, cookie)).body.authenticated, true);
  assert.equal((await request(base, '/api/auth/signup', { method: 'POST', body: JSON.stringify({ name: 'Else', email, password: 'CorrectHorse123!' }) })).res.status, 409);
  assert.equal((await request(base, '/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'wrongpass' }) })).res.status, 401);
  const login = await request(base, '/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'CorrectHorse123!' }) });
  assert.equal(login.res.status, 200);
  const secondCookie = login.cookie;

  const created = await request(base, '/api/rooms', { method: 'POST' }, cookie);
  assert.equal(created.res.status, 201);
  const code = created.body.code;
  assert.match(code, /^[A-Z0-9]{6}$/);
  assert.equal((await request(base, `/room/${code}`, {}, secondCookie)).res.status, 200);
  assert.equal((await request(base, `/api/rooms/${code}`, {}, secondCookie)).body.exists, true);
  assert.equal((await request(base, `/api/rooms/ZZZZZZ`, {}, secondCookie)).res.status, 404);

  // Two independent browser sessions can subscribe to live playback events.
  const abort1 = new AbortController();
  const abort2 = new AbortController();
  const stream1 = await fetch(base + `/api/rooms/${code}/events`, { headers: { Cookie: cookie }, signal: abort1.signal });
  const stream2 = await fetch(base + `/api/rooms/${code}/events`, { headers: { Cookie: secondCookie }, signal: abort2.signal });
  assert.equal(stream1.status, 200);
  assert.equal(stream2.status, 200);
  assert.match(stream2.headers.get('content-type'), /text\/event-stream/);
  // Subscriptions are held open so server broadcasts changes to both.
  const reader1 = stream1.body.getReader();
  const reader2 = stream2.body.getReader();
  const firstChunk1 = await reader1.read();
  const firstChunk2 = await reader2.read();
  assert.match(new TextDecoder().decode(firstChunk1.value), /event: state/);
  assert.match(new TextDecoder().decode(firstChunk2.value), /event: viewers/);
  // Only recognized YouTube video URLs and direct media links should be accepted.
  const videoEndpoint = `/api/rooms/${code}/video`;
  const loadLink = url => request(base, videoEndpoint, { method: 'POST', body: JSON.stringify({ url }) }, cookie);
  assert.equal((await loadLink('https://www.youtube.com/watch?v=123')).res.status, 400);
  assert.equal((await loadLink('https://www.youtube.com.evil.test/watch?v=BaW_jenozKc')).res.status, 400);
  assert.equal((await loadLink('https://streaming.example.com/title/123')).res.status, 400);
  assert.equal((await loadLink('http://media.example.com/clip.mp4')).res.status, 400);
  for (const [candidate, normalized] of [
    ['https://www.youtube.com/watch?v=BaW_jenozKc&t=15', 'https://www.youtube.com/watch?v=BaW_jenozKc'],
    ['https://youtu.be/BaW_jenozKc', 'https://www.youtube.com/watch?v=BaW_jenozKc'],
    ['https://www.youtube.com/shorts/BaW_jenozKc', 'https://www.youtube.com/watch?v=BaW_jenozKc'],
    ['https://cdn.example.com/video.mp4?token=demo', 'https://cdn.example.com/video.mp4?token=demo'],
  ]) {
    assert.equal((await loadLink(candidate)).res.status, 200);
    assert.equal((await request(base, `/api/rooms/${code}/state`, {}, cookie)).body.url, normalized);
  }
  const demo = await loadLink('/demo.webm');
  assert.equal(demo.res.status, 200);
  assert.equal((await request(base, `/api/rooms/${code}/state`, {}, secondCookie)).body.url, '/demo.webm');
  assert.equal((await request(base, `/api/rooms/${code}/control`, { method: 'POST', body: JSON.stringify({ type: 'play', position: 1.5 }) }, cookie)).res.status, 200);
  await delay(120);
  const playing = (await request(base, `/api/rooms/${code}/state`, {}, secondCookie)).body;
  assert.equal(playing.playing, true);
  assert.ok(playing.position > 1.5);
  assert.equal((await request(base, `/api/rooms/${code}/control`, { method: 'POST', body: JSON.stringify({ type: 'pause', position: 2.5 }) }, secondCookie)).res.status, 200);
  const paused = (await request(base, `/api/rooms/${code}/state`, {}, cookie)).body;
  assert.equal(paused.playing, false);
  assert.equal(paused.position, 2.5);
  assert.equal((await request(base, `/api/rooms/${code}/control`, { method: 'POST', body: JSON.stringify({ type: 'seek', position: 12.1 }) }, secondCookie)).res.status, 200);
  assert.equal((await request(base, `/api/rooms/${code}/state`, {}, cookie)).body.position, 12.1);
  const video = await fetch(base + '/demo.webm', { headers: { Range: 'bytes=0-99' } });
  assert.equal(video.status, 206);
  assert.equal((await video.arrayBuffer()).byteLength, 100);
  assert.match(video.headers.get('content-range'), /^bytes 0-99\//);
  abort1.abort(); abort2.abort();
  await reader1.cancel().catch(() => {}); await reader2.cancel().catch(() => {});

  const logout = await request(base, '/api/auth/logout', { method: 'POST' }, cookie);
  assert.equal(logout.res.status, 200);
  assert.equal((await request(base, '/api/auth/me', {}, cookie)).body.authenticated, false);
  assert.equal((await request(base, `/api/rooms/${code}/state`, {}, cookie)).res.status, 401);
});
