import { fmtTime, parseTime, validateSegments, estimateCost, activeIndex } from '/lib/segments.mjs';

const view = document.getElementById('view');
const statusEl = document.getElementById('status');
let config = { maxSeconds: 300, maxUploadMb: 200, canExport: false, avatars: [], solidAvatars: [] };
let pollTimer = null;
let cleanup = [];

const AVATAR_NAMES = { 'v2-subject-1': 'Signer 1', 'v2-subject-2': 'Signer 2', 'v2-subject-3': 'Signer 3', 'default-female': 'Signer 4', 'default-male': 'Signer 5' };
const BACKGROUNDS = [['#1F2937', 'Charcoal'], ['#1B4332', 'Forest'], ['#1E3A8A', 'Navy'], ['#FFFFFF', 'White']];

const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
const say = msg => { statusEl.textContent = ''; setTimeout(() => { statusEl.textContent = msg; }, 30); };
const money = n => n < 0.01 ? 'under $0.01' : '$' + n.toFixed(2);

async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}

function go(path) { history.pushState(null, '', path); route(); }
window.addEventListener('popstate', route);
document.addEventListener('click', e => {
  const a = e.target.closest('a[href^="/"]');
  if (a && !a.hasAttribute('download') && !e.metaKey && !e.ctrlKey && a.target !== '_blank') { e.preventDefault(); go(a.getAttribute('href')); }
});

function reset() { clearTimeout(pollTimer); cleanup.forEach(f => f()); cleanup = []; view.replaceChildren(); }

let firstRoute = true;
async function route() {
  reset();
  const p = location.pathname;
  let m;
  if ((m = p.match(/^\/p\/([a-z0-9-]+)/))) await projectPage(m[1]);
  else if ((m = p.match(/^\/watch\/([a-z0-9-]+)/))) await watchPage(m[1]);
  else homePage();
  // After moving between pages, put keyboard and screen-reader focus at the top of the new page.
  if (!firstRoute) { window.scrollTo(0, 0); document.getElementById('main').focus({ preventScroll: true }); }
  firstRoute = false;
  if (location.hash === '#how') document.getElementById('how')?.scrollIntoView();
}

// ---------------- home ----------------
function homePage() {
  document.title = 'Sign Track: add an ASL interpreter to any video';
  const file = h('input', { type: 'file', id: 'file', accept: 'video/mp4,video/quicktime,video/webm,video/*' });
  const msg = h('div', { 'aria-live': 'polite' });
  const drop = h('div', { class: 'drop' },
    h('p', {}, h('strong', {}, 'Add an interpreter to your video')),
    h('p', { class: 'muted small' }, `MP4, MOV or WebM with speech in English, up to ${Math.round(config.maxSeconds / 60)} minutes and ${config.maxUploadMb} MB.`),
    file, h('label', { for: 'file', class: 'btn sun' }, 'Choose a video'),
    h('p', { class: 'muted small', style: 'margin-top:10px' }, 'or drop it here'),
    msg);
  const start = async f => {
    if (!f) return;
    if (!f.type.startsWith('video/')) { msg.replaceChildren(h('p', { class: 'notice error' }, 'Please choose a video file.')); return; }
    if (f.size > config.maxUploadMb * 1048576) { msg.replaceChildren(h('p', { class: 'notice error' }, `That file is ${(f.size / 1048576).toFixed(0)} MB. The limit here is ${config.maxUploadMb} MB.`)); return; }
    const dur = await videoDuration(f).catch(() => null);
    if (dur && dur > config.maxSeconds + 1) { msg.replaceChildren(h('p', { class: 'notice error' }, `That video is ${fmtTime(dur, false)} long. On this demo the limit is ${Math.round(config.maxSeconds / 60)} minutes.`)); return; }
    const bar = h('progress', { max: 100, value: 0, 'aria-label': 'Upload progress', style: 'width:100%;height:14px' });
    msg.replaceChildren(h('p', {}, `Uploading ${f.name}…`), bar);
    say('Uploading your video.');
    try {
      const p = await upload(f, pct => { bar.value = pct; });
      go(`/p/${p.id}`);
    } catch (e) { msg.replaceChildren(h('p', { class: 'notice error', role: 'alert' }, e.message)); }
  };
  file.addEventListener('change', () => start(file.files[0]));
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); start(e.dataTransfer.files[0]); });

  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;   // no moving preview for people who ask for less motion
  const mainV = h('video', { src: '/media/sample-handwash/original#t=6', muted: true, autoplay: !still, loop: true, playsinline: true, preload: 'metadata', 'aria-hidden': 'true', tabindex: '-1' });
  const pipV = h('video', { src: '/media/sample-handwash/avatar#t=6', muted: true, autoplay: !still, loop: true, playsinline: true, preload: 'metadata', 'aria-hidden': 'true', tabindex: '-1' });
  const sync = () => { if (Math.abs(pipV.currentTime - mainV.currentTime) > 0.25) pipV.currentTime = mainV.currentTime; };
  const t = setInterval(sync, 500); cleanup.push(() => clearInterval(t));

  view.append(
    h('section', { class: 'hero' },
      h('div', {},
        h('h1', {}, 'Add a sign language interpreter to any video'),
        h('p', { class: 'lead' }, 'Captions ask Deaf viewers to read fast in a second language. Sign Track turns the speech in your video into a signing ASL interpreter, in sync, in about a minute.'),
        h('div', { class: 'row' },
          h('a', { class: 'btn', href: '/watch/sample-handwash' }, 'Watch the sample'),
          h('a', { class: 'btn secondary', href: '/p/sample-handwash' }, 'See how it was made')),
        drop),
      h('div', { class: 'demo', role: 'img', 'aria-label': 'A lesson video with a signing interpreter in the corner' }, mainV, h('div', { class: 'pip' }, pipV))),
    h('section', { class: 'why', 'aria-label': 'Why it matters' },
      h('div', {}, h('strong', {}, 'ASL is its own language. '), 'It has its own grammar. For many Deaf people, English is a second language, and captions move fast.'),
      h('div', {}, h('strong', {}, 'Most videos have no interpreter. '), 'Lessons, health information and public notices rarely do, because a human interpreter costs more than most makers can pay.'),
      h('div', {}, h('strong', {}, 'You stay in control. '), 'You check every line before anything is signed, so a wrong word is fixed before it reaches a viewer.')),
    h('section', { id: 'how', 'aria-labelledby': 'how-h' },
      h('h2', { id: 'how-h' }, 'How it works'),
      h('ol', { class: 'steps' },
        h('li', {}, h('strong', {}, 'Upload. '), 'Sign-Speak transcribes the speech, with times for every phrase.'),
        h('li', {}, h('strong', {}, 'Check the words. '), 'Read each line while the video plays it. Fix names and numbers, join or split lines.'),
        h('li', {}, h('strong', {}, 'Sign. '), 'Sign-Speak\'s avatar signs every line at the moment it is spoken.'),
        h('li', {}, h('strong', {}, 'Watch and share. '), 'Move and resize the interpreter, share a link, or download an MP4 with the interpreter built in.'))));
}

function videoDuration(file) {
  return new Promise((res, rej) => {
    const v = document.createElement('video'); v.preload = 'metadata';
    v.onloadedmetadata = () => { res(v.duration); URL.revokeObjectURL(v.src); };
    v.onerror = () => rej(new Error('unreadable'));
    v.src = URL.createObjectURL(file);
  });
}
function upload(file, onPct) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/projects');
    x.setRequestHeader('Content-Type', file.type || 'video/mp4');
    x.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    x.upload.onprogress = e => e.lengthComputable && onPct(Math.round(e.loaded / e.total * 100));
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch {} x.status < 300 ? resolve(j) : reject(new Error(j.error || `Upload failed (${x.status}).`)); };
    x.onerror = () => reject(new Error('The upload failed. Check your connection and try again.'));
    x.send(file);
  });
}

// ---------------- project ----------------
const STAGES = [['upload', 'Upload'], ['words', 'Check the words'], ['sign', 'Sign'], ['watch', 'Watch and share']];
function stepper(stage) {
  const at = { uploaded: 1, transcribing: 1, review: 1, nospeech: 1, signing: 2, ready: 3, error: -1 }[stage] ?? 0;
  return h('ol', { class: 'stepper', 'aria-label': 'Progress' }, STAGES.map(([k, label], i) =>
    h('li', { class: i < at ? 'done' : i === at ? 'now' : '', 'aria-current': i === at ? 'step' : null }, label, h('span', {}, i < at ? 'Done' : i === at ? 'Now' : ''))));
}

async function projectPage(id) {
  let p;
  try { p = await api(`/api/projects/${id}`); } catch (e) { view.append(h('p', { class: 'notice error' }, e.message), h('p', {}, h('a', { href: '/' }, 'Start again'))); return; }
  document.title = `${p.title} · Sign Track`;
  const header = h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:12px' },
    h('h1', { style: 'font-size:1.6rem;margin:0' }, p.title),
    p.sample ? h('span', { class: 'notice small' }, 'Sample project: read-only') : null);
  const body = h('div');
  view.append(header, stepper(p.stage), body);
  let lastStage = null;

  const render = async () => {
    try { p = await api(`/api/projects/${id}`); } catch (e) { body.replaceChildren(h('p', { class: 'notice error' }, e.message)); return; }
    if (p.stage !== lastStage) {
      view.querySelector('.stepper').replaceWith(stepper(p.stage));
      cleanup.forEach(f => f()); cleanup = [];
      lastStage = p.stage;
      if (p.stage === 'uploaded' || p.stage === 'transcribing') body.replaceChildren(busy('Listening to your video', 'Sign-Speak is turning the speech into text with times for each phrase. Short videos take a few seconds.'));
      else if (p.stage === 'signing') body.replaceChildren(busy('Signing every line', 'Sign-Speak\'s avatar is signing your transcript in time with the video. This takes about a minute for each 20 seconds of speech.', p.signing?.startedAt));
      else if (p.stage === 'review') body.replaceChildren(reviewView(p, () => render()));
      else if (p.stage === 'ready') body.replaceChildren(readyView(p, () => render()));
      else if (p.stage === 'nospeech') body.replaceChildren(h('div', { class: 'notice' }, h('p', {}, 'No speech was found in this video, so there is nothing to sign.'), h('a', { class: 'btn secondary small', href: '/' }, 'Try another video')));
      else if (p.stage === 'error') body.replaceChildren(h('div', { class: 'notice error', role: 'alert' }, h('p', {}, p.error || 'Something went wrong.'),
        p.sample ? null : h('button', { class: 'btn small', onclick: async () => { await api(`/api/projects/${id}/retry`, { method: 'POST' }); lastStage = null; render(); } }, 'Try again')));
      say({ transcribing: 'Transcribing.', review: 'Transcript ready. Check each line.', signing: 'Signing started.', ready: 'The interpreter is ready.', error: 'Something went wrong.' }[p.stage] || '');
    }
    if (['uploaded', 'transcribing', 'signing'].includes(p.stage)) pollTimer = setTimeout(render, 2000);
  };
  render();
}

function busy(title, text, since) {
  const el = h('div', { class: 'card busy' }, h('div', { class: 'spinner', 'aria-hidden': 'true' }), h('div', {}, h('h2', {}, title), h('p', { class: 'muted' }, text), since ? h('p', { class: 'small muted elapsed' }) : null));
  if (since) { const tick = () => { const e = el.querySelector('.elapsed'); if (e) e.textContent = `Working for ${fmtTime((Date.now() - since) / 1000, false)}`; }; tick(); const t = setInterval(tick, 1000); cleanup.push(() => clearInterval(t)); }
  return el;
}

// ---------- review: check the words ----------
function reviewView(p, rerender) {
  let segs = (p.segments || []).map(s => ({ ...s }));
  const video = h('video', { src: `/media/${p.id}/original`, controls: true, playsinline: true, preload: 'metadata' });
  const list = h('ol', { class: 'lines', 'aria-label': 'Transcript lines' });
  const problemEl = h('div', { 'aria-live': 'polite' });
  const costEl = h('p', { class: 'small muted' });
  const savedEl = h('p', { class: 'small muted', 'aria-live': 'polite', style: 'min-height:1.4em;margin:6px 0 0' });
  let saveTimer = null, dirty = false;
  const autosave = () => {
    if (p.sample) return;
    dirty = true; clearTimeout(saveTimer); savedEl.textContent = '';
    saveTimer = setTimeout(async () => {
      if (validateSegments(segs, p.duration)) { savedEl.textContent = 'Not saved yet: fix the problem shown first.'; return; }
      try { await api(`/api/projects/${p.id}/segments`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segments: segs }) }); dirty = false; savedEl.textContent = 'Changes saved ✓'; }
      catch (e) { savedEl.textContent = 'Could not save: ' + e.message; }
    }, 1200);
  };
  const beforeUnload = e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload); cleanup.push(() => { window.removeEventListener('beforeunload', beforeUnload); clearTimeout(saveTimer); });
  let stopAt = null;

  const draw = () => {
    list.replaceChildren(...segs.map((s, i) => {
      const startIn = h('input', { value: fmtTime(s.start), 'aria-label': `Line ${i + 1} start time`, inputmode: 'decimal', onchange: e => { s.start = parseTime(e.target.value); check(); } });
      const endIn = h('input', { value: fmtTime(s.end), 'aria-label': `Line ${i + 1} end time`, inputmode: 'decimal', onchange: e => { s.end = parseTime(e.target.value); check(); } });
      const ta = h('textarea', { 'aria-label': `Line ${i + 1} words`, rows: 2, oninput: e => { s.text = e.target.value; check(); } }); ta.value = s.text;
      return h('li', { class: 'line', 'data-i': i },
        h('div', { class: 'times' }, startIn, endIn),
        ta,
        h('div', { class: 'tools' },
          h('button', { type: 'button', onclick: () => { video.currentTime = s.start; stopAt = s.end; video.play(); } }, '▶ Play this line'),
          i < segs.length - 1 ? h('button', { type: 'button', onclick: () => { const n = segs[i + 1]; s.text = `${s.text.trim()} ${n.text.trim()}`; s.end = n.end; segs.splice(i + 1, 1); draw(); say('Lines joined.'); } }, 'Join with next') : null,
          h('button', { type: 'button', onclick: () => splitLine(i) }, 'Split'),
          h('button', { type: 'button', onclick: () => { segs.splice(i, 1); draw(); say(`Line ${i + 1} deleted.`); } }, 'Delete')));
    }));
    check();
  };
  const splitLine = i => {
    const s = segs[i], words = s.text.trim().split(/\s+/);
    if (words.length < 2) return;
    const half = Math.ceil(words.length / 2), mid = +(s.start + (s.end - s.start) * half / words.length).toFixed(3);
    segs.splice(i, 1, { start: s.start, end: mid, text: words.slice(0, half).join(' ') }, { start: mid, end: s.end, text: words.slice(half).join(' ') });
    draw(); say('Line split in two. Check the times.');
  };
  const check = (fromEdit = true) => {
    if (fromEdit && check.ready) autosave();
    const problem = validateSegments(segs, p.duration);
    problemEl.replaceChildren(problem ? h('p', { class: 'notice error' }, problem) : '');
    const secs = segs.length ? segs[segs.length - 1].end : 0;
    costEl.textContent = `Signing about ${fmtTime(secs, false)} of video costs about ${money(estimateCost(secs).sign)} of Sign-Speak credit.`;
    signBtn.disabled = !!problem || p.sample;
    return problem;
  };
  const onTime = () => {
    if (stopAt != null && video.currentTime >= stopAt) { video.pause(); stopAt = null; }
    const i = activeIndex(segs, video.currentTime);
    list.querySelectorAll('.line').forEach(li => li.classList.toggle('active', +li.dataset.i === i));
  };
  video.addEventListener('timeupdate', onTime);

  const avatarField = h('fieldset', {}, h('legend', {}, 'Interpreter'), h('div', { class: 'choices' },
    (config.avatars.length ? config.avatars : Object.keys(AVATAR_NAMES)).map((a, i) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'avatar', value: a, checked: i === 0 }), h('span', {}, AVATAR_NAMES[a] || a)))));
  const bgField = h('fieldset', {}, h('legend', {}, 'Background behind the signer'), h('div', { class: 'choices' },
    BACKGROUNDS.map(([c, n], i) => h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'bg', value: c, checked: i === 0 }), h('span', {}, h('span', { class: 'swatch', style: `background:${c}` }), n)))),
    h('p', { class: 'small muted' }, 'Signers 1 to 3 can change background. A dark plain background makes hands easiest to see.'));
  const signBtn = h('button', { class: 'btn sun', type: 'button' }, 'Sign it');
  signBtn.addEventListener('click', async () => {
    if (check(false)) return;
    clearTimeout(saveTimer); dirty = false;
    signBtn.disabled = true; signBtn.textContent = 'Saving…';
    try {
      await api(`/api/projects/${p.id}/segments`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segments: segs }) });
      const avatar = avatarField.querySelector('input:checked').value, background = bgField.querySelector('input:checked').value;
      await api(`/api/projects/${p.id}/sign`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ avatar, background }) });
      rerender();
    } catch (e) { problemEl.replaceChildren(h('p', { class: 'notice error', role: 'alert' }, e.message)); signBtn.disabled = false; signBtn.textContent = 'Sign it'; }
  });

  draw(); check.ready = true;
  return h('div', { class: 'review' },
    h('div', { class: 'side' }, video,
      h('div', { class: 'card', style: 'margin-top:14px' },
        h('h2', {}, 'Then sign it'), avatarField, bgField, costEl, problemEl,
        h('div', { class: 'row' }, signBtn, hasSigned(p) ? h('a', { class: 'btn secondary', href: `/watch/${p.id}` }, 'Watch the last signed version') : null))),
    h('div', {},
      h('h2', {}, 'Check the words'),
      h('p', { class: 'muted' }, 'The interpreter signs exactly what is written here. Play each line, and fix names, numbers and anything misheard. Each line is signed between its two times.'),
      list, savedEl,
      h('button', { class: 'btn secondary small', style: 'margin-top:10px', type: 'button', onclick: () => {
        const last = segs[segs.length - 1]; const start = last ? last.end + 0.2 : 0;
        segs.push({ start: +start.toFixed(3), end: +(start + 2).toFixed(3), text: '' }); draw();
        list.lastElementChild?.querySelector('textarea')?.focus();
      } }, '+ Add a line')));
}

// ---------- ready: the player ----------
function playerEl(p, prefs) {
  const main = h('video', { class: 'main', src: `/media/${p.id}/original`, controls: true, playsinline: true, preload: 'auto', controlslist: 'nofullscreen nodownload', disablepictureinpicture: true, 'aria-label': `${p.title}, video` });
  const interpV = h('video', { src: `/media/${p.id}/avatar?v=${p.signVersion}`, muted: true, playsinline: true, preload: 'auto', 'aria-label': 'ASL interpreter' });
  const interp = h('div', { class: 'interp' }, interpV);
  const cap = h('div', { class: 'caption', 'aria-hidden': 'true' });
  const box = h('div', { class: 'player', 'data-pos': prefs.position, 'data-size': prefs.size }, main, interp, cap);
  const segs = signedLines(p);

  // Keep the interpreter on the main video's clock.
  const follow = () => {
    if (interpV.readyState < 1) return;
    const target = Math.min(main.currentTime, (interpV.duration || 1e9) - 0.05);
    if (Math.abs(interpV.currentTime - target) > 0.18) interpV.currentTime = target;
    if (interpV.playbackRate !== main.playbackRate) interpV.playbackRate = main.playbackRate;
  };
  main.addEventListener('play', () => { follow(); interpV.play().catch(() => {}); });
  main.addEventListener('pause', () => { interpV.pause(); follow(); });
  main.addEventListener('seeked', follow);
  main.addEventListener('ratechange', follow);
  main.addEventListener('ended', () => interpV.pause());
  main.addEventListener('waiting', () => interpV.pause());
  main.addEventListener('playing', () => interpV.play().catch(() => {}));
  const t = setInterval(() => { follow(); const i = activeIndex(segs, main.currentTime); cap.textContent = prefs.captions && i >= 0 ? segs[i].text : ''; box.dispatchEvent(new CustomEvent('line', { detail: i })); }, 120);
  cleanup.push(() => clearInterval(t));

  // Fullscreen the whole player, not just the video, so the interpreter and captions stay on screen.
  const fsBtn = h('button', { class: 'fs-btn', type: 'button', 'aria-label': 'Full screen with interpreter', title: 'Full screen with interpreter (F)' }, '⛶');
  // iPhones (and browsers that refuse) can't full-screen a page element, so fall back to filling the window.
  const setTheater = on => { box.classList.toggle('theater', on); document.body.classList.toggle('no-scroll', on); onFs(); };
  const toggleFs = async () => {
    if (box.classList.contains('theater')) return setTheater(false);
    if (document.fullscreenElement) return document.exitFullscreen();
    const req = box.requestFullscreen || box.webkitRequestFullscreen;
    if (!req) return setTheater(true);
    // Some embedded browsers neither grant nor refuse; don't leave the viewer waiting.
    const answer = Promise.resolve().then(() => req.call(box)).then(() => true, () => false);
    const ok = await Promise.race([answer, new Promise(r => setTimeout(() => r(!!document.fullscreenElement), 1000))]);
    if (!ok && !document.fullscreenElement) setTheater(true);
  };
  const onEsc = e => { if (e.key === 'Escape' && box.classList.contains('theater')) setTheater(false); };
  document.addEventListener('keydown', onEsc); cleanup.push(() => { document.removeEventListener('keydown', onEsc); document.body.classList.remove('no-scroll'); });
  fsBtn.addEventListener('click', toggleFs);
  box.append(fsBtn);
  const onKey = e => { if ((e.key === 'f' || e.key === 'F') && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) { e.preventDefault(); toggleFs(); } };
  document.addEventListener('keydown', onKey); cleanup.push(() => document.removeEventListener('keydown', onKey));
  function onFs() { if (document.fullscreenElement && box.classList.contains('theater')) { box.classList.remove('theater'); document.body.classList.remove('no-scroll'); }
    const on = !!document.fullscreenElement || box.classList.contains('theater'); fsBtn.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen with interpreter'); fsBtn.textContent = on ? '✕' : '⛶'; }
  document.addEventListener('fullscreenchange', onFs); cleanup.push(() => document.removeEventListener('fullscreenchange', onFs));

  const apply = () => { box.dataset.pos = prefs.position; box.dataset.size = prefs.size; box.classList.toggle('side', prefs.layout === 'side'); if (!prefs.captions) cap.textContent = ''; };
  apply();
  return { box, main, apply };
}

// Captions and the transcript show exactly what the interpreter signs, even while newer edits wait to be signed.
const signedLines = p => (p.signing?.status === 'completed' && p.signing.signedSegments?.length) ? p.signing.signedSegments : (p.segments || []);
const hasSigned = p => p.signing?.status === 'completed' && !!p.signing.file;

function segButtons(label, options, get, set) {
  const wrap = h('div', { class: 'seg-btns', role: 'group', 'aria-label': label });
  const draw = () => wrap.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === String(get()))));
  for (const [v, text] of options) wrap.append(h('button', { type: 'button', 'data-v': v, onclick: () => { set(v); draw(); } }, text));
  draw();
  return h('div', { class: 'group' }, h('span', {}, label), wrap);
}

function loadPrefs() { try { return { position: 'bottom-right', size: 'medium', layout: 'corner', captions: true, ...JSON.parse(localStorage.getItem('signtrack.prefs') || '{}') }; } catch { return { position: 'bottom-right', size: 'medium', layout: 'corner', captions: true }; } }
function savePrefs(p) { try { localStorage.setItem('signtrack.prefs', JSON.stringify(p)); } catch {} }

function playerControls(prefs, player, onChange) {
  const upd = (k, v) => { prefs[k] = v; savePrefs(prefs); player.apply(); onChange?.(); };
  return h('div', { class: 'controls' },
    segButtons('Layout', [['corner', 'Corner'], ['side', 'Side by side']], () => prefs.layout, v => upd('layout', v)),
    segButtons('Interpreter size', [['small', 'S'], ['medium', 'M'], ['large', 'L']], () => prefs.size, v => upd('size', v)),
    segButtons('Corner', [['top-left', '↖'], ['top-right', '↗'], ['bottom-left', '↙'], ['bottom-right', '↘']], () => prefs.position, v => upd('position', v)),
    segButtons('Captions', [['true', 'On'], ['false', 'Off']], () => String(prefs.captions), v => upd('captions', v === 'true')),
    segButtons('Speed', [['0.75', '0.75×'], ['1', '1×'], ['1.25', '1.25×']], () => String(player.main.playbackRate), v => { player.main.playbackRate = Number(v); }));
}

function transcriptList(p, player) {
  const ul = h('ol', { class: 'transcript', 'aria-label': 'Transcript. Choose a line to jump to it.' },
    signedLines(p).map((s, i) => h('li', { tabindex: 0, 'data-i': i, role: 'button', onclick: () => { player.main.currentTime = s.start; player.main.play(); }, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); player.main.currentTime = s.start; player.main.play(); } } },
      h('time', {}, fmtTime(s.start, false)), s.text)));
  let last = -2;
  player.box.addEventListener('line', e => {
    if (e.detail === last) return; last = e.detail;
    ul.querySelectorAll('li').forEach(li => li.classList.toggle('active', +li.dataset.i === e.detail));
    const a = ul.querySelector('li.active'); if (a) a.scrollIntoView({ block: 'nearest' });
  });
  return ul;
}

function readyView(p, rerender) {
  const prefs = loadPrefs();
  const player = playerEl(p, prefs);
  const shareUrl = `${location.origin}/watch/${p.id}`;
  const shareIn = h('input', { value: shareUrl, readonly: true, 'aria-label': 'Link to watch this video with the interpreter' });
  const copyBtn = h('button', { class: 'btn small', type: 'button', onclick: async () => { try { await navigator.clipboard.writeText(shareUrl); copyBtn.textContent = 'Copied ✓'; say('Link copied.'); setTimeout(() => { copyBtn.textContent = 'Copy'; }, 2500); } catch { shareIn.select(); say('Select the link and copy it.'); } } }, 'Copy');

  const exportBox = h('div');
  const exportDesc = () => `The interpreter goes in the ${prefs.position.replace('-', ' ')} corner at size ${prefs.size[0].toUpperCase()}, with captions ${prefs.captions ? 'built in' : 'off'}. Change these with the controls under the video.` + (prefs.layout === 'side' ? ' (The download always uses the corner layout.)' : '');
  const drawExport = (state) => {
    if (!config.canExport) { exportBox.replaceChildren(h('p', { class: 'small muted' }, 'Download is not available on this server.')); return; }
    const ex = state || p.export;
    const btn = h('button', { class: 'btn sun', type: 'button' }, 'Make the MP4');
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Making the MP4…'; say('Making the MP4.');
      try { const q = await api(`/api/projects/${p.id}/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ position: prefs.position, size: prefs.size, captions: prefs.captions }) }); pollExport(q.export); }
      catch (e) { exportBox.append(h('p', { class: 'notice error' }, e.message)); btn.disabled = false; btn.textContent = 'Make the MP4'; }
    });
    const parts = [h('p', { class: 'small muted export-desc' }, exportDesc()), btn];
    if (ex?.status === 'running') { btn.disabled = true; btn.textContent = 'Making the MP4…'; }
    if (ex?.status === 'completed') parts.push(h('p', { class: 'notice ok', style: 'margin-top:10px' }, 'Your MP4 is ready. ', h('a', { href: `/media/${p.id}/export`, download: true }, 'Download it')));
    if (ex?.status === 'failed') parts.push(h('p', { class: 'notice error' }, ex.error));
    exportBox.replaceChildren(...parts);
  };
  const pollExport = async (ex) => {
    drawExport(ex);
    if (ex?.status === 'running') { const t = setTimeout(async () => { const q = await api(`/api/projects/${p.id}`); p.export = q.export; pollExport(q.export); }, 1500); cleanup.push(() => clearTimeout(t)); }
    else if (ex?.status === 'completed') say('The MP4 is ready to download.');
  };
  drawExport();

  return h('div', { class: 'grid2' },
    h('div', {}, player.box, playerControls(prefs, player, () => { const d = exportBox.querySelector('.export-desc'); if (d) d.textContent = exportDesc(); })),
    h('div', { style: 'display:grid;gap:16px' },
      h('div', { class: 'card' }, h('h2', {}, 'Transcript'), transcriptList(p, player),
        p.sample ? null : h('button', { class: 'btn secondary small', style: 'margin-top:10px', type: 'button', onclick: async () => {
          await api(`/api/projects/${p.id}/segments`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segments: p.segments }) }); rerender();
        } }, 'Edit the words and sign again')),
      h('div', { class: 'card' }, h('h2', {}, 'Share'), h('p', { class: 'small muted' }, 'Anyone with the link can watch with the interpreter, and pick their own layout and size.'), h('div', { class: 'share' }, shareIn, copyBtn)),
      h('div', { class: 'card' }, h('h2', {}, 'Download'), exportBox),
      h('p', { class: 'small muted' }, `Signed by Sign-Speak (${p.signing?.avatar ? AVATAR_NAMES[p.signing.avatar] || p.signing.avatar : 'avatar'}) from ${signedLines(p).length} checked lines.`)));
}

// ---------------- watch (viewer page) ----------------
async function watchPage(id) {
  let p;
  try { p = await api(`/api/projects/${id}`); } catch (e) { view.append(h('p', { class: 'notice error' }, e.message)); return; }
  if (!hasSigned(p)) { view.append(h('h1', { style: 'font-size:1.6rem' }, p.title), h('p', { class: 'notice' }, 'This video is not signed yet.'), h('p', {}, h('a', { href: `/p/${id}` }, 'Open the project'))); return; }
  document.title = `${p.title} · with ASL · Sign Track`;
  const prefs = loadPrefs();
  const player = playerEl(p, prefs);
  view.append(
    h('h1', { style: 'font-size:1.6rem' }, p.title),
    h('div', { class: 'grid2' },
      h('div', {}, player.box, playerControls(prefs, player)),
      h('div', { class: 'card' }, h('h2', {}, 'Transcript'), transcriptList(p, player))),
    h('p', { class: 'small muted', style: 'margin-top:16px' }, 'The interpreter is a Sign-Speak signing avatar. ', h('a', { href: '/' }, 'Add an interpreter to your own video')));
}

api('/api/config').then(c => { config = { ...config, ...c }; }).catch(() => {}).finally(route);
