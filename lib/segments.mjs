// Segment helpers shared by the server, the browser and the tests.

// Speech recognition often splits a sentence into short pieces ("First," then
// "wet your hands..."). A signer needs whole phrases, so join a piece to the next
// when the sentence has not ended, the pause is short and the result stays readable.
export function mergePhrases(segs, { maxGap = 1.0, maxChars = 180, maxDur = 12 } = {}) {
  const out = [];
  for (const s of segs || []) {
    const text = String(s.text || '').trim();
    if (!text) continue;
    const prev = out[out.length - 1];
    const ended = prev && /[.?!…]["')\]]?$/.test(prev.text);
    if (prev && !ended && s.start - prev.end <= maxGap && prev.text.length + 1 + text.length <= maxChars && s.end - prev.start <= maxDur) {
      prev.text = `${prev.text} ${text}`;
      prev.end = s.end;
    } else {
      out.push({ start: +s.start, end: +s.end, text });
    }
  }
  return out;
}

// Rules from the Sign-Speak generation input: in time order, not overlapping,
// at most 2,000 segments and 10,000 characters, ending by 4 hours.
export function validateSegments(segs, duration) {
  if (!Array.isArray(segs) || segs.length === 0) return 'There is nothing to sign yet. Add at least one line.';
  if (segs.length > 2000) return 'Too many lines: the most is 2,000.';
  let chars = 0, last = -1;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i], n = i + 1;
    const start = Number(s.start), end = Number(s.end), text = String(s.text ?? '').trim();
    if (!Number.isFinite(start) || !Number.isFinite(end)) return `Line ${n} needs a start and end time.`;
    if (!text) return `Line ${n} is empty. Type the words, or delete the line.`;
    if (start < 0) return `Line ${n} starts before the video does.`;
    if (end <= start) return `Line ${n} must end after it starts.`;
    if (start < last - 1e-6) return `Line ${n} overlaps the line before it. Each line must start after the previous one ends.`;
    if (duration && end > duration + 1) return `Line ${n} ends after the video does.`;
    if (end > 4 * 3600) return `Line ${n} ends after 4 hours, the longest Sign-Speak accepts.`;
    chars += text.length; last = end;
  }
  if (chars > 10000) return `The transcript is ${chars.toLocaleString('en')} characters. Sign-Speak signs up to 10,000 at a time.`;
  return null;
}

export function fmtTime(sec, ms = true) {
  const t = Math.max(0, Number(sec) || 0);
  const m = Math.floor(t / 60), s = t - m * 60;
  return ms ? `${m}:${s.toFixed(1).padStart(4, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
}

export function parseTime(str) {
  const m = String(str).trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (!m) return NaN;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
}

export function toVtt(segs) {
  const t = sec => {
    const ms = Math.round(sec * 1000), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
  };
  return 'WEBVTT\n\n' + (segs || []).map((s, i) => `${i + 1}\n${t(s.start)} --> ${t(s.end)}\n${s.text}\n`).join('\n');
}

// List rates from Sign-Speak's pricing page (USD per minute, batch).
export function estimateCost(seconds, { transcribePerMin = 0.01, signPerMin = 0.40 } = {}) {
  const min = Math.max(0, seconds) / 60;
  return { transcribe: min * transcribePerMin, sign: min * signPerMin, total: min * (transcribePerMin + signPerMin) };
}

// Which line is showing at time t (for highlighting and the live caption).
export function activeIndex(segs, t) {
  let lo = 0, hi = (segs?.length || 0) - 1, ans = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (segs[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans >= 0 && t <= segs[ans].end + 0.05 ? ans : -1;
}
