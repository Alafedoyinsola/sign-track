// Drives the live Sign Track site in Chrome and records it with the DevTools screencast
// (sharp 1920x1080 JPEG frames with timestamps). Writes frames/ and marks.json.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = createRequire(new URL('../../demo/video/', import.meta.url))('playwright');

const SITE = 'https://sign-track-production.up.railway.app';
const OUT = new URL('./frames/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const frames = [], marks = [];
const b = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, bypassCSP: true, permissions: ['clipboard-read', 'clipboard-write'] });
await ctx.addInitScript(() => {
  // A visible pointer, since screen recordings don't show the real one.
  addEventListener('DOMContentLoaded', () => {
    const c = document.createElement('div');
    c.id = '__cur';
    c.style.cssText = 'position:fixed;left:-50px;top:-50px;width:22px;height:22px;border-radius:50%;background:rgba(255,209,102,.55);border:2.5px solid #14213D;z-index:2147483647;pointer-events:none;transform:translate(-50%,-50%);transition:width .12s,height .12s,background .12s';
    document.documentElement.append(c);
    addEventListener('mousemove', e => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    addEventListener('mousedown', () => { c.style.width = c.style.height = '34px'; c.style.background = 'rgba(255,209,102,.9)'; }, true);
    addEventListener('mouseup', () => { c.style.width = c.style.height = '22px'; c.style.background = 'rgba(255,209,102,.55)'; }, true);
  });
});
const p = await ctx.newPage();
const cdp = await ctx.newCDPSession(p);
const t0 = Date.now();
cdp.on('Page.screencastFrame', async f => {
  const name = `f${String(frames.length).padStart(5, '0')}.jpg`;
  fs.writeFileSync(path.join(OUT, name), Buffer.from(f.data, 'base64'));
  frames.push({ name, t: f.metadata.timestamp });
  cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
});
const mark = name => { marks.push({ name, t: Date.now() / 1000 }); console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), name); };
const wait = ms => p.waitForTimeout(ms);
let mx = 640, my = 360;
const moveTo = async (target, ms = 650) => {
  const el = typeof target === 'string' ? p.locator(target).first() : target;
  await el.scrollIntoViewIfNeeded();
  const bx = await el.boundingBox();
  const x = bx.x + bx.width / 2, y = bx.y + bx.height / 2, steps = Math.max(8, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) { const k = i / steps, e = k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; await p.mouse.move(mx + (x - mx) * e, my + (y - my) * e); }
  mx = x; my = y;
};
const click = async (target, pause = 350) => { await moveTo(target); await wait(120); await p.mouse.down(); await wait(90); await p.mouse.up(); await wait(pause); };
const smoothScroll = async (y, ms = 700) => { await p.evaluate(([y, ms]) => new Promise(r => { const s = scrollY, d = y - s, t = performance.now(); const f = n => { const k = Math.min(1, (n - t) / ms); scrollTo(0, s + d * (k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2)); k < 1 ? requestAnimationFrame(f) : r(); }; requestAnimationFrame(f); }), [y, ms]); };
const scrollToEl = async (sel, offset = 90) => { const y = await p.evaluate(([s, o]) => document.querySelector(s).getBoundingClientRect().top + scrollY - o, [sel, offset]); await smoothScroll(Math.max(0, y)); };
const typeInto = async (label, text) => {
  const ta = p.getByLabel(label);
  await click(ta, 150);
  await p.keyboard.press('Control+A'); await wait(250);
  await p.keyboard.type(text, { delay: 45 });
};

try {
  await p.goto(SITE + '/'); await p.waitForLoadState('networkidle');
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
  await wait(800);
  mark('home');
  await wait(2500);
  await moveTo('label[for=file]', 900); await wait(1500);

  mark('upload');
  await p.setInputFiles('#file', path.resolve('Mosquito net lesson.mp4'));
  await p.waitForURL(/\/p\//, { timeout: 60000 });
  fs.writeFileSync(new URL('./project.txt', import.meta.url), p.url());
  await p.locator('.line').first().waitFor({ timeout: 60000 });
  await wait(1200);
  mark('review');
  await click(p.getByRole('button', { name: '▶ Play this line' }).first(), 3800);
  mark('fix');
  await typeInto('Line 2 words', 'Use a net that has been treated with insecticide.');
  await wait(600);
  await scrollToEl('.line[data-i="4"]', 260); await wait(400);
  await typeInto('Line 5 words', 'So mosquitoes cannot get in.');
  await p.getByText('Changes saved ✓').waitFor({ timeout: 15000 });
  await wait(1600);

  mark('settings');
  await smoothScroll(0, 600); await wait(300);
  await scrollToEl('.review .side .card', 20); await wait(400);
  await click(p.locator('label.choice', { hasText: 'Signer 2' }), 500);
  await click(p.locator('label.choice', { hasText: 'Charcoal' }), 500);
  await moveTo(p.getByText(/costs about/), 700); await wait(1600);
  await click(p.getByRole('button', { name: 'Sign it' }), 300);

  mark('signing');
  await p.locator('.player').waitFor({ timeout: 240000 });
  mark('ready');
  await wait(700);
  await smoothScroll(0, 500);
  await p.evaluate(() => { const m = document.querySelector('video.main'); m.muted = true; });
  await click('video.main', 200);               // a click on the video starts playback
  await p.evaluate(() => { const m = document.querySelector('video.main'); if (m.paused) m.play(); });
  await wait(5500);
  await click(p.locator('.transcript li', { hasText: 'So mosquitoes' }), 3500);
  await click('video.main', 1200);              // pause
  await click('video.main', 2500);              // play again

  await click(p.locator('.transcript li', { hasText: 'Use a net' }), 600);   // start again so the signer is moving
  mark('controls');
  await click(p.getByRole('button', { name: 'Side by side' }), 2600);
  await click(p.getByRole('button', { name: 'Corner' }), 900);
  await click(p.getByRole('group', { name: 'Interpreter size' }).getByRole('button', { name: 'L' }), 1800);
  await click(p.getByRole('group', { name: 'Captions' }).getByRole('button', { name: 'Off' }), 1300);
  await click(p.getByRole('group', { name: 'Captions' }).getByRole('button', { name: 'On' }), 900);
  await click(p.getByRole('button', { name: '0.75×' }), 1500);
  await click(p.getByRole('button', { name: '1×' }), 500);
  await click(p.getByRole('group', { name: 'Interpreter size' }).getByRole('button', { name: 'M' }), 600);
  await click(p.locator('.transcript li', { hasText: 'Tuck the edges' }), 300);
  await click('.fs-btn', 4200);
  await click('.fs-btn', 1200);   // the ✕ leaves full screen

  mark('share');
  await scrollToEl('.grid2 > div:nth-child(2)', 80); await wait(500);
  await click(p.getByRole('button', { name: 'Copy' }), 1300);
  await click(p.getByRole('button', { name: 'Make the MP4' }), 300);
  await p.getByText('Your MP4 is ready').waitFor({ timeout: 120000 });
  await wait(500);
  await moveTo(p.getByRole('link', { name: 'Download it' }), 700); await wait(2500);
  mark('end');
} finally {
  await cdp.send('Page.stopScreencast').catch(() => {});
  fs.writeFileSync(new URL('./marks.json', import.meta.url), JSON.stringify({ frames, marks }, null, 0));
  await b.close();
  console.log(`${frames.length} frames`);
}
