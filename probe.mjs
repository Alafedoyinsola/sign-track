import fs from 'node:fs';
const k = fs.readFileSync('.env','utf8').match(/^SIGN_SPEAK_API_KEY=(.*)$/m)[1].trim();
const H = { Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' };
const API = 'https://api.sign-speak.com/v1';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function job(path, body) {
  let r = await fetch(API + path, { method: 'POST', headers: H, body: JSON.stringify(body) });
  let j = await r.json(); console.log(path, r.status, j.id, j.status, j.error?.message || '');
  const t0 = Date.now();
  while (!['completed','failed','canceled'].includes(j.status)) {
    await sleep(2000);
    j = await (await fetch(`${API}${path}/${j.id}`, { headers: H })).json();
  }
  console.log(' ->', j.status, ((Date.now()-t0)/1000).toFixed(1)+'s', j.error ? JSON.stringify(j.error) : '');
  return j;
}
const data = fs.readFileSync('samples/handwash.mp4').toString('base64');
const tr = await job('/audio/transcriptions', { model: 'asr.1', input: { data, mime_type: 'video/mp4' } });
fs.writeFileSync('samples/probe-transcript.json', JSON.stringify(tr, null, 1));
console.log('text:', tr.text); console.log('segments:', JSON.stringify(tr.segments?.map(s => [s.start, s.end, s.text])), 'usage', JSON.stringify(tr.usage));
const segs = tr.segments.map(s => ({ text: s.text, start: s.start, end: s.end }));
const gen = await job('/sign/generations', { model: 'slg.3.md', input: { segments: segs }, avatar: 'v2-subject-1', background: 'solid', background_color: '#1B4332' });
fs.writeFileSync('samples/probe-generation.json', JSON.stringify({ ...gen, output: gen.output && { ...gen.output, url: '[short-lived]' } }, null, 1));
console.log('output:', gen.output?.mime_type, gen.output?.duration_sec, 'segments:', JSON.stringify(gen.segments?.map(s => [s.start, s.end, s.text])), 'usage', JSON.stringify(gen.usage));
if (gen.output?.url) { const b = Buffer.from(await (await fetch(gen.output.url)).arrayBuffer()); fs.writeFileSync('samples/probe-avatar.mp4', b); console.log('saved', b.length); }
