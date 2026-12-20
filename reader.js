// Shows one chapter at a time as side-by-side pages and keeps track of the reading position.
//
// The chapter is laid out in CSS columns, one screen wide each, inside a shadow root so a
// book's styles can't touch the app. Changing page scrolls sideways by one screen.
//
// There are two copies of the chapter: `main`, and a `ghost` that shows the old page while a
// page is being turned. Going forward, the ghost folds away to uncover main. Going back, main
// unfolds over the ghost.
//
// Places, bookmarks and highlights are stored as character offsets in the chapter, not page
// numbers, so they survive changes of font, size and orientation.

const BOOK_CSS = `
  .layer { position: absolute; inset: 0; overflow: hidden; background: var(--paper); }
  .ghost { visibility: hidden; pointer-events: none; }
  .ghost.up { visibility: visible; }
  .turner { z-index: 1; }
  .spacer { position: absolute; top: 0; width: 1px; height: 1px; }
  .marks { position: absolute; top: 0; left: 0; }
  .marks i { position: absolute; border-radius: 2px; }

  /* The turning page: its blank back, a shadow on the page beneath, and one on the page itself. */
  .fold { position: absolute; top: -200px; bottom: -200px; left: 0; z-index: 2; pointer-events: none; display: none; will-change: transform; }
  .fold.up { display: block; }
  .back {
    width: 100%; transform-origin: 0 0;
    background: linear-gradient(to right,
      color-mix(in srgb, var(--paper) 93%, var(--ink)), color-mix(in srgb, var(--paper) 98%, var(--ink)) 35%,
      color-mix(in srgb, var(--paper) 95%, var(--ink)) 70%, color-mix(in srgb, var(--paper) 80%, var(--ink)));
  }
  .beneath { width: 30px; background: linear-gradient(to right, rgb(0 0 0 / 0.26), rgb(0 0 0 / 0.08) 40%, transparent); }
  .ahead { width: 22px; margin-left: -22px; background: linear-gradient(to left, rgb(0 0 0 / 0.2), transparent); }

  .bk-html {
    position: relative !important; z-index: 1;
    box-sizing: border-box !important; width: 100% !important; height: 100% !important;
    margin: 0 !important; padding: 0 var(--m) !important; border: 0 !important;
    columns: auto var(--cols) !important; column-gap: calc(2 * var(--m)) !important; column-fill: auto !important;
    font-size: var(--fs) !important; line-height: var(--lh); color: var(--ink);
    background: none !important; overflow-wrap: break-word;
    -webkit-hyphens: auto; hyphens: auto;
    -webkit-text-size-adjust: 100%; text-size-adjust: 100%;
  }
  .bk-body {
    margin: 0 !important; padding: 0 !important; width: auto !important; max-width: none !important;
    height: auto !important; position: static !important; columns: auto !important; background: none !important;
  }
  .bk-body, .bk-body :is(p, li, dd, dt, div, blockquote, section) { line-height: var(--lh) !important; }
  .bk-body :is(h1, h2, h3, h4, h5, h6) {
    line-height: 1.25 !important; break-after: avoid; -webkit-hyphens: none; hyphens: none;
  }
  :where(.bk-body h1) { font-size: min(2em, max(1em, 18vw)); }
  :where(.bk-body h2) { font-size: min(1.5em, max(1em, 18vw)); }
  .bk-body p { orphans: 2; widows: 2; }
  .bk-body :is(img, svg) {
    max-width: 100% !important; max-height: calc(var(--ph) * 0.96) !important; break-inside: avoid; object-fit: contain;
  }
  .bk-body img { height: auto; }
  .bk-body :is(p, div):has(> :is(img, svg):only-child) { text-indent: 0 !important; }
  .bk-body :is(pre, code) { white-space: pre-wrap !important; overflow-wrap: anywhere; }
  .bk-body table { max-width: 100%; }
  .bk-body :is(td, th) { overflow-wrap: anywhere; }
  .bk-body a[href] { color: var(--accent) !important; }
  .bk-body img:not([src]) { display: none !important; }
  .recolor .bk-html, .recolor .bk-body { color: var(--ink) !important; }
  .recolor .bk-body :not(a[href], a[href] *, svg *) { color: inherit !important; }
  .recolor .bk-body :not(img, svg, svg *) { background-color: transparent !important; }
  .refont .bk-body, .refont .bk-body :not(pre, code, kbd, samp, pre *, code *, svg *) {
    font-family: var(--font) !important;
  }
`;

const LAYER = '<div class="marks"></div><div class="bk-html"></div><div class="spacer"></div>';
const BLOCKS = 'p,li,h1,h2,h3,h4,h5,h6,div,blockquote,td,th,dd,dt,pre,section,figcaption';
const TURN_MS = 460;

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
// Pages only need a picture's dimensions, which are known once it has loaded.
const loaded = (img) => img.complete || new Promise((done) => { img.onload = img.onerror = done; });

export class Reader {
  // callbacks: onMove, onSwipe, onTap, onLink, onMark, onMarkTap, onError
  constructor(stage, callbacks) {
    this.stage = stage;
    this.on = callbacks;
    this.page = 0;
    this.pages = 1;
    this.job = 0;
    this.marks = [];
    this.marking = false; // True while dragging highlights text instead of turning pages
    this.markColor = 'yellow';

    const root = stage.attachShadow({ mode: 'open' });
    root.innerHTML = `<div class="book">
      <div class="layer main">${LAYER}</div><div class="layer ghost" aria-hidden="true">${LAYER}</div>
      <div class="fold beneath"></div><div class="fold ahead"></div><div class="fold back"></div></div>`;
    this.root = root;
    this.frameEl = root.querySelector('.book');
    this.main = root.querySelector('.main');
    this.ghost = root.querySelector('.ghost');
    this.html = this.main.querySelector('.bk-html');
    this.spacer = this.main.querySelector('.spacer');
    this.folds = Object.fromEntries(['beneath', 'ahead', 'back'].map((n) => [n, root.querySelector(`.${n}`)]));
    this.ownSheet = new CSSStyleSheet();
    this.ownSheet.replaceSync(BOOK_CSS);
    this.fontSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.fontSheet];

    new ResizeObserver(() => this.relayout()).observe(stage);
    document.fonts?.addEventListener('loadingdone', () => this.relayout());
    this.#listen();
  }

  // ---- Opening and moving around ----

  async open(book, place) {
    this.book = book;
    this.fontCount = -1;
    this.failure = null;
    const spine = Math.min(place?.spine ?? this.#step(-1, 1), book.spine.length - 1);
    await this.show(spine, place ? { place } : {});
  }

  close() {
    this.job++;
    this.#endFlip();
    this.#dropGhost();
    clearTimeout(this.ghostTimer);
    this.book?.close();
    this.book = null;
    this.body = null;
    this.place = null;
    this.marks = [];
    this.main.querySelector('.marks').replaceChildren();
    this.html.replaceChildren();
    this.fontSheet.replaceSync('');
  }

  // Next chapter in the given direction, skipping ones the book marks as out of sequence.
  #step(from, direction) {
    const { spine } = this.book;
    let i = from + direction;
    while (spine[i] && !spine[i].linear) i += direction;
    return spine[i] ? i : -1;
  }

  // target: { place } | { hash } | { fraction } | { last: true } | {} for the first page
  // direction: 1 or -1 to turn the page into the chapter, otherwise it fades in
  async show(index, target = {}, direction = 0) {
    const job = ++this.job;
    const book = this.book;
    this.busy = true;
    try {
      const chapter = await book.chapter(index);
      if (job !== this.job) return;
      const images = [...chapter.body.querySelectorAll('img[src]')];
      await Promise.race([Promise.allSettled(images.map(loaded)), wait(1500)]);
      if (job !== this.job) return;

      const turning = direction !== 0 && !calm.matches;
      if (!turning) this.#endFlip();
      else if (!this.flip) this.#beginFlip(direction);

      this.main.getAnimations().forEach((a) => a.cancel());
      this.index = index;
      this.body = chapter.body;
      this.html.className = `bk-html ${chapter.htmlClass}`;
      this.html.lang = book.language;
      this.root.adoptedStyleSheets = [...chapter.sheets, this.ownSheet];
      if (this.fontCount !== book.fontFaces.size) {
        this.fontCount = book.fontFaces.size;
        this.fontSheet.replaceSync([...book.fontFaces].join('\n'));
      }
      this.html.replaceChildren(chapter.body);
      for (const img of images) {
        if (!img.complete) img.addEventListener('load', () => this.relayout(), { once: true });
      }
      this.#indexText();
      this.#measure();

      let page = 0;
      if (target.last) page = this.pages - 1;
      else if (target.hash) page = this.#pageOfHash(target.hash);
      else if (target.fraction !== undefined) page = Math.floor(target.fraction * this.pages);
      else if (target.place) page = this.#pageOfPlace(target.place);
      this.#settle(page);
      if (target.place) this.place = { ...target.place, spine: index };
      if (turning) this.#runFlip(true);
      else if (!calm.matches) this.main.animate([{ opacity: 0 }, { opacity: 1 }], 140);
      this.#planGhost();

      for (const near of [this.#step(index, 1), this.#step(index, -1)]) {
        if (near >= 0) book.chapter(near).catch(() => {});
      }
    } catch (error) {
      if (job === this.job) {
        this.#endFlip();
        this.failure = error;
        this.on.onError(error);
      }
    } finally {
      if (job === this.job) this.busy = false;
    }
  }

  async turn(direction) {
    if (!this.book || this.busy) return;
    // A page already being dragged carries on from where the finger left it.
    const dragged = this.flip?.direction === direction && this.flip.held;
    if (!dragged) this.#endFlip();

    const page = this.page + direction;
    if (page >= 0 && page < this.pages) {
      if (!dragged && !calm.matches) this.#beginFlip(direction);
      this.#settle(page);
      if (this.flip) this.#runFlip(true);
      return;
    }
    const next = this.#step(this.index, direction);
    if (next < 0) {
      if (this.flip) this.#runFlip(false);
      return;
    }
    await this.show(next, direction < 0 ? { last: true } : {}, direction);
  }

  goToFraction(fraction) {
    const { spine } = this.book;
    let index = spine.findLastIndex((s) => s.linear && s.start <= fraction);
    if (index < 0) index = this.#step(-1, 1);
    const within = (fraction - spine[index].start) / spine[index].share;
    return this.show(index, { fraction: Math.min(0.9999, Math.max(0, within)) });
  }

  #fractionAt(page) {
    const { start, share } = this.book.spine[this.index];
    const atEnd = page === this.pages - 1 && this.#step(this.index, 1) < 0;
    return atEnd ? 1 : start + share * (page / this.pages);
  }

  // The contents entry for a page of this chapter.
  tocIndexAt(page = this.page) {
    let best = -1;
    this.book.toc.forEach((entry, i) => {
      if (entry.spine > this.index || (best >= 0 && entry.spine < this.book.toc[best].spine)) return;
      if (entry.spine === this.index && entry.hash && this.#pageOfHash(entry.hash) > page) return;
      best = i;
    });
    return best;
  }

  // ---- Layout ----

  applySettings({ font, size, margin, spacing, recolor }) {
    const { style } = this.stage;
    style.setProperty('--fs', `${size}px`);
    style.setProperty('--m', `${margin}px`);
    style.setProperty('--lh', spacing);
    style.setProperty('--font', font || 'inherit');
    this.frameEl.classList.toggle('refont', Boolean(font));
    this.frameEl.classList.toggle('recolor', recolor);
    this.relayout();
  }

  relayout() {
    if (!this.book || !this.body || !this.place || this.busy) return;
    const { place } = this;
    this.#endFlip();
    this.#measure();
    this.#settle(this.#pageOfPlace(place), true);
    this.place = place; // Keep the original place, so repeated changes don't drift.
    this.#planGhost();
  }

  #measure() {
    const { main } = this;
    this.#dropGhost();
    this.stage.style.setProperty('--cols', main.clientWidth >= 700 ? 2 : 1);
    this.stage.style.setProperty('--ph', `${main.clientHeight}px`);
    this.width = main.getBoundingClientRect().width || 1; // Exact, so rounding can't add up over pages.
    this.spacer.style.display = 'none';
    this.main.querySelector('.marks').replaceChildren();
    this.pages = Math.max(1, Math.ceil((main.scrollWidth - 2) / this.width));
    // Columns end one margin short of a full screen; the spacer lets the last page scroll fully in.
    this.spacer.style.left = `${this.pages * this.width - 1}px`;
    this.spacer.style.display = '';
    this.#drawMarks();
  }

  #settle(page, relaid = false) {
    this.page = Math.min(this.pages - 1, Math.max(0, page));
    this.main.scrollLeft = this.page * this.width;
    this.place = this.#currentPlace();
    try { this.on.onMove(this.place, relaid); } catch (error) { console.error(error); }
  }

  // ---- Turning the page ----

  #dropGhost() {
    this.ghostReady = false;
    this.ghost.replaceChildren();
  }

  // Copies the chapter ahead of time, once things are still, so turns start instantly.
  #planGhost() {
    clearTimeout(this.ghostTimer);
    this.ghostTimer = setTimeout(() => {
      if (this.flip) this.#planGhost();
      else if (this.body) this.#readyGhost();
    }, 250);
  }

  #readyGhost() {
    if (!this.ghostReady) {
      this.ghost.replaceChildren(...[...this.main.children].map((n) => n.cloneNode(true)));
      this.ghostReady = true;
    }
    this.ghost.scrollLeft = this.page * this.width;
  }

  // Puts the ghost, showing the current page, in place so that main can move to the new one.
  #beginFlip(direction) {
    this.#readyGhost();
    const turner = direction > 0 ? this.ghost : this.main;
    this.flip = { direction, turner };
    this.ghost.classList.add('up');
    turner.classList.add('turner');
    for (const fold of Object.values(this.folds)) fold.classList.add('up');
    this.#bend(direction > 0 ? this.width : -this.width);
  }

  // `edge` is where the page's free edge is: at the right when flat, one width off to the left
  // when fully turned. The paper folds halfway between its edge and where the edge began.
  #bend(edge) {
    const { width, folds, flip } = this;
    flip.edge = Math.min(width, Math.max(-width, edge));
    const fold = (width + flip.edge) / 2;
    flip.turner.style.clipPath = `inset(0 ${width - fold}px 0 0)`;
    folds.back.style.transform = `translateX(${flip.edge}px) scaleX(${(fold - flip.edge + 1) / width})`;
    folds.beneath.style.transform = `translateX(${fold}px)`;
    folds.ahead.style.transform = `translateX(${flip.edge}px)`;
    // Shadows ease in and out, so nothing pops at the start or end.
    const strength = Math.min(1, (width - Math.abs(flip.edge)) / (width * 0.25));
    folds.beneath.style.opacity = folds.ahead.style.opacity = strength;
  }

  // Finishes the turn, or lets the page fall back.
  #runFlip(complete) {
    const { flip, width } = this;
    const from = flip.edge;
    const to = (flip.direction > 0) === complete ? -width : width;
    const length = Math.max(140, TURN_MS * (Math.abs(to - from) / (2 * width)));
    const held = flip.held;
    flip.held = false;
    const ease = held ? (t) => 1 - (1 - t) ** 2 : (t) => 0.5 - Math.cos(Math.PI * t) / 2;
    let began = null;
    const step = (now) => {
      if (this.flip !== flip) return;
      began ??= now;
      const t = Math.min(1, (now - began) / length);
      this.#bend(from + (to - from) * ease(t));
      if (t < 1) requestAnimationFrame(step);
      else this.#endFlip();
    };
    requestAnimationFrame(step);
    this.flipTimer = setTimeout(() => { if (this.flip === flip) this.#endFlip(); }, length + 200);
  }

  #endFlip() {
    clearTimeout(this.flipTimer);
    if (!this.flip) return;
    this.flip.turner.style.clipPath = '';
    this.flip.turner.classList.remove('turner');
    this.flip = null;
    this.ghost.classList.remove('up');
    for (const fold of Object.values(this.folds)) fold.classList.remove('up');
    this.main.style.visibility = '';
    this.main.scrollLeft = this.page * this.width;
  }

  // Follows the finger.
  #dragPage(dx) {
    const direction = dx < 0 ? 1 : -1;
    const page = this.page + direction;
    if (this.flip?.direction !== direction || !this.flip.held) {
      this.#endFlip();
      if (page < 0) return; // The previous chapter turns in once the finger lifts.
      this.#beginFlip(direction);
      this.flip.held = true;
      // Past the chapter's last page there's only blank paper until the next one is ready.
      if (page < this.pages) this.main.scrollLeft = page * this.width;
      else this.main.style.visibility = 'hidden';
    }
    this.#bend((direction > 0 ? this.width : -this.width) + dx * 2);
  }

  // ---- Places in the text ----

  #indexText() {
    this.texts = [];
    this.length = 0;
    const walker = document.createTreeWalker(this.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.data.trim()) continue;
      this.texts.push({ node, start: this.length });
      this.length += node.length;
    }
  }

  #pageAt(x) {
    const offset = x - this.main.getBoundingClientRect().left + this.main.scrollLeft;
    return Math.floor((offset + 1) / this.width);
  }

  // Index in `texts` of the piece of text holding a character.
  #textAt(offset) {
    let low = 0;
    let high = this.texts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.texts[middle].start <= offset) low = middle; else high = middle - 1;
    }
    return low;
  }

  // Where a character is on screen, or the next visible one if it's hidden or a collapsed space.
  #rectOfOffset(offset) {
    const range = document.createRange();
    let tries = 60;
    for (let t = this.#textAt(offset); t < this.texts.length && tries > 0; t++) {
      const { node, start } = this.texts[t];
      for (let i = Math.max(0, offset - start); i < node.length && tries-- > 0; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getClientRects()[0];
        if (rect?.width) return rect;
      }
    }
    return null;
  }

  #pageOfOffset(offset) {
    const rect = this.#rectOfOffset(offset);
    return rect ? this.#pageAt(rect.left) : -1;
  }

  // First offset from `low` up to `high` that passes the test; all later ones must pass too.
  #firstOffset(low, high, passes) {
    while (low < high) {
      const middle = (low + high) >> 1;
      if (passes(middle)) high = middle; else low = middle + 1;
    }
    return low;
  }

  // The first character on a page.
  #offsetOfPage(page) {
    return this.#firstOffset(0, this.length, (offset) => this.#pageOfOffset(offset) >= page);
  }

  get #pageEnd() {
    return this.page + 1 < this.pages ? this.#offsetOfPage(this.page + 1) : this.length;
  }

  // Amounts of text, in characters, for estimating reading time.
  get charsOnPage() {
    return this.#pageEnd - this.#offsetOfPage(this.page);
  }

  get wordsOnPage() {
    const text = this.textBetween(this.#offsetOfPage(this.page), this.#pageEnd);
    return text.split(' ').filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
  }

  // Whether the book's contents list divides it into chapters.
  get hasChapters() {
    return this.book.toc.length > 1;
  }

  // Text and pages left until the next entry in the contents, which may be further down this
  // file or several files on. Without chapters, or in the last one, it's until the book ends.
  // Null until the book's text has been counted.
  get leftInChapter() {
    let next = null;
    let nextFile = this.book.spine.length;
    for (const { spine, hash } of this.hasChapters ? this.book.toc : []) {
      if (spine > this.index) nextFile = Math.min(nextFile, spine);
      else if (spine === this.index && hash) {
        const page = this.#pageOfHash(hash);
        if (page > this.page && (!next || page < next.page)) next = { page, hash };
      }
    }
    if (!next) return this.#leftUntil(nextFile);
    const offset = this.#offsetOfHash(next.hash);
    const startsPage = offset <= this.#offsetOfPage(next.page);
    return { chars: offset - this.place.offset, pages: next.page - this.page - (startsPage ? 1 : 0) };
  }

  get leftInBook() {
    return this.#leftUntil(this.book.spine.length);
  }

  #leftUntil(file) {
    const later = this.book.spine.slice(this.index + 1, file).filter((s) => s.linear);
    if (later.some((s) => s.chars === undefined)) return null;
    const perPage = Math.max(1, this.length / this.pages);
    return {
      chars: later.reduce((sum, s) => sum + s.chars, this.length - this.place.offset),
      // Files not laid out yet are estimated from how much text fits on a page in this one.
      pages: later.reduce((sum, s) => sum + Math.ceil(s.chars / perPage), this.pages - this.page - 1),
    };
  }

  #currentPlace() {
    const offset = this.#offsetOfPage(this.page);
    return {
      spine: this.index,
      offset,
      // False on pages with no text, such as full-page pictures.
      exact: offset < this.length && this.#pageOfOffset(offset) === this.page,
      within: this.page / this.pages,
      percent: this.#fractionAt(this.page),
    };
  }

  #pageOfPlace(place) {
    const page = place.exact ? this.#pageOfOffset(place.offset) : -1;
    return page >= 0 ? page : Math.round((place.within ?? 0) * this.pages);
  }

  #pageOfHash(hash) {
    const id = CSS.escape(hash);
    const el = this.body.id === hash ? this.body : this.body.querySelector(`#${id}, a[name="${id}"]`);
    const rect = el?.getClientRects()[0];
    return rect ? this.#pageAt(rect.left) : 0;
  }

  // The first character in or after the element a link points to.
  #offsetOfHash(hash) {
    const id = CSS.escape(hash);
    const el = this.body.querySelector(`#${id}, a[name="${id}"]`);
    const after = this.texts.find(({ node }) =>
      el && el.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
    return after?.start ?? this.length;
  }

  // Whether a saved place is on the page being shown.
  isShowing(place) {
    return place.spine === this.index && this.#pageOfPlace(place) === this.page;
  }

  // ---- Highlights ----

  // marks: [{ spine, start, end, color }]
  setMarks(marks) {
    this.marks = marks;
    if (this.body) this.#drawMarks();
  }

  // Draws coloured boxes behind the text. `extra` is a highlight still being dragged out.
  #drawMarks(extra) {
    const holder = this.main.querySelector('.marks');
    const box = this.main.getBoundingClientRect();
    const boxes = [];
    for (const mark of [...this.marks, ...(extra ? [extra] : [])]) {
      if (mark.spine !== this.index) continue;
      for (const [node, from, to] of this.#pieces(mark.start, mark.end)) {
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        for (const rect of range.getClientRects()) {
          if (!rect.width) continue;
          const i = document.createElement('i');
          i.style.cssText = `left:${rect.left - box.left + this.main.scrollLeft}px;top:${rect.top - box.top}px;`
            + `width:${rect.width}px;height:${rect.height}px;background:var(--hl-${mark.color})`;
          boxes.push(i);
        }
      }
    }
    holder.replaceChildren(...boxes);
    if (this.ghostReady && !extra) this.ghost.querySelector('.marks').replaceWith(holder.cloneNode(true));
  }

  // The stretches of text nodes between two offsets.
  #pieces(start, end) {
    const pieces = [];
    for (let t = this.#textAt(start); t < this.texts.length && this.texts[t].start < end; t++) {
      const { node, start: at } = this.texts[t];
      const from = Math.max(0, start - at);
      const to = Math.min(node.length, end - at);
      if (from < to) pieces.push([node, from, to]);
    }
    return pieces;
  }

  // The words between two offsets, with a space where one paragraph meets the next.
  textBetween(start, end) {
    let text = '';
    let block = null;
    for (const [node, from, to] of this.#pieces(start, end)) {
      const here = node.parentElement.closest(BLOCKS);
      if (block && here !== block) text += ' ';
      block = here;
      text += node.data.slice(from, to);
    }
    return text.replace(/\s+/g, ' ').trim();
  }

  // The character at a point on the page, or the next one after it in reading order.
  #offsetAtPoint(x, y) {
    const { left } = this.main.getBoundingClientRect();
    const column = this.width / (this.main.clientWidth >= 700 ? 2 : 1);
    const columnOf = (at) => Math.floor((at - left + 1) / column);
    return this.#firstOffset(this.#offsetOfPage(this.page), this.#pageEnd, (offset) => {
      const rect = this.#rectOfOffset(offset);
      if (!rect) return true;
      if (columnOf(rect.left) !== columnOf(x)) return columnOf(rect.left) > columnOf(x);
      if (rect.top > y) return true;
      return rect.bottom >= y && rect.right > x;
    });
  }

  // Widens a selection to whole words.
  #wholeWords(a, b) {
    let start = Math.min(a, b);
    let end = Math.min(this.length, Math.max(a, b) + 1);
    const inWord = (offset) => {
      const { node, start: at } = this.texts[this.#textAt(offset)];
      return /\S/.test(node.data[offset - at] ?? ' ');
    };
    const block = (offset) => this.texts[this.#textAt(offset)].node.parentElement.closest(BLOCKS);
    while (start < end && !inWord(start)) start++;
    while (end > start && !inWord(end - 1)) end--;
    if (start === end) return null;
    while (start > 0 && inWord(start - 1) && block(start - 1) === block(start)) start--;
    while (end < this.length && inWord(end) && block(end) === block(end - 1)) end++;
    return { start, end };
  }

  #markAtPoint(x, y) {
    if (!this.texts.length || !this.marks.some((m) => m.spine === this.index)) return null;
    const offset = this.#offsetAtPoint(x, y);
    const rect = offset < this.length && this.#rectOfOffset(offset);
    if (!rect || x < rect.left - 6 || x > rect.right + 6 || y < rect.top - 4 || y > rect.bottom + 4) return null;
    return this.marks.find((m) => m.spine === this.index && m.start <= offset && offset < m.end) ?? null;
  }

  // ---- Touch and mouse ----

  #listen() {
    const { stage } = this;
    let start = null;
    let dragged = false;
    let picked = null;

    stage.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      dragged = false;
      picked = null;
      start = { x: e.clientX, y: e.clientY, at: e.timeStamp, marking: this.marking };
    });
    stage.addEventListener('pointermove', (e) => {
      if (!start || !e.isPrimary || this.busy || !this.body) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!dragged) {
        if (start.marking ? Math.hypot(dx, dy) < 6 : Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy)) return;
        dragged = true;
        stage.setPointerCapture(e.pointerId);
        this.#endFlip();
        if (start.marking && this.texts.length) start.offset = this.#offsetAtPoint(start.x, start.y);
      }
      if (!start.marking) {
        if (!calm.matches) this.#dragPage(dx);
      } else if (start.offset !== undefined) {
        picked = this.#wholeWords(start.offset, this.#offsetAtPoint(e.clientX, e.clientY));
        this.#drawMarks(picked && { ...picked, spine: this.index, color: this.markColor });
      }
    });
    const finish = (e) => {
      if (!start || !e.isPrimary) return;
      const { marking, at, x } = start;
      const dx = e.clientX - x;
      start = null;
      if (!dragged || !this.book) return;
      if (marking) {
        if (picked && e.type === 'pointerup') this.on.onMark({ ...picked, spine: this.index });
        else this.#drawMarks();
        return;
      }
      if (this.busy) return;
      const enough = Math.abs(dx) > (e.timeStamp - at < 300 ? 25 : this.width * 0.25);
      if (e.type === 'pointerup' && enough) this.on.onSwipe(dx < 0 ? 1 : -1);
      else if (this.flip) this.#runFlip(false);
    };
    stage.addEventListener('pointerup', finish);
    stage.addEventListener('pointercancel', finish);

    stage.addEventListener('click', (e) => {
      e.preventDefault();
      if (dragged) { dragged = false; return; }
      if (!this.book) return;
      if (!this.place) { this.on.onTap(0.5); return; }
      const link = e.composedPath().find((n) => n.localName === 'a' && n.hasAttribute('href'));
      const mark = !link && !this.flip && this.#markAtPoint(e.clientX, e.clientY);
      if (link && !this.marking) this.on.onLink(link.getAttribute('href'), this.book.spine[this.index].path);
      else if (mark) this.on.onMarkTap(mark);
      else this.on.onTap((e.clientX - stage.getBoundingClientRect().left) / stage.clientWidth);
    });
  }
}
