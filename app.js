import { Epub, resolve } from './epub.js';
import { Reader } from './reader.js';
import { Pace, duration, pageTime } from './pace.js';
import { Stats, drawPie } from './stats.js';
import * as db from './db.js';

const $ = (id) => document.getElementById(id);

function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2500 + message.length * 25);
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog || e.target.closest('[data-close]')) dialog.close();
  });
  dialog.addEventListener('close', () => updateClock());
}

// ---- Settings ----

const FONTS = [
  ['Georgia', 'Georgia, serif'],
  ['Charter', 'Charter, Georgia, serif'],
  ['Iowan', '"Iowan Old Style", Palatino, serif'],
  ['Palatino', 'Palatino, "Palatino Linotype", serif'],
  ['New York', 'ui-serif, "New York", serif'],
  ['San Francisco', '-apple-system, system-ui, sans-serif'],
  ['Avenir', '"Avenir Next", Avenir, sans-serif'],
  ['Book’s own', ''],
];
const STEPS = {
  size: [13, 14, 15, 16, 17, 18, 19, 20, 22, 24, 26, 29, 32, 36, 40, 44, 48, 54, 60, 66, 72],
  margin: [10, 16, 24, 32, 42, 54],
  spacing: [1.2, 1.35, 1.5, 1.65, 1.8, 2],
};
const PAPER = { light: '#fbfbf8', sepia: '#f4e9d4', dark: '#121315' };

const settings = {
  theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  font: 'Georgia',
  size: 19, // For books without their own size
  sizes: {}, // Text size chosen in each book, by book id
  margin: 24, spacing: 1.5,
  warm: false, warmth: 50,
  markColor: 'yellow',
  foot: 'time', // What the bottom corner shows: 'time' or 'pages' left
};
try { Object.assign(settings, JSON.parse(localStorage.getItem('settings'))); } catch { /* keep defaults */ }

const valueOf = (name) => (name === 'size' && settings.sizes[openId]) || settings[name];

function applySettings() {
  document.documentElement.dataset.theme = settings.theme;
  applyWarmth();
  const font = FONTS.find(([name]) => name === settings.font) ?? FONTS[0];
  reader.applySettings({ ...settings, size: valueOf('size'), font: font[1], recolor: settings.theme !== 'light' });

  for (const button of $('themes').children) button.setAttribute('aria-pressed', button.dataset.theme === settings.theme);
  for (const button of $('fonts').children) button.setAttribute('aria-pressed', button.textContent === font[0]);
  for (const [name, steps] of Object.entries(STEPS)) {
    const at = steps.indexOf(valueOf(name));
    $(`${name}-value`).textContent = name === 'margin' ? at + 1 : valueOf(name);
    document.querySelector(`[data-step="${name}"][data-by="-1"]`).disabled = at === 0;
    document.querySelector(`[data-step="${name}"][data-by="1"]`).disabled = at === steps.length - 1;
  }
}

// Sheets and the phone's status bar sit above the warm layer, so their colours are warmed directly.
const COLORS = ['paper', 'ink', 'muted', 'line', 'raised', 'accent', 'on-accent', 'danger',
  'light-paper', 'light-ink', 'sepia-paper', 'sepia-ink', 'dark-paper', 'dark-ink',
  'hl-yellow', 'hl-green', 'hl-blue', 'hl-pink'].map((name) => `--${name}`);

function applyWarmth() {
  const level = settings.warm ? settings.warmth / 100 : 0;
  const keep = [1, 1 - 0.3 * level, 1 - 0.75 * level]; // How much red, green and blue to let through
  const warmed = (hex) => `rgb(${keep.map((k, i) =>
    Math.round(parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) * k)).join(', ')})`;

  $('warm').hidden = !settings.warm;
  $('warm').style.background = warmed('#ffffff');
  document.querySelector('meta[name="theme-color"]').content = warmed(PAPER[settings.theme]);
  const root = getComputedStyle(document.documentElement);
  for (const dialog of document.querySelectorAll('dialog')) {
    for (const name of COLORS) dialog.style.setProperty(name, warmed(root.getPropertyValue(name).trim()));
  }
  $('warm-on').checked = settings.warm;
  $('warm-level').hidden = !settings.warm;
  $('warmth').value = settings.warmth;
  $('warmth-value').textContent = `${settings.warmth}%`;
}

function remember(update) {
  Object.assign(settings, update);
  localStorage.setItem('settings', JSON.stringify(settings));
}

function change(update) {
  remember(update);
  applySettings();
}

$('warm-on').addEventListener('change', () => {
  remember({ warm: $('warm-on').checked });
  applyWarmth();
});
$('warmth').addEventListener('input', () => {
  remember({ warmth: Number($('warmth').value) });
  applyWarmth();
});

for (const [name, family] of FONTS) {
  const button = make('button', '', name);
  button.style.fontFamily = family;
  button.addEventListener('click', () => change({ font: name }));
  $('fonts').append(button);
}
$('themes').addEventListener('click', (e) => {
  if (e.target.dataset.theme) change({ theme: e.target.dataset.theme });
});
for (const button of document.querySelectorAll('[data-step]')) {
  button.addEventListener('click', () => {
    const { step, by } = button.dataset;
    const value = STEPS[step][STEPS[step].indexOf(valueOf(step)) + Number(by)];
    if (value === undefined) return;
    change(step === 'size' ? { sizes: { ...settings.sizes, [openId]: value } } : { [step]: value });
  });
}

// ---- Library ----

let coverUrls = [];

function coverElement(book) {
  const cover = make('span', 'cover');
  if (book.cover) {
    const url = URL.createObjectURL(new Blob([book.cover], { type: 'image/jpeg' }));
    coverUrls.push(url);
    const img = make('img');
    img.alt = '';
    img.src = url;
    cover.append(img);
  } else {
    cover.classList.add('plain');
    cover.textContent = book.title;
    cover.style.setProperty('--hue', parseInt(book.id.slice(0, 4), 16) % 360);
  }
  return cover;
}

function status(book) {
  if (!book.place) return 'Not started';
  return book.place.percent >= 1 ? 'Finished' : `${Math.floor(book.place.percent * 100)}%`;
}

async function showLibrary() {
  const books = await db.listBooks();
  coverUrls.forEach((url) => URL.revokeObjectURL(url));
  coverUrls = [];

  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  $('empty').hidden = books.length > 0;
  $('install').hidden = standalone || !/iPhone|iPad/.test(navigator.userAgent);
  $('edit').hidden = !books.length;
  if (!books.length) setEditing(false);

  // The book you're part-way through goes at the top.
  const current = books[0]?.place && books[0].place.percent < 1 ? books[0] : null;
  $('current').hidden = !current;
  if (current) {
    const text = make('span');
    const track = make('span', 'track');
    track.style.display = 'block';
    const bar = make('i');
    bar.style.width = `${current.place.percent * 100}%`;
    track.append(bar);
    text.append(make('span', 'title', current.title), make('span', 'author', current.author), track,
      make('span', 'status', `${status(current)} read`));
    $('current').replaceChildren(coverElement(current), text);
    $('current').onclick = () => openBook(current.id);
  }

  $('grid').replaceChildren(...books.map((book) => {
    const item = make('li');
    const open = make('button', 'open');
    open.append(coverElement(book), make('span', 'title', book.title), make('span', 'author', book.author),
      make('span', 'status', status(book)));
    open.addEventListener('click', () => openBook(book.id));
    const remove = make('button', 'remove');
    remove.setAttribute('aria-label', `Delete ${book.title}`);
    remove.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-close"/></svg>';
    remove.addEventListener('click', () => askToDelete(book));
    item.append(open, remove);
    return item;
  }));
}

function setEditing(on) {
  $('grid').classList.toggle('editing', on);
  $('edit').textContent = on ? 'Done' : 'Edit';
}
$('edit').addEventListener('click', () => setEditing(!$('grid').classList.contains('editing')));

function askToDelete(book) {
  $('confirm-text').textContent = `Delete “${book.title}” and your place in it from this device?`;
  $('confirm-yes').onclick = async () => {
    $('confirm').close();
    stats.name(book.id, book);
    await db.removeBook(book.id);
    pace.forget(book.id);
    const { [book.id]: _, ...sizes } = settings.sizes;
    remember({ sizes });
    showLibrary();
  };
  $('confirm').showModal();
}

// Shrinks the cover to a small JPEG so the library loads quickly.
async function thumbnail(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = make('canvas');
    canvas.width = 400;
    canvas.height = Math.round(400 * (img.naturalHeight / img.naturalWidth)) || 600;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
    return await jpeg.arrayBuffer();
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addFile(file) {
  const buffer = await file.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  const id = [...digest.subarray(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (await db.getBook(id)) throw new Error('Already on your shelf.');
  const epub = await Epub.open(buffer);
  const blob = epub.coverPath && await epub.blob(epub.coverPath);
  const cover = blob ? await thumbnail(blob) : null;
  epub.close();
  await db.addBook({ id, title: epub.title, author: epub.author, cover, added: Date.now() }, buffer);
}

$('add').addEventListener('click', () => $('file').click());
$('file').addEventListener('change', async () => {
  const files = [...$('file').files];
  if (!files.length) return;
  $('add').disabled = true;
  navigator.storage?.persist?.().catch(() => {});
  const problems = [];
  for (const [i, file] of files.entries()) {
    if (files.length > 1) toast(`Adding ${i + 1} of ${files.length}…`);
    try {
      await addFile(file);
    } catch (error) {
      const full = error?.name === 'QuotaExceededError';
      problems.push(`${file.name}: ${full ? 'Not enough storage space.' : error?.message ?? 'Could not be added.'}`);
    }
  }
  $('file').value = '';
  $('add').disabled = false;
  await showLibrary();
  const added = files.length - problems.length;
  if (problems.length) toast(problems.join('\n'));
  else toast(added === 1 ? 'Book added' : `${added} books added`);
});

// ---- Profile ----

async function showHome(tab) {
  $('tabs').hidden = false;
  $('library').hidden = tab !== 'library';
  $('profile').hidden = tab !== 'profile';
  for (const button of $('tabs').children) {
    if (button.dataset.home === tab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  scrollTo(0, 0);
  await (tab === 'profile' ? showProfile() : showLibrary());
}
for (const button of $('tabs').children) {
  button.addEventListener('click', () => showHome(button.dataset.home));
}

async function showProfile() {
  const shelf = new Map((await db.listBooks()).map((b) => [b.id, b]));
  const books = stats.ranked();
  const totals = stats.totals();
  $('no-stats').hidden = books.length > 0;
  $('stats').hidden = !books.length;
  if (!books.length) return;

  $('stat-time').textContent = duration(totals.ms);
  $('stat-words').textContent = totals.words.toLocaleString();
  $('stat-speed').textContent = totals.wpm ?? '–';
  $('stat-speed-note').textContent = totals.wpm ? 'words a minute' : 'words a minute, after a few more pages';

  const percent = (ms) => (ms / totals.ms < 0.01 ? 'Under 1%' : `${Math.round((ms / totals.ms) * 100)}%`);
  const rows = books.map((book) => {
    const title = book.title ?? shelf.get(book.id)?.title ?? 'Untitled';
    const details = [percent(book.ms), `${book.words.toLocaleString()} words`];
    if (book.wpm) details.push(`${book.wpm} a minute`);
    if (!shelf.has(book.id)) details.push('deleted');
    const row = make('li');
    row.dataset.slot = book.slot ?? 'other';
    const text = make('div');
    text.append(make('span', 'title', title), make('span', 'status', details.join(' · ')));
    row.append(make('i', `swatch-dot s${book.slot ?? 'other'}`), text, make('b', '', duration(book.ms)));
    return row;
  });
  $('stat-books').replaceChildren(...rows);

  const all = books.reduce((sum, b) => sum + b.ms, 0);
  const slices = books.filter((b) => Number.isInteger(b.slot)).sort((a, b) => a.slot - b.slot)
    .map((b) => ({ slot: b.slot, share: b.ms / all }));
  const rest = books.filter((b) => !Number.isInteger(b.slot)).reduce((sum, b) => sum + b.ms, 0);
  if (rest) slices.push({ slot: null, share: rest / all });
  $('other-key').hidden = !rest;

  // Tapping a slice picks out its book in the list.
  let picked = null;
  drawPie($('pie'), slices, ({ slot }) => {
    const name = String(slot ?? 'other');
    picked = picked === name ? null : name;
    for (const row of rows) row.classList.toggle('dim', picked !== null && row.dataset.slot !== picked);
    for (const slice of $('pie').children) slice.classList.toggle('dim', picked !== null && !slice.classList.contains(`s${picked}`));
  });
}

// ---- Reading ----

let openId = null;
let saveTimer;
let trail = []; // Places to go back to after following a link.
let turnsSinceJump = 0;
const pace = new Pace();
const stats = new Stats(pace.samples);
let uncounted = ''; // Why the last page didn't count towards reading speed: 'fast' or 'slow'

const reader = new Reader($('stage'), {
  onSwipe: turn,
  onMove(place, relaid) {
    recordTime();
    pace.startPage(!relaid && !reader.marking);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(savePlace, 300);
    showPosition(place);
    keepAwake();
  },
  onTap(x) {
    if ($('reader').classList.contains('menu-open')) setMenu(false);
    else if (x < 0.25) turn(-1);
    else if (x > 0.6) turn(1);
    else if (!reader.marking) setMenu(true);
  },
  onMark: addHighlight,
  onMarkTap: editHighlight,
  onLink(href, from) {
    const target = resolve(from, href);
    if (target?.external) {
      if (/^(https?|mailto):/.test(target.external)) window.open(target.external, '_blank', 'noopener');
      return;
    }
    const index = target ? reader.book.spineIndex(target.path) : -1;
    if (index < 0) { toast('That link doesn’t lead anywhere in this book.'); return; }
    jump(() => reader.show(index, target.hash ? { hash: target.hash } : {}));
  },
  onError(error) {
    console.error(error);
    toast('This chapter couldn’t be opened.');
  },
});

function savePlace() {
  clearTimeout(saveTimer);
  if (openId && reader.place) {
    return db.setPlace(openId, { ...reader.place, at: Date.now() })
      .catch(() => toast('Your place couldn’t be saved. The phone may be out of space.'));
  }
}

function turn(direction) {
  if (!reader.busy) {
    const reading = direction > 0 && reader.place?.percent < 1;
    uncounted = '';
    if (reading) {
      const ms = pace.elapsed;
      const words = reader.wordsOnPage;
      uncounted = pace.finishPage(openId, reader.charsOnPage);
      if (uncounted !== 'fast') {
        stats.add(openId, uncounted === 'timed' ? { words, timedWords: words, timedMs: ms } : { words });
      }
    }
  }
  if (direction > 0 && reader.place?.percent >= 1) toast('You’ve reached the end.');
  reader.turn(direction);
  if (trail.length && ++turnsSinceJump >= 5) {
    trail = [];
    showReturn();
  }
}

function showReturn() {
  const place = trail.at(-1);
  $('return').hidden = !place;
  $('reader').classList.toggle('can-return', Boolean(place));
  if (place) $('return').textContent = `Back to ${Math.floor(place.percent * 100)}%`;
}

// Moves somewhere else in the book and offers a way back.
async function jump(go) {
  trail.push(reader.place);
  turnsSinceJump = 0;
  await go();
  showReturn();
}
$('return').addEventListener('click', () => {
  const place = trail.pop();
  turnsSinceJump = 0;
  showReturn();
  if (place) reader.show(place.spine, { place });
});

function showPosition(place) {
  const entry = reader.book.toc[reader.tocIndexAt()];
  const percent = `${Math.floor(place.percent * 100)}%`;
  $('running-head').textContent = entry?.label ?? reader.book.title;
  showTime();
  showBookmark();
  $('percent').textContent = percent;
  $('seek').value = Math.round(place.percent * 1000);
  $('seek-label').textContent = `${entry?.label ?? reader.book.title} · ${percent}`;
}

// Bottom corner: time left in the chapter, or pages left if you tap it. Top bar: time left in the book.
function showTime() {
  const rate = pace.rate(openId);
  const needed = pace.pagesNeeded(openId);
  const book = reader.leftInBook;
  const chapter = reader.leftInChapter;
  const unit = reader.hasChapters ? 'chapter' : 'book';

  // With enough pages read, the only wait is the moment it takes to measure the book.
  const toGo = `${needed} page${needed === 1 ? '' : 's'} to go`;
  const reason = { fast: 'Too quick to count', slow: 'Long pause, not counted' }[uncounted] ?? 'Learning your speed';
  const waiting = needed ? `${reason}: ${toGo}` : 'Working out time left';
  const time = (left, name) => (rate && left ? `${duration(left.chars * rate)} left in ${name}` : null);
  let pages = 'Counting pages';
  if (chapter) {
    pages = chapter.pages < 1 ? `Last page in ${unit}`
      : `${chapter.pages} page${chapter.pages === 1 ? '' : 's'} left in ${unit}`;
  }

  $('pages-left').textContent = settings.foot === 'pages' ? pages : time(chapter, unit) ?? waiting;
  $('book-time').textContent = time(book, 'book') ?? (needed ? `Book time: ${toGo}` : waiting);
  $('time-left').textContent = (reader.hasChapters && time(chapter, unit)) || (rate ? pages : waiting);
  $('page-time').textContent = rate ? `About ${pageTime(rate * (reader.length / reader.pages))} a page`
    : 'Read at your normal pace to see time left';
}

$('pages-left').addEventListener('click', () => {
  remember({ foot: settings.foot === 'pages' ? 'time' : 'pages' });
  showTime();
});

// Only time spent looking at the page counts towards reading speed.
function recordTime() {
  const ms = openId ? pace.takeTime() : 0;
  if (ms) stats.add(openId, { ms });
}

function updateClock() {
  pace.setRunning(Boolean(openId) && !document.hidden && !document.querySelector('dialog[open]')
    && !$('reader').classList.contains('menu-open'));
  recordTime(); // iOS may close the app while it's hidden, so don't wait for the next page.
}

function setMenu(open) {
  $('reader').classList.toggle('menu-open', open);
  $('top-bar').inert = $('bottom-bar').inert = !open;
  updateClock();
}

async function openBook(id) {
  if (openId) return;
  openId = id;
  try {
    const [file, place, saved] = await Promise.all([db.getFile(id), db.getPlace(id), db.getNotes(id)]);
    if (!file) throw new Error('This book is no longer on your device.');
    const book = await Epub.open(file);
    trail = [];
    showReturn();
    notes = saved ?? { bookmarks: [], highlights: [] };
    reader.setMarks(notes.highlights);
    setMarking(false);
    uncounted = '';
    applySettings(); // Switches to this book's text size.
    $('bar-title').textContent = book.title;
    setMenu(false);
    $('library').hidden = $('profile').hidden = $('tabs').hidden = true;
    $('reader').hidden = false;
    await reader.open(book, place);
    if (!reader.place) throw new Error(`“${book.title}” couldn’t be opened. (${String(reader.failure).slice(0, 120)})`);
    localStorage.setItem('reading', id); // Only now, so a book that won't open isn't reopened next time.
    stats.add(id, {});
    stats.name(id, book);
    updateClock();
    book.countText().then(() => { if (reader.book === book) showTime(); }, console.error);
  } catch (error) {
    console.error(error);
    await closeBook();
    toast(error.message);
  }
}

async function closeBook() {
  await savePlace();
  recordTime();
  openId = null;
  updateClock();
  localStorage.removeItem('reading');
  reader.close();
  setMarking(false);
  letSleep();
  $('reader').hidden = true;
  await showHome('library');
}
$('close-book').addEventListener('click', closeBook);

$('seek').addEventListener('input', () => {
  $('seek-label').textContent = `${Math.floor($('seek').value / 10)}%`;
});
$('seek').addEventListener('change', () => {
  const fraction = $('seek').value / 1000;
  jump(() => reader.goToFraction(fraction));
});

// ---- Contents, bookmarks and highlights ----

let notes = { bookmarks: [], highlights: [] };

function saveNotes() {
  const inOrder = (a, b) => a.spine - b.spine || (a.offset ?? a.start) - (b.offset ?? b.start);
  notes.bookmarks.sort(inOrder);
  notes.highlights.sort(inOrder);
  db.setNotes(openId, notes).catch(() => toast('That couldn’t be saved. The phone may be out of space.'));
}

const chapterName = () => reader.book.toc[reader.tocIndexAt()]?.label ?? '';

function showBookmark() {
  const marked = notes.bookmarks.some((b) => reader.isShowing(b));
  $('ribbon').toggleAttribute('hidden', !marked);
  $('bookmark').setAttribute('aria-pressed', marked);
}

$('bookmark').addEventListener('click', () => {
  const others = notes.bookmarks.filter((b) => !reader.isShowing(b));
  if (others.length < notes.bookmarks.length) notes.bookmarks = others;
  else {
    const { spine, offset, exact, within, percent } = reader.place;
    const text = reader.textBetween(offset, offset + 120);
    notes.bookmarks.push({ spine, offset, exact, within, percent, text, chapter: chapterName() });
  }
  saveNotes();
  showBookmark();
});

// While marking, dragging highlights text. Tapping the page edges still turns pages.
function setMarking(on) {
  reader.marking = on;
  reader.markColor = settings.markColor;
  $('mark-bar').hidden = !on;
  if (on) pace.whole = false; // Time spent highlighting isn't reading speed.
}
$('highlight').addEventListener('click', () => {
  setMenu(false);
  setMarking(true);
});
$('mark-done').addEventListener('click', () => setMarking(false));

function addHighlight({ spine, start, end }) {
  // Joins up with any highlights it overlaps.
  const overlaps = (h) => h.spine === spine && h.start < end && start < h.end;
  for (const h of notes.highlights.filter(overlaps)) {
    start = Math.min(start, h.start);
    end = Math.max(end, h.end);
  }
  notes.highlights = notes.highlights.filter((h) => !overlaps(h));
  notes.highlights.push({
    spine, start, end, color: settings.markColor, text: reader.textBetween(start, end),
    chapter: chapterName(), percent: reader.place.percent,
  });
  saveNotes();
  reader.setMarks(notes.highlights);
}

function removeNote(kind, note) {
  notes[kind] = notes[kind].filter((n) => n !== note);
  saveNotes();
  reader.setMarks(notes.highlights);
  showBookmark();
}

function editHighlight(mark) {
  const showColor = () => {
    for (const swatch of document.querySelectorAll('.swatch')) {
      swatch.setAttribute('aria-pressed', swatch.dataset.color === mark.color);
    }
  };
  for (const swatch of document.querySelectorAll('.swatch')) {
    swatch.style.background = `var(--hl-${swatch.dataset.color})`;
    swatch.onclick = () => {
      mark.color = swatch.dataset.color;
      remember({ markColor: mark.color }); // New highlights use the last colour picked.
      reader.markColor = mark.color;
      saveNotes();
      reader.setMarks(notes.highlights);
      showColor();
    };
  }
  $('mark-delete').onclick = () => {
    $('mark-sheet').close();
    removeNote('highlights', mark);
  };
  $('mark-text').textContent = mark.text;
  showColor();
  $('mark-sheet').showModal();
  updateClock();
}

function leaveSheet(go) {
  $('toc').close();
  setMenu(false);
  jump(go);
}

function contentsItems() {
  const now = reader.tocIndexAt();
  return reader.book.toc.map((entry, i) => {
    const item = make('li');
    const button = make('button', '', entry.label);
    button.style.paddingLeft = `${Math.min(entry.depth, 4) * 18}px`;
    if (i === now) button.setAttribute('aria-current', 'true');
    button.addEventListener('click', () =>
      leaveSheet(() => reader.show(entry.spine, entry.hash ? { hash: entry.hash } : {})));
    item.append(button);
    return item;
  });
}

function noteItems(kind) {
  return notes[kind].map((note) => {
    const item = make('li', 'note');
    const go = make('button', 'go');
    const quote = make('q');
    if (kind === 'highlights') {
      const mark = make('mark', '', note.text);
      mark.style.background = `var(--hl-${note.color})`;
      quote.append(mark);
    } else quote.textContent = note.text ? `${note.text}…` : 'Picture';
    go.append(quote, make('small', '', [note.chapter, `${Math.floor(note.percent * 100)}%`].filter(Boolean).join(' · ')));
    const { spine, percent } = note;
    const place = kind === 'highlights'
      ? { spine, percent, offset: note.start, exact: true, within: 0 }
      : { spine, percent, offset: note.offset, exact: note.exact, within: note.within };
    go.addEventListener('click', () => leaveSheet(() => reader.show(spine, { place })));
    const remove = make('button', 'icon-btn');
    remove.setAttribute('aria-label', kind === 'highlights' ? 'Delete highlight' : 'Delete bookmark');
    remove.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-close"/></svg>';
    remove.addEventListener('click', () => {
      removeNote(kind, note);
      showTab(kind);
    });
    item.append(go, remove);
    return item;
  });
}

const NONE = {
  contents: 'This book doesn’t include a table of contents.',
  bookmarks: 'No bookmarks yet. Tap the middle of a page, then the bookmark at the top.',
  highlights: 'No highlights yet. Tap the middle of a page, then the pen at the top.',
};

function showTab(tab) {
  for (const button of $('toc-tabs').children) button.setAttribute('aria-pressed', button.dataset.tab === tab);
  const items = tab === 'contents' ? contentsItems() : noteItems(tab);
  $('toc-list').replaceChildren(...(items.length ? items : [make('li', 'none', NONE[tab])]));
}
$('toc-tabs').addEventListener('click', (e) => {
  if (e.target.dataset.tab) showTab(e.target.dataset.tab);
});

$('open-toc').addEventListener('click', () => {
  showTab('contents');
  $('toc').showModal();
  updateClock();
  $('toc-list').querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
});

$('open-look').addEventListener('click', () => {
  setMenu(false); // Leaves the page visible while you try settings.
  $('look').showModal();
  updateClock();
  $('fonts').querySelector('[aria-pressed="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
});

document.addEventListener('keydown', (e) => {
  if (!openId || document.querySelector('dialog[open]') || e.target === $('seek')) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') turn(1);
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') turn(-1);
  else if (e.key === 'Escape' && reader.marking) setMarking(false);
  else if (e.key === 'Escape') setMenu(!$('reader').classList.contains('menu-open'));
});

// Keeps the screen on while reading, until ten minutes pass without a page turn.
let wakeLock = null;
let sleepTimer;
async function keepAwake() {
  clearTimeout(sleepTimer);
  sleepTimer = setTimeout(letSleep, 10 * 60 * 1000);
  if (wakeLock || !navigator.wakeLock || document.hidden) return;
  wakeLock = 'asking';
  try {
    const lock = await navigator.wakeLock.request('screen');
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
    if (!openId) letSleep();
  } catch { wakeLock = null; }
}
function letSleep() {
  clearTimeout(sleepTimer);
  wakeLock?.release?.();
  wakeLock = null;
}

// iOS can close a background app without warning, so save the moment it's hidden.
document.addEventListener('visibilitychange', () => {
  updateClock();
  if (document.hidden) savePlace();
  else if (openId) keepAwake();
});
addEventListener('pagehide', savePlace);

// ---- Start ----

// Offline support and updates, set up first so that a bad book can't block a fix.
// Off during local testing unless the address ends in ?offline.
if ('serviceWorker' in navigator && (location.hostname !== 'localhost' || location.search === '?offline')) {
  navigator.serviceWorker.register('sw.js').catch(console.warn);
}

applySettings();
const lastRead = localStorage.getItem('reading');
localStorage.removeItem('reading'); // Set again once the book has opened.
if (lastRead && await db.getBook(lastRead)) await openBook(lastRead);
else await showHome('library');


