import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergePhrases, validateSegments, toVtt, estimateCost, activeIndex, parseTime, fmtTime } from '../lib/segments.mjs';

// The real split Sign-Speak's speech recognition returned for the sample lesson.
const RAW = [
  { start: 0.2, end: 4.04, text: 'Washing your hands is one of the best ways to stop germs from spreading.' },
  { start: 5.16, end: 5.56, text: 'First,' },
  { start: 6.04, end: 8.12, text: 'wet your hands with clean running water.' },
  { start: 9.16, end: 11.8, text: 'Then rub them with soap for at least twenty seconds.' },
  { start: 12.925, end: 15.184, text: 'Do not forget the backs of your hands' },
  { start: 15.803, end: 17.721, text: 'between your fingers and under your nails.' },
  { start: 18.84, end: 21.637, text: 'Rinse well and dry them with a clean towel.' },
];

test('joins pieces of one sentence into a phrase', () => {
  const m = mergePhrases(RAW);
  assert.equal(m.length, 5);
  assert.deepEqual(m[1], { start: 5.16, end: 8.12, text: 'First, wet your hands with clean running water.' });
  assert.deepEqual(m[3], { start: 12.925, end: 17.721, text: 'Do not forget the backs of your hands between your fingers and under your nails.' });
});

test('does not join across a finished sentence or a long pause', () => {
  assert.equal(mergePhrases([{ start: 0, end: 1, text: 'Hello.' }, { start: 1.1, end: 2, text: 'Again' }]).length, 2);
  assert.equal(mergePhrases([{ start: 0, end: 1, text: 'Hello' }, { start: 3, end: 4, text: 'again' }]).length, 2);
});

test('does not build a phrase longer than 12 seconds', () => {
  const pieces = Array.from({ length: 8 }, (_, i) => ({ start: i * 2, end: i * 2 + 1.9, text: 'and more' }));
  for (const s of mergePhrases(pieces)) assert.ok(s.end - s.start <= 12);
});

test('drops empty pieces', () => {
  assert.deepEqual(mergePhrases([{ start: 0, end: 1, text: '  ' }]), []);
});

test('accepts a good transcript', () => {
  assert.equal(validateSegments(mergePhrases(RAW), 22.5), null);
});

test('refuses what Sign-Speak would refuse, with a plain reason', () => {
  assert.match(validateSegments([], 10), /nothing to sign/);
  assert.match(validateSegments([{ start: 0, end: 1, text: '' }], 10), /Line 1 is empty/);
  assert.match(validateSegments([{ start: 2, end: 1, text: 'x' }], 10), /end after it starts/);
  assert.match(validateSegments([{ start: 0, end: 3, text: 'a' }, { start: 2, end: 4, text: 'b' }], 10), /Line 2 overlaps/);
  assert.match(validateSegments([{ start: 0, end: 30, text: 'a' }], 10), /ends after the video/);
  assert.match(validateSegments([{ start: 0, end: 1, text: 'x'.repeat(10001) }], 10), /10,000/);
  assert.match(validateSegments([{ start: NaN, end: 1, text: 'x' }], 10), /start and end time/);
});

test('writes WebVTT captions', () => {
  const v = toVtt([{ start: 61.5, end: 63.25, text: 'Hi' }]);
  assert.match(v, /^WEBVTT/);
  assert.match(v, /00:01:01\.500 --> 00:01:03\.250\nHi/);
});

test('estimates cost from the published per-minute rates', () => {
  const c = estimateCost(60);
  assert.equal(c.sign, 0.40);
  assert.equal(c.transcribe, 0.01);
  assert.ok(Math.abs(estimateCost(30).total - 0.205) < 1e-9);
});

test('finds the line showing at a time', () => {
  const m = mergePhrases(RAW);
  assert.equal(activeIndex(m, 0.1), -1);
  assert.equal(activeIndex(m, 2), 0);
  assert.equal(activeIndex(m, 4.5), -1);   // between lines
  assert.equal(activeIndex(m, 7), 1);
  assert.equal(activeIndex(m, 21), 4);
});

test('reads and writes times', () => {
  assert.equal(parseTime('1:02.5'), 62.5);
  assert.equal(parseTime('7.25'), 7.25);
  assert.ok(Number.isNaN(parseTime('abc')));
  assert.equal(fmtTime(62.5), '1:02.5');
  assert.equal(fmtTime(62.5, false), '1:02');
});
