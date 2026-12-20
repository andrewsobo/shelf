// Lifetime reading totals for each book, shown in the Profile tab. Kept when a book is deleted.
//
// Each book has: ms (time spent on its pages), words (read, counting pages read again), and
// timedWords / timedMs (only pages with steady timing, which the words per minute come from).

const CHARS_PER_WORD = 5.8; // Including the space; only for pages read before totals were kept
const ENOUGH_WORDS = 500; // Timed words needed before showing a speed
const SLICES = 5; // Books with their own pie slice; the rest share one

export class Stats {
  constructor(samples) {
    try { this.books = JSON.parse(localStorage.getItem('stats')); } catch { /* start again */ }
    if (this.books) return;
    // First run: begin with the recent pages already timed for reading speed.
    this.books = {};
    for (const { book, chars, ms } of samples) {
      const words = Math.round(chars / CHARS_PER_WORD);
      this.add(book, { ms, words, timedWords: words, timedMs: ms });
    }
    this.#save();
  }

  add(id, amounts) {
    const book = this.books[id] ??= { ms: 0, words: 0, timedWords: 0, timedMs: 0 };
    for (const [key, amount] of Object.entries(amounts)) book[key] += Math.round(amount);
    this.#save();
  }

  // Remembers what a book is called, in case it's deleted later.
  name(id, { title, author }) {
    if (this.books[id]) Object.assign(this.books[id], { title, author });
    this.#save();
  }

  #save() {
    try { localStorage.setItem('stats', JSON.stringify(this.books)); } catch { /* totals still work until closed */ }
  }

  // Books by time spent, longest first. The leading ones have a `slot`, which sets their colour;
  // a book keeps its slot for as long as it's a leader, so colours don't shuffle as totals change.
  ranked() {
    const books = Object.entries(this.books)
      .filter(([, b]) => b.ms >= 1000)
      .map(([id, b]) => ({ ...b, id, wpm: speed(b) }))
      .sort((a, b) => b.ms - a.ms);
    const leaders = books.slice(0, SLICES);
    const taken = new Set(leaders.map((b) => b.slot).filter(Number.isInteger));
    for (const book of books) {
      if (!leaders.includes(book)) delete book.slot;
      else if (!Number.isInteger(book.slot)) {
        book.slot = 0;
        while (taken.has(book.slot)) book.slot++;
        taken.add(book.slot);
      }
      this.books[book.id].slot = book.slot;
    }
    this.#save();
    return books;
  }

  totals() {
    const sum = { ms: 0, words: 0, timedWords: 0, timedMs: 0 };
    for (const book of Object.values(this.books)) for (const key of Object.keys(sum)) sum[key] += book[key];
    return { ...sum, wpm: speed(sum) };
  }
}

// Words per minute, or null until there's enough to go on.
function speed({ timedWords, timedMs }) {
  return timedWords >= ENOUGH_WORDS ? Math.round(timedWords / (timedMs / 60000)) : null;
}

// Draws the pie. `slices`: [{ slot, share, label }], where slot is null for "Other".
export function drawPie(svg, slices, onPick) {
  const node = (name, attributes) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value);
    return el;
  };
  const point = (turn, radius) => {
    const angle = (turn - 0.25) * 2 * Math.PI;
    return [100 + radius * Math.cos(angle), 100 + radius * Math.sin(angle)].map((n) => n.toFixed(3)).join(' ');
  };
  svg.replaceChildren();
  let turn = 0;
  for (const slice of slices) {
    const end = turn + slice.share;
    const group = node('g', { class: `slice s${slice.slot ?? 'other'}` });
    group.append(slices.length === 1 ? node('circle', { cx: 100, cy: 100, r: 98 })
      : node('path', { d: `M100 100L${point(turn, 98)}A98 98 0 ${slice.share > 0.5 ? 1 : 0} 1 ${point(end, 98)}Z` }));
    if (slice.share >= 0.08) {
      const [x, y] = (slices.length === 1 ? '100 100' : point((turn + end) / 2, 64)).split(' ');
      const text = node('text', { x, y });
      text.textContent = `${Math.round(slice.share * 100)}%`;
      group.append(text);
    }
    group.addEventListener('click', () => onPick(slice));
    svg.append(group);
    turn = end;
  }
}
