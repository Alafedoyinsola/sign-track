// Sign Track: add a signing interpreter to any video, with Sign-Speak.
// One Node process, no npm dependencies. ffmpeg/ffprobe are used when present
// (length check and MP4 export); everything else works without them.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mergePhrases, validateSegments, toVtt, estimateCost } from './lib/segments.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
loadEnv(path.join(ROOT, '.env'));

const PORT = Number(process.env.PORT || 8080);
const API = process.env.SIGN_SPEAK_API_BASE || 'https://api.sign-speak.com/v1';
const KEY = (process.env.SIGN_SPEAK_API_KEY || '').trim();
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const MAX_SECONDS = Number(process.env.MAX_VIDEO_SECONDS || 300);   // per video
const MAX_BYTES = Number(process.env.MAX_UPLOAD_MB || 200) * 1024 * 1024;
const DAILY_SECONDS = Number(process.env.DAILY_SECONDS || 1800);    // all visitors, per day
const PER_IP_PER_DAY = Number(process.env.PER_IP_PER_DAY || 6);          // new videos per visitor per day
const SIGNS_PER_IP_PER_DAY = Number(process.env.SIGNS_PER_IP_PER_DAY || 10); // signing runs per visitor per day
const ASR_MODEL = 'asr.1';
const SLG_MODEL = process.env.SLG_MODEL || 'slg.3.md';
const AVATARS = ['v2-subject-1', 'v2-subject-2', 'v2-subject-3', 'default-female', 'default-male'];
const SOLID_OK = new Set(['v2-subject-1', 'v2-subject-2', 'v2-subject-3']);

fs.mkdirSync(path.join(DATA, 'projects'), { recursive: true });
const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
const HAS_FFPROBE = spawnSync('ffprobe', ['-version']).status === 0;

// ---------- small helpers ----------
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Date.now();
const today = () => new Date().toISOString().slice(0, 10);
const projDir = id => path.join(DATA, 'projects', id);
const validId = id => /^[a-z0-9-]{6,40}$/.test(id);

function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, { 'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
const fail = (res, code, message, extra = {}) => send(res, code, { error: message, ...extra });

async function readJson(req, limit = 2 * 1024 * 1024) {
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > limit) throw Object.assign(new Error('Request too large.'), { status: 413 }); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('That was not valid JSON.'), { status: 400 }); }
}

// ---------- projects on disk ----------
const projects = new Map();
function save(p) {
  p.updatedAt = now();
  fs.writeFileSync(path.join(projDir(p.id), 'project.json'), JSON.stringify(p, null, 1));
}
function load(id) {
  if (projects.has(id)) return projects.get(id);
  const f = path.join(projDir(id), 'project.json');
  if (!fs.existsSync(f)) return null;
  let p; try { p = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }   // a damaged file must not take the site down
  projects.set(id, p); return p;
}
function publicView(p) {
  const { ip, ...rest } = p;
  return { ...rest, limits: { maxSeconds: MAX_SECONDS }, canExport: HAS_FFMPEG };
}

// ---------- spending guard (protects the shared API credit) ----------
const usageFile = path.join(DATA, 'usage.json');
let usage = {}; try { usage = JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch {}
function usageToday() { if (usage.day !== today()) usage = { day: today(), seconds: 0, ips: {}, signs: {} }; usage.signs ||= {}; return usage; }
function canSpend(ip, seconds) {
  const u = usageToday();
  if ((u.ips[ip] || 0) >= PER_IP_PER_DAY) return `This site lets each visitor process ${PER_IP_PER_DAY} videos a day. Try the sample, or come back tomorrow.`;
  if (u.seconds + seconds > DAILY_SECONDS) return 'Today\'s shared processing allowance on this demo is used up. The sample still works, and it resets at midnight UTC.';
  return null;
}
function canSign(ip, seconds) {
  const u = usageToday();
  if ((u.signs[ip] || 0) >= SIGNS_PER_IP_PER_DAY) return `This site lets each visitor sign ${SIGNS_PER_IP_PER_DAY} times a day. Come back tomorrow, or watch the sample.`;
  return canSpend('', seconds);
}
function recordSpend(ip, seconds, countVideo, countSign) {
  const u = usageToday(); u.seconds += seconds;
  if (countVideo) u.ips[ip] = (u.ips[ip] || 0) + 1;
  if (countSign) u.signs[ip] = (u.signs[ip] || 0) + 1;
  fs.writeFileSync(usageFile, JSON.stringify(u));
}

// ---------- Sign-Speak API ----------
async function ss(method, p, body, extraHeaders = {}) {
  if (!KEY) throw Object.assign(new Error('The server has no Sign-Speak API key set.'), { status: 500 });
  const r = await fetch(API + p, {
    method,
    headers: { Authorization: 'Bearer ' + KEY, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
  if (!r.ok) {
    const msg = j?.error?.message || `Sign-Speak returned HTTP ${r.status}.`;
    throw Object.assign(new Error(msg), { status: r.status === 402 ? 402 : 502, code: j?.error?.code });
  }
  return j;
}
async function waitFor(kind, id, onTick) {
  for (let i = 0; i < 900; i++) {
    const j = await ss('GET', `/${kind}/${id}`);
    onTick?.(j);
    if (['completed', 'failed', 'canceled'].includes(j.status)) return j;
    await sleep(i < 10 ? 1500 : 3000);
  }
  throw new Error('Sign-Speak took too long to answer.');
}
// Media input: inline for small files, otherwise upload once with /files.
async function mediaInput(file, mime) {
  const size = fs.statSync(file).size;
  if (size <= 70 * 1024 * 1024) return { data: fs.readFileSync(file).toString('base64'), mime_type: mime };
  const fd = new FormData();
  fd.append('purpose', 'input');
  fd.append('file', new Blob([fs.readFileSync(file)], { type: mime }), path.basename(file));
  let f = await ss('POST', '/files', fd);
  for (let i = 0; f.status === 'processing' && i < 200; i++) { await sleep(2000); f = await ss('GET', `/files/${f.id}`); }
  if (f.status !== 'ready') throw new Error(f.error?.message || 'Sign-Speak could not read that file.');
  return { file_id: f.id };
}

// ---------- pipeline steps ----------
async function runTranscription(p) {
  try {
    p.stage = 'transcribing'; p.error = null; save(p);
    const input = await mediaInput(path.join(projDir(p.id), p.original.file), p.original.mime);
    const job = await ss('POST', '/audio/transcriptions', { model: ASR_MODEL, input, language: 'en', metadata: { app: 'sign-track', project: p.id } }, { 'Idempotency-Key': `tr-${p.id}-${p.attempt || 0}` });
    p.transcription = { id: job.id, status: job.status }; save(p);
    const done = await waitFor('audio/transcriptions', job.id, j => { if (j.status !== p.transcription.status) { p.transcription.status = j.status; save(p); } });
    if (done.status !== 'completed') throw new Error(done.error?.message || `Transcription ${done.status}.`);
    const seconds = done.usage?.input_seconds || 0;
    recordSpend(p.ip, seconds, false);
    p.transcription = { id: done.id, status: 'completed', text: done.text, rawSegments: (done.segments || []).map(s => ({ start: s.start, end: s.end, text: s.text })), seconds };
    if (!p.duration) p.duration = seconds;
    p.segments = mergePhrases(p.transcription.rawSegments);
    p.stage = p.segments.length ? 'review' : 'nospeech';
    save(p);
  } catch (e) { p.stage = 'error'; p.error = friendly(e); save(p); }
}

async function runGeneration(p, opts) {
  try {
    p.stage = 'signing'; p.error = null;
    p.signing = { status: 'queued', avatar: opts.avatar, background: opts.background, startedAt: now() }; save(p);
    const body = { model: SLG_MODEL, input: { segments: p.segments.map(s => ({ text: s.text, start: s.start, end: s.end })) }, avatar: opts.avatar, metadata: { app: 'sign-track', project: p.id } };
    if (SOLID_OK.has(opts.avatar)) { body.background = 'solid'; body.background_color = opts.background; }
    const job = await ss('POST', '/sign/generations', body, { 'Idempotency-Key': `gen-${p.id}-${p.signVersion}` });
    p.signing.id = job.id; save(p);
    const done = await waitFor('sign/generations', job.id, j => { if (j.status !== p.signing.status) { p.signing.status = j.status; save(p); } });
    if (done.status !== 'completed') throw new Error(done.error?.message || `Signing ${done.status}.`);
    const out = path.join(projDir(p.id), `avatar-${p.signVersion}.mp4`);
    const r = await fetch(done.output.url);
    if (!r.ok) throw new Error('Could not download the signing video.');
    fs.writeFileSync(out, Buffer.from(await r.arrayBuffer()));
    recordSpend(p.ip, (done.usage?.input_seconds || 0) - (opts.reserved || 0), false);
    p.signing = { ...p.signing, status: 'completed', id: done.id, file: path.basename(out), duration: done.output.duration_sec, seconds: done.usage?.input_seconds, signedSegments: (done.segments || []).map(s => ({ start: s.start, end: s.end, text: s.text })), finishedAt: now() };
    p.export = null;
    p.stage = 'ready'; save(p);
  } catch (e) { if (opts.reserved) recordSpend(p.ip, -opts.reserved, false); p.stage = 'error'; p.error = friendly(e); save(p); }
}

let exportQueue = Promise.resolve();   // one ffmpeg at a time keeps a small server responsive
function runExport(p, opts) {
  return new Promise(resolve => {
    const dir = projDir(p.id);
    const out = path.join(dir, `sign-track-${p.signVersion}.mp4`);
    const assFile = path.join(dir, 'captions.ass');
    const scale = { small: 0.28, medium: 0.36, large: 0.46 }[opts.size] || 0.36;
    const corner = { 'bottom-right': ['main_w-overlay_w-24', 'main_h-overlay_h-24'], 'bottom-left': ['24', 'main_h-overlay_h-24'], 'top-right': ['main_w-overlay_w-24', '24'], 'top-left': ['24', '24'] }[opts.position] || ['main_w-overlay_w-24', 'main_h-overlay_h-24'];
    // Scale the main video to 1280 wide, the interpreter to a share of its height, add a thin border, overlay, optional burned captions.
    const dims = videoSize(path.join(dir, p.original.file)) || { w: 1280, h: 720 };
    const mainH = Math.round(1280 * dims.h / dims.w / 2) * 2;
    const avH = Math.round(mainH * scale / 2) * 2;
    let filter = `[0:v]scale=1280:${mainH},setsar=1[m];[1:v]scale=-2:${avH},pad=iw+8:ih+8:4:4:white[a];[m][a]overlay=${corner[0]}:${corner[1]}:eof_action=pass`;
    // Burned captions as a native ASS file in 1280-wide pixels, kept clear of a bottom-corner interpreter.
    if (opts.captions) {
      const ivW = Math.round(avH * 628 / 512) + 8 + 24 + 20;
      const ml = opts.position === 'bottom-left' ? ivW : 40, mr = opts.position === 'bottom-right' ? ivW : 40;
      fs.writeFileSync(assFile, toAss(p.segments, { width: 1280, height: mainH, ml, mr }));
      filter += `,subtitles='${assFile.replace(/\\/g, '/').replace(/:/g, '\\:')}'`;
    }
    filter += '[v]';
    const args = ['-y', '-loglevel', 'error', '-i', path.join(dir, p.original.file), '-i', path.join(dir, p.signing.file), '-filter_complex', filter, '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out];
    p.export = { status: 'running', startedAt: now(), opts }; save(p);
    const ff = spawn('ffmpeg', args); let err = '';
    ff.stderr.on('data', d => { err += d; if (err.length > 20000) err = err.slice(-4000); });
    ff.on('error', e => { p.export = { status: 'failed', error: 'The export could not start: ' + e.message, opts }; save(p); resolve(); });
    ff.on('close', code => {
      if (code === 0) p.export = { status: 'completed', file: path.basename(out), opts, finishedAt: now() };
      else { console.error('export failed', p.id, err.slice(-1000)); p.export = { status: 'failed', error: 'The MP4 could not be made. Please try again.', opts }; }
      save(p); resolve();
    });
  });
}
function toAss(segs, { width, height, ml, mr }) {
  const t = x => { const cs = Math.round(x * 100); const h = Math.floor(cs / 360000), m = Math.floor(cs / 6000) % 60, sec = Math.floor(cs / 100) % 60, c = cs % 100; return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(c).padStart(2, '0')}`; };
  const clean = s => s.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Segoe UI,${Math.round(height * 0.055)},&H00FFFFFF,&H00FFFFFF,&H1A000000,&H1A000000,-1,0,0,0,100,100,0,0,3,8,0,2,${ml},${mr},${Math.round(height * 0.05)},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n` +
    segs.map(s => `Dialogue: 0,${t(s.start)},${t(s.end)},Default,,0,0,0,,${clean(s.text)}`).join('\n') + '\n';
}

function friendly(e) {
  if (e.status === 402) return 'The Sign-Speak account behind this site is out of credit.';
  if (e.code === 'quota_exceeded') return 'The Sign-Speak quota for this site is used up for now.';
  return e.message || 'Something went wrong.';
}
function videoSize(file) {
  if (!HAS_FFPROBE) return null;
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  const [w, h] = r.stdout.trim().split(',').map(Number);
  return w && h ? { w, h } : null;
}
function probeDuration(file) {
  if (!HAS_FFPROBE) return null;
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', file], { encoding: 'utf8' });
  try { const j = JSON.parse(r.stdout); return { duration: Number(j.format?.duration) || null, hasAudio: (j.streams || []).some(s => s.codec_type === 'audio'), hasVideo: (j.streams || []).some(s => s.codec_type === 'video') }; } catch { return null; }
}

// ---------- the bundled sample (pre-made, costs nothing to view) ----------
function ensureSample() {
  const id = 'sample-handwash';
  const src = path.join(ROOT, 'samples');
  const need = ['handwash.mp4', 'probe-transcript.json', 'probe-generation.json', 'probe-avatar.mp4'];
  if (!need.every(f => fs.existsSync(path.join(src, f)))) return;
  if (fs.existsSync(path.join(projDir(id), 'project.json'))) return;
  fs.mkdirSync(projDir(id), { recursive: true });
  fs.copyFileSync(path.join(src, 'handwash.mp4'), path.join(projDir(id), 'original.mp4'));
  fs.copyFileSync(path.join(src, 'probe-avatar.mp4'), path.join(projDir(id), 'avatar-1.mp4'));
  const tr = JSON.parse(fs.readFileSync(path.join(src, 'probe-transcript.json'), 'utf8'));
  const gen = JSON.parse(fs.readFileSync(path.join(src, 'probe-generation.json'), 'utf8'));
  const raw = tr.segments.map(s => ({ start: s.start, end: s.end, text: s.text }));
  const p = {
    id, sample: true, title: 'How to wash your hands (sample lesson)', createdAt: now(), ip: 'sample', attempt: 0, signVersion: 1,
    original: { file: 'original.mp4', mime: 'video/mp4', name: 'handwash.mp4', bytes: fs.statSync(path.join(src, 'handwash.mp4')).size },
    duration: tr.usage?.input_seconds, transcription: { id: tr.id, status: 'completed', text: tr.text, rawSegments: raw, seconds: tr.usage?.input_seconds },
    segments: gen.segments.map(s => ({ start: s.start, end: s.end, text: s.text })),
    signing: { status: 'completed', id: gen.id, avatar: gen.avatar, background: gen.background_color, file: 'avatar-1.mp4', duration: gen.output?.duration_sec, seconds: gen.usage?.input_seconds, signedSegments: gen.segments.map(s => ({ start: s.start, end: s.end, text: s.text })) },
    stage: 'ready',
  };
  save(p);
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function serveFile(req, res, file, type, extra = {}) {
  let st; try { st = fs.statSync(file); } catch { return fail(res, 404, 'Not found.'); }
  const range = req.headers.range;
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache', ...extra };
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    let start = m && m[1] ? Number(m[1]) : 0, end = m && m[2] ? Number(m[2]) : st.size - 1;
    if (!m[1] && m[2]) { start = st.size - Number(m[2]); end = st.size - 1; }
    if (start >= st.size || end >= st.size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  fs.createReadStream(file).pipe(res);
}
// Behind Railway's proxy the visitor can send their own X-Forwarded-For; the proxy appends the real address last
// and also sets X-Real-IP. Never trust the first entry.
const clientIp = req => String(req.headers['x-real-ip'] || '').trim() || (req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress || 'unknown';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  try {
    // health
    if (url.pathname === '/api/health') return send(res, 200, { ok: true, key: !!KEY, ffmpeg: HAS_FFMPEG, maxSeconds: MAX_SECONDS });
    if (url.pathname === '/api/config') return send(res, 200, { maxSeconds: MAX_SECONDS, maxUploadMb: MAX_BYTES / 1048576, avatars: AVATARS, solidAvatars: [...SOLID_OK], canExport: HAS_FFMPEG, sample: 'sample-handwash', rates: { transcribePerMin: 0.01, signPerMin: 0.40 } });

    // upload: raw body, so no multipart parser is needed
    if (req.method === 'POST' && url.pathname === '/api/projects') {
      const ip = clientIp(req);
      const why = canSpend(ip, 0); if (why) return fail(res, 429, why);
      const declared = Number(req.headers['content-length'] || 0);
      if (declared > MAX_BYTES) return fail(res, 413, `Videos up to ${MAX_BYTES / 1048576} MB, please.`);
      const mime = String(req.headers['content-type'] || '');
      if (!/^video\//.test(mime)) return fail(res, 415, 'Please choose a video file (MP4, MOV or WebM).');
      const id = crypto.randomBytes(6).toString('hex') + '-' + Date.now().toString(36);
      fs.mkdirSync(projDir(id), { recursive: true });
      const ext = mime.includes('quicktime') ? '.mov' : mime.includes('webm') ? '.webm' : mime.startsWith('audio/') ? '.m4a' : '.mp4';
      const file = path.join(projDir(id), 'original' + ext);
      let n = 0; const ws = fs.createWriteStream(file);
      try {
        for await (const c of req) {
          n += c.length; if (n > MAX_BYTES) throw Object.assign(new Error(`Videos up to ${MAX_BYTES / 1048576} MB, please.`), { status: 413 });
          if (!ws.write(c)) await new Promise(r => ws.once('drain', r));   // don't hold a big upload in memory
        }
      } catch (e) { ws.destroy(); fs.rmSync(projDir(id), { recursive: true, force: true }); throw e; }
      await new Promise(r => ws.end(r));
      const info = probeDuration(file);
      if (info && !info.hasVideo) { fs.rmSync(projDir(id), { recursive: true, force: true }); return fail(res, 422, 'That file has no picture. Please choose a video.'); }
      if (info && !info.hasAudio) { fs.rmSync(projDir(id), { recursive: true, force: true }); return fail(res, 422, 'That video has no sound track, so there is nothing to interpret.'); }
      if (info?.duration && info.duration > MAX_SECONDS + 1) { fs.rmSync(projDir(id), { recursive: true, force: true }); return fail(res, 422, `On this demo, videos can be up to ${Math.round(MAX_SECONDS / 60)} minutes. This one is ${Math.ceil(info.duration / 60)} minutes.`); }
      const est = info?.duration || 60;
      const why2 = canSpend(ip, est); if (why2) { fs.rmSync(projDir(id), { recursive: true, force: true }); return fail(res, 429, why2); }
      recordSpend(ip, 0, true);
      const name = decodeURIComponent(String(req.headers['x-file-name'] || 'video')).slice(0, 120);
      const p = { id, title: name.replace(/\.[a-z0-9]+$/i, '') || 'My video', createdAt: now(), ip, attempt: 0, signVersion: 0, original: { file: path.basename(file), mime, name, bytes: n }, duration: info?.duration || null, stage: 'uploaded' };
      projects.set(id, p); save(p);
      runTranscription(p);
      return send(res, 201, publicView(p));
    }

    if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
      const id = parts[2]; if (!validId(id)) return fail(res, 404, 'Not found.');
      const p = load(id); if (!p) return fail(res, 404, 'That project was not found. Projects are kept for 7 days.');
      const action = parts[3];
      if (req.method === 'GET' && !action) return send(res, 200, publicView(p));
      if (req.method === 'GET' && action === 'captions.vtt') return send(res, 200, toVtt(p.segments || []), { 'Content-Type': 'text/vtt; charset=utf-8' });
      if (p.sample && req.method !== 'GET' && action !== 'export') return fail(res, 403, 'The sample is read-only. Upload your own video to edit and sign it.');
      if (req.method === 'POST' && action === 'retry') {
        if (p.stage !== 'error') return fail(res, 409, 'Nothing to retry.');
        const why = canSpend(clientIp(req), p.duration || 60); if (why) return fail(res, 429, why);
        p.attempt = (p.attempt || 0) + 1;
        if (!p.transcription || p.transcription.status !== 'completed') runTranscription(p); else { p.stage = 'review'; save(p); }
        return send(res, 202, publicView(p));
      }
      if (req.method === 'PUT' && action === 'segments') {
        if (['transcribing', 'signing'].includes(p.stage)) return fail(res, 409, 'Please wait for the current step to finish.');
        const body = await readJson(req);
        const problem = validateSegments(body.segments, p.duration);
        if (problem) return fail(res, 422, problem);
        p.segments = body.segments.map(s => ({ start: +(+s.start).toFixed(3), end: +(+s.end).toFixed(3), text: String(s.text).trim() }));
        if (body.title) p.title = String(body.title).slice(0, 120);
        if (p.stage === 'ready') p.stage = 'review';   // edits need a new signing pass
        save(p); return send(res, 200, publicView(p));
      }
      if (req.method === 'POST' && action === 'sign') {
        if (!['review', 'ready', 'error'].includes(p.stage) || !p.segments?.length) return fail(res, 409, 'The transcript is not ready to sign yet.');
        const body = await readJson(req);
        const avatar = AVATARS.includes(body.avatar) ? body.avatar : 'v2-subject-1';
        const background = /^#[0-9a-fA-F]{6}$/.test(body.background || '') ? body.background : '#1F2937';
        const est = Math.max(...p.segments.map(s => s.end));
        const ip = clientIp(req);
        const why = canSign(ip, est); if (why) return fail(res, 429, why);
        recordSpend(ip, est, false, true);   // reserve now; corrected when Sign-Speak reports the real seconds
        p.signVersion = (p.signVersion || 0) + 1;
        runGeneration(p, { avatar, background, reserved: est });
        return send(res, 202, publicView(p));
      }
      if (req.method === 'POST' && action === 'export') {
        if (!HAS_FFMPEG) return fail(res, 501, 'Export needs ffmpeg on the server.');
        if (p.stage !== 'ready' || !p.signing?.file) return fail(res, 409, 'Sign the video first.');
        if (p.export?.status === 'running') return send(res, 202, publicView(p));
        const body = await readJson(req);
        const opts = {
          position: ['bottom-right', 'bottom-left', 'top-right', 'top-left'].includes(body.position) ? body.position : 'bottom-right',
          size: ['small', 'medium', 'large'].includes(body.size) ? body.size : 'medium',
          captions: !!body.captions,
        };
        if (p.export?.status === 'completed' && JSON.stringify(p.export.opts) === JSON.stringify(opts) && fs.existsSync(path.join(projDir(p.id), p.export.file))) return send(res, 200, publicView(p));
        p.export = { status: 'running', queuedAt: now(), opts }; save(p);
        exportQueue = exportQueue.then(() => runExport(p, opts));
        return send(res, 202, publicView(p));
      }
      return fail(res, 405, 'Not allowed.');
    }

    // media
    if (parts[0] === 'media' && parts[1] && validId(parts[1])) {
      const p = load(parts[1]); if (!p) return fail(res, 404, 'Not found.');
      const dir = projDir(p.id);
      if (parts[2] === 'original') return serveFile(req, res, path.join(dir, p.original.file), p.original.mime);
      if (parts[2] === 'avatar' && p.signing?.file) return serveFile(req, res, path.join(dir, p.signing.file), 'video/mp4');
      if (parts[2] === 'export' && p.export?.file) return serveFile(req, res, path.join(dir, p.export.file), 'video/mp4', { 'Content-Disposition': `attachment; filename="${(p.title || 'video').replace(/[^\w\- ]+/g, '').slice(0, 60) || 'video'} - with ASL.mp4"` });
      return fail(res, 404, 'Not found.');
    }

    // static
    if (url.pathname === '/lib/segments.mjs') return serveFile(req, res, path.join(ROOT, 'lib', 'segments.mjs'), MIME['.mjs']);
    let rel = url.pathname === '/' || url.pathname.startsWith('/watch/') || url.pathname.startsWith('/p/') ? '/index.html' : url.pathname;
    const file = path.join(ROOT, 'public', path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(path.join(ROOT, 'public'))) return fail(res, 404, 'Not found.');
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return serveFile(req, res, file, MIME[path.extname(file)] || 'application/octet-stream');
    return fail(res, 404, 'Not found.');
  } catch (e) {
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : 'Something went wrong on the server.');
    if (!e.status) console.error(e);
  }
});

// Remove projects older than 7 days (the sample stays).
function sweep() {
  const cutoff = now() - 7 * 86400e3;
  for (const id of fs.readdirSync(path.join(DATA, 'projects'))) {
    if (id === 'sample-handwash') continue;
    const f = path.join(projDir(id), 'project.json');
    try { const st = fs.statSync(f); if (st.mtimeMs < cutoff) { fs.rmSync(projDir(id), { recursive: true, force: true }); projects.delete(id); } } catch {}
  }
}

// Resume jobs that were running when the server stopped.
function resume() {
  for (const id of fs.readdirSync(path.join(DATA, 'projects'))) {
    const p = load(id); if (!p) continue;
    if (p.stage === 'transcribing' || p.stage === 'uploaded') runTranscription(p);
    else if (p.stage === 'signing' && p.signing) runGeneration(p, { avatar: p.signing.avatar, background: p.signing.background });
    else if (p.export?.status === 'running') { p.export = null; save(p); }
  }
}

ensureSample(); sweep(); resume();
setInterval(sweep, 6 * 3600e3).unref();
server.listen(PORT, () => console.log(`Sign Track on http://localhost:${PORT}  (key: ${KEY ? 'set' : 'MISSING'}, ffmpeg: ${HAS_FFMPEG ? 'yes' : 'no'})`));
export { server };
