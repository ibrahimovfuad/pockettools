// Medians and mood cycles. Pure functions without DOM or Firebase, tested by "npm run test:mood".
// Everything is computed on the device from the daily ratings; nothing here is stored or sent.

const DAY = 864e5;
const dayNo = iso => Math.round(Date.parse(iso + 'T00:00:00Z') / DAY);          // UTC, so daylight saving never shifts a day
const isoOf = n => new Date(n * DAY).toISOString().slice(0, 10);
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;

export function median(a) {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const WINDOW = 3;          // days on each side: a 7-day window, so weekday habits cancel out
const MIN_IN_WINDOW = 3;   // fewer ratings than this and the line has a gap
const MIN_PHASE = 5;       // shorter swings are noise, not a phase
export const MIN_RATINGS = 14;      // before that there is nothing to show
const MIN_FOR_LENGTH = 60;          // ratings needed to look for a repeating cycle

// entries: iterable of [isoDate, score]. Looks at the last `days` days up to `todayIso`.
// Returns null when there are too few ratings, otherwise
// { days: [{ date, value, smooth }], level, phases: [{ type, from, to, days, avg }], now, length, weekdays }
export function analyse(entries, todayIso, days = 365) {
  const end = dayNo(todayIso), first = end - days + 1;
  const byDay = new Map();
  for (const [k, v] of entries) { const n = dayNo(k); if (n >= first && n <= end && Number.isFinite(v)) byDay.set(n, v); }
  if (byDay.size < MIN_RATINGS) return null;

  const start = Math.min(...byDay.keys());
  const series = [];
  for (let n = start; n <= end; n++) series.push({ n, date: isoOf(n), value: byDay.has(n) ? byDay.get(n) : null, smooth: null });
  series.forEach((d, i) => {
    const w = series.slice(Math.max(0, i - WINDOW), i + WINDOW + 1).map(x => x.value).filter(v => v != null);
    if (w.length >= MIN_IN_WINDOW) d.smooth = mean(w);
  });
  const smoothed = series.map(d => d.smooth).filter(v => v != null);
  if (!smoothed.length) return null;

  const level = median(smoothed);
  const phases = findPhases(series, level);
  const last = phases[phases.length - 1];
  const lastSmooth = series[series.length - 1].smooth;
  const now = lastSmooth == null ? null : last && last.to === series[series.length - 1].date ? { type: last.type, days: last.days } : { type: 'steady', days: 0 };
  return {
    days: series.map(({ date, value, smooth }) => ({ date, value, smooth })),
    level, phases, now, length: cycleLength(series), weekdays: weekdayAverages(series)
  };
}

// Runs of at least MIN_PHASE days on which the smoothed line is clearly above or below the usual level.
// "Clearly" is half a standard deviation of the person's own ratings, and never less than half a point.
function findPhases(series, level) {
  const vals = series.map(d => d.value).filter(v => v != null), m = mean(vals);
  const band = Math.max(.5, .5 * Math.sqrt(mean(vals.map(v => (v - m) ** 2))));
  const typeOf = d => d.smooth == null ? null : d.smooth >= level + band ? 'up' : d.smooth <= level - band ? 'down' : null;
  const out = [];
  for (let i = 0; i < series.length;) {
    const type = typeOf(series[i]);
    let j = i + 1;
    while (j < series.length && typeOf(series[j]) === type) j++;
    const rated = series.slice(i, j).map(d => d.value).filter(v => v != null);
    if (type && j - i >= MIN_PHASE && rated.length) out.push({ type, from: series[i].date, to: series[j - 1].date, days: j - i, avg: mean(rated) });
    i = j;
  }
  return out;
}

// Average per weekday, Monday first; null until every weekday has at least 3 ratings.
function weekdayAverages(series) {
  const g = Array.from({ length: 7 }, () => []);
  series.forEach(d => { if (d.value != null) g[weekday(d.n)].push(d.value); });
  return g.every(a => a.length >= 3) ? g.map(mean) : null;
}
const weekday = n => (n + 3) % 7;          // day 0 (1 January 1970) was a Thursday

// Length in days of a cycle that really repeats, or null. A wave of every length from 10 to 90 days is
// fitted to the ratings (least squares, so missing days do not matter) and the best one counts only if
//  - at least three full cycles fit into the data and the wave is at least half a point high,
//  - it stands out from what day-to-day carry-over alone produces (a good day is often followed by a good day),
//  - it is there, in step, in both halves of the data.
function cycleLength(series) {
  const pts = series.filter(d => d.value != null);
  if (pts.length < MIN_FOR_LENGTH) return null;
  const n0 = pts[0].n, span = pts[pts.length - 1].n - n0 + 1;
  const maxP = Math.min(90, Math.floor(span / 3));
  if (maxP < 10) return null;

  // take out weekday habits and the slow trend
  const all = mean(pts.map(p => p.value));
  const wd = Array.from({ length: 7 }, (_, w) => { const a = pts.filter(p => weekday(p.n) === w).map(p => p.value); return a.length >= 3 ? mean(a) - all : 0; });
  let data = pts.map(p => ({ t: p.n - n0, y: p.value - wd[weekday(p.n)] }));
  const mt = mean(data.map(p => p.t)), my = mean(data.map(p => p.y));
  const slope = data.reduce((s, p) => s + (p.t - mt) * (p.y - my), 0) / data.reduce((s, p) => s + (p.t - mt) ** 2, 0);
  data = data.map(p => ({ t: p.t, y: p.y - my - slope * (p.t - mt) }));

  const total = mean(data.map(p => p.y ** 2));
  if (total < 1e-9) return null;
  let best = null;
  for (let period = 10; period <= maxP; period++) {
    const f = fitWave(data, period);
    if (f && (!best || f.rest < best.rest)) best = { ...f, period };
  }
  if (!best || Math.hypot(best.a, best.b) < .5) return null;

  // strength of the wave against carry-over noise (first-order autocorrelation of what is left after the fit)
  const rest = data.map(p => ({ t: p.t, y: p.y - wave(best, p.t, best.period) }));
  const at = new Map(rest.map(p => [p.t, p.y]));
  const pairs = rest.filter(p => at.has(p.t + 1));
  const phi = pairs.length ? Math.max(0, Math.min(.95, mean(pairs.map(p => p.y * at.get(p.t + 1))) / Math.max(best.rest, 1e-9))) : 0;
  const w = 2 * Math.PI / best.period;
  const noise = (1 - phi * phi) / (1 - 2 * phi * Math.cos(w) + phi * phi);
  const power = data.length * (total - best.rest) / (2 * Math.max(best.rest, 1e-9)) / noise;
  if (power < Math.log(span / 10 / .001)) return null;

  const mid = span / 2;
  const [h1, h2] = [data.filter(p => p.t < mid), data.filter(p => p.t >= mid)].map(h => fitWave(h, best.period));
  if (!h1 || !h2) return null;
  const s1 = Math.hypot(h1.a, h1.b), s2 = Math.hypot(h2.a, h2.b);
  if (Math.min(s1, s2) < .3 || (h1.a * h2.a + h1.b * h2.b) / (s1 * s2) < .5) return null;   // at most 60 degrees apart
  return best.period;
}
const wave = (f, t, period) => f.c + f.a * Math.cos(2 * Math.PI * t / period) + f.b * Math.sin(2 * Math.PI * t / period);

// least squares for y = c + a cos + b sin (normal equations, Cramer's rule)
function fitWave(data, period) {
  if (data.length < 10) return null;
  let C = 0, S = 0, CC = 0, SS = 0, CS = 0, Y = 0, YC = 0, YS = 0;
  const n = data.length;
  for (const { t, y } of data) {
    const c = Math.cos(2 * Math.PI * t / period), s = Math.sin(2 * Math.PI * t / period);
    C += c; S += s; CC += c * c; SS += s * s; CS += c * s; Y += y; YC += y * c; YS += y * s;
  }
  const det = (a, b, c, d, e, f, g, h, i) => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const D = det(n, C, S, C, CC, CS, S, CS, SS);
  if (Math.abs(D) < 1e-6 * n ** 3) return null;          // the rated days do not cover the wave
  const f = {
    c: det(Y, C, S, YC, CC, CS, YS, CS, SS) / D,
    a: det(n, Y, S, C, YC, CS, S, YS, SS) / D,
    b: det(n, C, Y, C, CC, YC, S, CS, YS) / D
  };
  f.rest = mean(data.map(p => (p.y - wave(f, p.t, period)) ** 2));
  return f;
}
