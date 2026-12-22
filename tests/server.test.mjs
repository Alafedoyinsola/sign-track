// Starts the real server with no API key and a throwaway data folder, then checks
// the routes that need no Sign-Speak credit.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
let child, dataDir;

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'signtrack-'));
  child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, SIGN_SPEAK_API_KEY: '' }, stdio: 'pipe' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(BASE + '/api/health')).ok) return; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('server did not start');
});
after(() => { child?.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('health reports no key and does not leak it', async () => {
  const j = await (await fetch(BASE + '/api/health')).json();
  assert.equal(j.ok, true);
  assert.equal(j.key, false);
});

test('pages carry security headers', async () => {
  const r = await fetch(BASE + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('the sample project is built and read-only', async () => {
  const p = await (await fetch(BASE + '/api/projects/sample-handwash')).json();
  assert.equal(p.stage, 'ready');
  assert.equal(p.sample, true);
  assert.equal(p.ip, undefined, 'visitor addresses are never sent to the browser');
  const r = await fetch(BASE + '/api/projects/sample-handwash/segments', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segments: [] }) });
  assert.equal(r.status, 403);
});

test('video is served in byte ranges for seeking', async () => {
  const r = await fetch(BASE + '/media/sample-handwash/avatar', { headers: { Range: 'bytes=0-99' } });
  assert.equal(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 100);
  assert.match(r.headers.get('content-range'), /^bytes 0-99\/\d+$/);
});

test('captions are served as WebVTT', async () => {
  const r = await fetch(BASE + '/api/projects/sample-handwash/captions.vtt');
  assert.match(await r.text(), /^WEBVTT/);
});

test('uploads must be video', async () => {
  const r = await fetch(BASE + '/api/projects', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hello' });
  assert.equal(r.status, 415);
});

test('files outside public/ cannot be read', async () => {
  for (const p of ['/../.env', '/%2e%2e/.env', '/..%2fserver.mjs', '/.env']) {
    const r = await fetch(BASE + p);
    assert.notEqual(r.status, 200, p);
  }
});

test('unknown projects give a friendly 404', async () => {
  const r = await fetch(BASE + '/api/projects/abcdef123456-nope');
  assert.equal(r.status, 404);
  assert.match((await r.json()).error, /7 days/);
});

test('the app routes serve the page', async () => {
  for (const p of ['/watch/sample-handwash', '/p/sample-handwash']) assert.equal((await fetch(BASE + p)).status, 200);
});
