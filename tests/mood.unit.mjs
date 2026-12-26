// Unit tests for the median and cycle analysis in Mood (apps/mood/src/cycles.js). Run with "npm run test:mood".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyse, median } from '../apps/mood/src/cycles.js';

const TODAY = '2026-12-20';
const dateAt = back => new Date(Date.parse(TODAY + 'T00:00:00Z') - back * 864e5).toISOString().slice(0, 10);
// score(i) for i = 0 (oldest) … n-1 (today); return null for a day without a rating
const make = (n, score) => Array.from({ length: n }, (_, i) => [dateAt(n - 1 - i), score(i)]).filter(e => e[1] != null);
function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
const clamp = v => Math.max(0, Math.min(10, Math.round(v)));

test('median: odd, even, empty, and the input stays in order', () => {
  const a = [9, 1, 10];
  assert.equal(median(a), 9);
  assert.deepEqual(a, [9, 1, 10]);
  assert.equal(median([4, 7, 6, 10]), 6.5);
  assert.equal(median([]), null);
});

test('too few ratings give no analysis', () => {
  assert.equal(analyse(make(13, () => 5), TODAY), null);
  assert.equal(analyse(make(300, i => i % 21 ? null : 5), TODAY), null);   // 15 ratings, never close together
});

test('steady ratings have no phases and no cycle', () => {
  const r = analyse(make(200, () => 6), TODAY);
  assert.equal(r.level, 6);
  assert.deepEqual(r.phases, []);
  assert.equal(r.length, null);
  assert.equal(r.now.type, 'steady');
});

test('a longer up and a current down are found; one bad day is not a phase', () => {
  const r = analyse(make(100, i => i >= 30 && i < 44 ? 9 : i >= 88 ? 2 : i === 60 ? 1 : 6), TODAY);
  assert.deepEqual(r.phases.map(p => p.type), ['up', 'down']);
  assert.ok(Math.abs(r.phases[0].days - 14) <= 3);
  assert.equal(r.phases[1].to, TODAY);
  assert.equal(r.now.type, 'down');
});

test('a repeating 28-day cycle is found, also with missing days', () => {
  const rnd = rng(7);
  const r = analyse(make(300, i => rnd() < .2 ? null : clamp(6 + 2 * Math.sin(2 * Math.PI * i / 28) + (rnd() - .5) * 3)), TODAY);
  assert.ok(Math.abs(r.length - 28) <= 2, `got ${r.length}`);
});

test('random ratings and weekday habits are not reported as a cycle', () => {
  let found = 0;
  for (let s = 1; s <= 60; s++) { const rnd = rng(s * 7919); if (analyse(make(200, () => clamp(3 + rnd() * 6)), TODAY).length) found++; }
  assert.ok(found <= 2, `${found} of 60`);
  const weekly = analyse(make(200, i => i % 7 < 2 ? 9 : 5), TODAY);
  assert.equal(weekly.length, null);
  assert.deepEqual(weekly.phases, []);
});

test('weekday averages start on Monday', () => {
  // 20 December 2026 is a Sunday
  const r = analyse(make(70, i => (69 - i) % 7 === 0 ? 9 : 5), TODAY);
  assert.deepEqual(r.weekdays, [5, 5, 5, 5, 5, 5, 9]);
});

test('ratings older than the window and in the future are ignored', () => {
  const r = analyse([...make(400, i => i < 35 ? 0 : 7), ['2026-12-25', 0]], TODAY);
  assert.equal(r.days.length, 365);
  assert.equal(r.level, 7);
  assert.deepEqual(r.phases, []);
});
