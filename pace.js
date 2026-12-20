// Learns how fast you read each book, to estimate the time left. Books never affect each other.
//
// Speed is measured in characters, not pages, because a page holds more or less text
// depending on the font size and orientation. Each page you finish adds one sample.

const RECENT = 30;       // samples kept for each book, so the estimate follows your current speed
const FADE = 0.88;       // weight of each page next to the one after it; halves about every 5 pages
const NEEDED = 5;       // samples before showing an estimate
const SHORTEST = 150;    // characters; title pages and chapter ends say little about speed
const FASTEST = 100;     // characters a second, about 1,200 words a minute; quicker is flicking through
const SLOWEST = 2.5;     // slower than this means the phone was put down
const LONGEST = 5 * 60000; // most time one page can add to the reading totals

export class Pace {
  constructor() {
    try { this.samples = JSON.parse(localStorage.getItem('pace')) ?? []; } catch { this.samples = []; }
    this.spent = 0;
    this.credited = 0;
    this.since = null;
    this.whole = false;
  }

  // Call on reaching a page. `whole` is false if the page changed while it was being read.
  startPage(whole) {
    this.spent = 0;
    this.credited = 0;
    this.whole = whole;
    if (this.since !== null) this.since = performance.now();
  }

  // Stops the clock for menus, locked screens and other apps.
  setRunning(running) {
    if (running === (this.since !== null)) return;
    if (running) this.since = performance.now();
    else {
      this.spent += performance.now() - this.since;
      this.since = null;
    }
  }

  // Time spent on this page so far.
  get elapsed() {
    return this.spent + (this.since === null ? 0 : performance.now() - this.since);
  }

  // Time on this page not yet added to the reading totals.
  takeTime() {
    const total = Math.min(this.elapsed, LONGEST);
    const fresh = Math.max(0, total - this.credited);
    this.credited += fresh;
    return fresh;
  }

  // Call on turning forward from a page. Returns 'timed' if it counted towards reading speed,
  // 'fast' or 'slow' if its timing ruled it out, or '' if it was too short or got interrupted.
  finishPage(book, chars) {
    const ms = this.elapsed;
    const speed = chars / (ms / 1000);
    if (!this.whole || chars < SHORTEST) return '';
    if (speed > FASTEST) return 'fast';
    if (speed < SLOWEST) return 'slow';
    this.samples.push({ book, chars, ms: Math.round(ms) });
    const old = this.#of(book).slice(0, -RECENT);
    this.samples = this.samples.filter((s) => !old.includes(s));
    this.#save();
    return 'timed';
  }

  // Call when a book is deleted.
  forget(book) {
    this.samples = this.samples.filter((s) => s.book !== book);
    this.#save();
  }

  // How many more pages to read before there's an estimate for this book.
  pagesNeeded(book) {
    return Math.max(0, NEEDED - this.#of(book).length);
  }

  #of(book) {
    return this.samples.filter((s) => s.book === book);
  }

  #save() {
    try { localStorage.setItem('pace', JSON.stringify(this.samples)); } catch { /* estimate still works until closed */ }
  }

  // Milliseconds per character in this book, or null while still learning.
  rate(book) {
    const used = this.#of(book).slice(-RECENT);
    if (used.length < NEEDED) return null;
    // A moving average in which each page counts a little less than the one after it.
    const pages = used.map((s, i) => ({ ...s, rate: s.ms / s.chars, weight: FADE ** (used.length - 1 - i) }));
    // Leave out pages far from the typical speed, such as ones read while distracted. The typical
    // speed is the weighted middle one, so a lasting change soon stops looking like an outlier.
    const half = pages.reduce((sum, p) => sum + p.weight, 0) / 2;
    let passed = 0;
    const typical = [...pages].sort((a, b) => a.rate - b.rate).find((p) => (passed += p.weight) >= half).rate;
    const steady = pages.filter((p) => p.rate < typical * 2.5 && p.rate > typical / 2.5);
    const sum = (key) => steady.reduce((total, p) => total + p[key] * p.weight, 0);
    return sum('ms') / sum('chars');
  }
}

export function duration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return 'Under 1 min';
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} hr${rest ? ` ${rest} min` : ''}`;
}

export function pageTime(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} sec`;
  return `${Math.floor(seconds / 60)} min${seconds % 60 ? ` ${seconds % 60} sec` : ''}`;
}
