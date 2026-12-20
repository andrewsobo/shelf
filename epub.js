// Opens an EPUB: metadata, reading order, table of contents, and cleaned-up chapters.

import { Zip } from './zip.js';

const XLINK = 'http://www.w3.org/1999/xlink';
const BASE = 'http://epub.invalid/';
// Font scrambling is not copy protection; any other encryption is.
const FONT_SCRAMBLING = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];
const REMOVED = 'script,noscript,iframe,frame,object,embed,link,meta,base,style,template,audio,video,form,title';

const all = (node, name) => [...node.getElementsByTagNameNS('*', name)];
const first = (node, name) => node.getElementsByTagNameNS('*', name)[0];
const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

function decode(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

// Resolves a link inside the book to { path, hash }, or { external } for web links.
export function resolve(from, href) {
  let url;
  try {
    url = new URL(href.trim(), BASE + from.split('/').map(encodeURIComponent).join('/'));
  } catch { return null; }
  if (url.origin + '/' !== BASE) return { external: url.href };
  return { path: decode(url.pathname.slice(1)), hash: decode(url.hash.slice(1)) };
}

function parseXml(text) {
  return new DOMParser().parseFromString(text.replace(/^﻿/, ''), 'application/xml');
}

// Chapters should be valid XHTML. Many are not, so fall back to the forgiving HTML parser.
function parseChapter(text) {
  const source = text.replace(/^﻿/, '').trimStart();
  const strict = new DOMParser().parseFromString(source, 'application/xhtml+xml');
  // Without its namespace line, even tidy XHTML comes out as plain data with no styles.
  const known = /^http:\/\/www\.w3\.org\/(1999\/xhtml|2000\/svg)$/.test(strict.documentElement?.namespaceURI ?? ''); // Safari may give no element at all
  if (known && !first(strict, 'parsererror')) return strict;
  const voids = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
  const expanded = source
    .replace(/^<\?xml[^>]*\?>/, '')
    .replace(/<([a-z][\w:-]*)((?:\s[^<>]*?)?)\/>/gi, (tag, name, attrs) =>
      voids.test(name) ? tag : `<${name}${attrs}></${name}>`);
  return new DOMParser().parseFromString(expanded, 'text/html');
}

// Converts fixed sizes to multiples of the reader's own text size.
// Percentages and em already follow it.
const UNITS = { px: 16, pt: 12, pc: 1, in: 1 / 6, cm: 2.54 / 6, mm: 25.4 / 6, q: 101.6 / 6, rem: 1 }; // Normal text in each unit
const NAMED = {
  'xx-small': 0.5625, 'x-small': 0.625, small: 0.8125, medium: 1,
  large: 1.125, 'x-large': 1.5, 'xx-large': 2, 'xxx-large': 3,
};
const FONT_TAG = ['x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large']; // <font size="1"> to "7"

function scalableSize(size) {
  const match = /^([\d.]+)(px|pt|pc|in|cm|mm|q|rem)$/i.exec(size);
  const ratio = match ? match[1] / UNITS[match[2].toLowerCase()] : NAMED[size.toLowerCase()];
  // Text bigger than its surroundings, such as headings, stops growing once it would fill the screen.
  if (ratio !== undefined) {
    const scaled = `calc(var(--fs) * ${ratio.toFixed(3)})`;
    return ratio > 1 ? `min(${scaled}, max(var(--fs), 18vw))` : scaled;
  }
  const relative = /^([\d.]+)(em|%)$/i.exec(size);
  const times = relative ? relative[1] / (relative[2] === '%' ? 100 : 1) : 0;
  return times > 1 ? `min(${times}em, max(1em, 18vw))` : null;
}

function scaleFont(style) {
  const size = scalableSize(style.fontSize);
  if (size) style.setProperty('font-size', size, style.getPropertyPriority('font-size'));
}

export class Epub {
  static async open(buffer) {
    const book = new Epub();
    book.zip = new Zip(buffer);
    book.urls = new Map();
    book.sheets = new Map();
    book.chapters = new Map();
    book.fontFaces = new Set();
    await book.#checkProtection();
    await book.#readPackage();
    return book;
  }

  async #checkProtection() {
    const text = await this.zip.text('META-INF/encryption.xml');
    if (!text) return;
    const locked = all(parseXml(text), 'EncryptedData').some((data) => {
      const method = first(data, 'EncryptionMethod')?.getAttribute('Algorithm');
      return !FONT_SCRAMBLING.includes(method);
    });
    if (locked) throw new Error('This book is copy-protected (DRM) and only opens in the store’s own app.');
  }

  async #readPackage() {
    const container = await this.zip.text('META-INF/container.xml');
    const opfPath = container && first(parseXml(container), 'rootfile')?.getAttribute('full-path');
    const opfText = opfPath && await this.zip.text(opfPath);
    if (!opfText) throw new Error('This file is not a valid EPUB.');
    const opf = parseXml(opfText);

    this.title = clean(first(opf, 'title')?.textContent) || 'Untitled';
    this.author = all(opf, 'creator').map((c) => clean(c.textContent)).filter(Boolean).join(', ');
    this.language = clean(first(opf, 'language')?.textContent) || 'en';

    this.manifest = new Map();
    for (const item of all(opf, 'item')) {
      const target = resolve(opfPath, item.getAttribute('href') ?? '');
      if (!target?.path) continue;
      this.manifest.set(item.getAttribute('id'), {
        path: target.path,
        type: item.getAttribute('media-type') ?? '',
        properties: (item.getAttribute('properties') ?? '').split(/\s+/),
      });
    }
    this.types = new Map([...this.manifest.values()].map((i) => [i.path, i.type]));

    this.spine = all(opf, 'itemref').map((ref) => {
      const item = this.manifest.get(ref.getAttribute('idref'));
      const entry = item && this.zip.find(item.path);
      return entry && { path: item.path, linear: ref.getAttribute('linear') !== 'no', size: entry.size || 1 };
    }).filter(Boolean);
    if (!this.spine.length) throw new Error('This book has no readable chapters.');
    if (!this.spine.some((s) => s.linear)) this.spine.forEach((s) => { s.linear = true; });

    // How far through the book each chapter starts, by length of text.
    const total = this.spine.reduce((sum, s) => sum + (s.linear ? s.size : 0), 0);
    let before = 0;
    for (const s of this.spine) {
      s.start = before / total;
      s.share = s.linear ? s.size / total : 0;
      if (s.linear) before += s.size;
    }

    this.toc = await this.#readToc(opf);
    this.coverPath = await this.#findCover(opf);
  }

  spineIndex(path) {
    const wanted = path.toLowerCase();
    return this.spine.findIndex((s) => s.path.toLowerCase() === wanted);
  }

  async #readToc(opf) {
    const entries = [];
    const add = (label, from, href, depth) => {
      const target = href && resolve(from, href);
      const spine = target?.path ? this.spineIndex(target.path) : -1;
      if (clean(label) && spine >= 0) entries.push({ label: clean(label), spine, hash: target.hash, depth });
    };

    const nav = [...this.manifest.values()].find((i) => i.properties.includes('nav'));
    const navText = nav && await this.zip.text(nav.path);
    if (navText) {
      const doc = parseChapter(navText);
      const navs = all(doc, 'nav');
      const root = navs.find((n) => /\btoc\b/.test(
        n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? n.getAttribute('epub:type') ?? '')) ?? navs[0];
      const walk = (list, depth) => {
        for (const li of list.children) {
          const link = [...li.children].find((c) => c.localName === 'a');
          if (link) add(link.textContent, nav.path, link.getAttribute('href'), depth);
          const nested = [...li.children].find((c) => c.localName === 'ol');
          if (nested) walk(nested, depth + 1);
        }
      };
      const list = root && first(root, 'ol');
      if (list) walk(list, 0);
    }

    if (!entries.length) {
      const id = first(opf, 'spine')?.getAttribute('toc');
      const ncx = this.manifest.get(id)
        ?? [...this.manifest.values()].find((i) => i.type === 'application/x-dtbncx+xml');
      const ncxText = ncx && await this.zip.text(ncx.path);
      if (ncxText) {
        const walk = (parent, depth) => {
          for (const point of parent.children) {
            if (point.localName !== 'navPoint') continue;
            const child = (name) => [...point.children].find((c) => c.localName === name);
            add(child('navLabel')?.textContent, ncx.path, child('content')?.getAttribute('src'), depth);
            walk(point, depth + 1);
          }
        };
        const map = first(parseXml(ncxText), 'navMap');
        if (map) walk(map, 0);
      }
    }
    return entries;
  }

  async #findCover(opf) {
    const items = [...this.manifest.values()];
    const isImage = (i) => i?.type.startsWith('image/');
    const marked = items.find((i) => i.properties.includes('cover-image'));
    if (isImage(marked)) return marked.path;

    const meta = all(opf, 'meta').find((m) => m.getAttribute('name') === 'cover')?.getAttribute('content');
    if (isImage(this.manifest.get(meta))) return this.manifest.get(meta).path;

    const named = items.find((i) => isImage(i) && /cover/i.test(i.path.split('/').pop()));
    if (named) return named.path;

    // Last resort: a picture on the first page.
    const text = await this.zip.text(this.spine[0].path);
    const doc = parseChapter(text ?? '');
    const picture = first(doc, 'img')?.getAttribute('src')
      ?? first(doc, 'image')?.getAttributeNS(XLINK, 'href');
    return picture ? resolve(this.spine[0].path, picture)?.path ?? null : null;
  }

  async blob(path) {
    const bytes = await this.zip.bytes(path);
    return bytes && new Blob([bytes], { type: this.types.get(path) ?? '' });
  }

  async #url(from, href) {
    if (/^data:/i.test(href)) return href;
    const target = resolve(from, href);
    if (!target?.path) return null;
    if (!this.urls.has(target.path)) {
      this.urls.set(target.path, this.blob(target.path)
        .then((b) => b && URL.createObjectURL(b))
        .catch((error) => { console.warn(target.path, error); return null; }));
    }
    return this.urls.get(target.path);
  }

  async #css(text, path, depth = 0) {
    text = text.replace(/\/\*[\s\S]*?\*\//g, '');
    const imports = [];
    text = text.replace(/@import\s+(?:url\()?\s*["']?([^"')\s;]+)["']?\s*\)?[^;]*;/gi, (_, href) => {
      imports.push(href);
      return '';
    });
    let before = '';
    for (const href of depth < 4 ? imports : []) {
      const target = resolve(path, href);
      const imported = target?.path && await this.zip.text(target.path);
      if (imported) before += await this.#css(imported, target.path, depth + 1) + '\n';
    }
    const links = new Map();
    for (const [, , href] of text.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)) {
      if (!links.has(href)) links.set(href, await this.#url(path, href));
    }
    return before + text.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi,
      (_, quote, href) => `url("${links.get(href) ?? 'data:,'}")`);
  }

  #sheet(css, media) {
    const sheet = new CSSStyleSheet(media ? { media } : {});
    sheet.replaceSync(css);
    const walk = (rules) => {
      for (const rule of rules) {
        if (rule.selectorText !== undefined && rule.style) {
          // The chapter lives in plain elements, so point "html" and "body" rules at those.
          const selector = rule.selectorText.replace(
            /(^|[\s,>+~(])(html|body)(?=$|[\s,.:#>+~[)])/gi, (_, lead, name) => `${lead}.bk-${name.toLowerCase()}`);
          if (selector !== rule.selectorText) rule.selectorText = selector;
          scaleFont(rule.style);
        } else if (/^@font-face/i.test(rule.cssText)) {
          this.fontFaces.add(rule.cssText);
        }
        if (rule.cssRules) walk(rule.cssRules);
      }
    };
    walk(sheet.cssRules);
    return sheet;
  }

  // Returns { body, htmlClass, sheets } ready to place on screen. Recent chapters are kept.
  chapter(index) {
    let chapter = this.chapters.get(index);
    this.chapters.delete(index);
    chapter ??= this.#loadChapter(index)
      .catch((error) => { console.warn(error); return this.#loadChapter(index, true); })
      .catch((error) => this.#unreadable(error));
    this.chapters.set(index, chapter);
    if (this.chapters.size > 4) this.chapters.delete(this.chapters.keys().next().value);
    return chapter;
  }

  // Stands in for a chapter that can't be read, so the rest of the book still can.
  #unreadable(error) {
    console.error(error);
    const body = document.createElement('div');
    body.className = 'bk-body';
    const note = document.createElement('p');
    note.textContent = 'This part of the book is damaged and can’t be shown. You can carry on to the next page.';
    const reason = document.createElement('p');
    reason.textContent = `(${String(error).slice(0, 200)})`;
    body.append(note, reason);
    return { body, htmlClass: '', sheets: [] };
  }

  // `plain` is the second attempt: no styles, and the most forgiving parser.
  async #loadChapter(index, plain = false) {
    const { path } = this.spine[index];
    const text = await this.zip.text(path) ?? '';
    const doc = plain ? new DOMParser().parseFromString(text, 'text/html') : parseChapter(text);
    const sheets = plain ? [] : await this.#chapterSheets(doc, path);

    const source = first(doc, 'body') ?? doc.documentElement;
    const body = document.createElement('div');
    body.className = `bk-body ${source.getAttribute('class') ?? ''}`;
    if (source.id) body.id = source.id;
    const children = source.localName === 'body' ? [...source.childNodes] : [source];
    for (const node of children) body.append(document.adoptNode(node)); // One by one: there can be thousands
    body.querySelectorAll(REMOVED).forEach((n) => n.remove());
    await this.#cleanUp(body, path);
    return { body, htmlClass: doc.documentElement.getAttribute('class') ?? '', sheets };
  }

  async #chapterSheets(doc, path) {
    const sheets = [];
    for (const node of doc.querySelectorAll('link, style')) {
      try {
        await this.#addSheet(sheets, node, path);
      } catch (error) { console.warn('Skipped a stylesheet', error); }
    }
    return sheets;
  }

  async #addSheet(sheets, node, path) {
    const media = node.getAttribute('media') ?? '';
    if (node.localName === 'style') {
      sheets.push(this.#sheet(await this.#css(node.textContent, path), media));
      return;
    }
    const rel = node.getAttribute('rel') ?? '';
    if (!/(^|\s)stylesheet(\s|$)/i.test(rel) || /alternate/i.test(rel)) return;
    const target = resolve(path, node.getAttribute('href') ?? '');
    if (!target?.path) return;
    if (!this.sheets.has(target.path)) {
      const css = await this.zip.text(target.path);
      this.sheets.set(target.path, css === null ? null : this.#sheet(await this.#css(css, target.path), media));
    }
    if (this.sheets.get(target.path)) sheets.push(this.sheets.get(target.path));
  }

  // Removes anything active, scales fixed text sizes, and points pictures at the book's own files.
  async #cleanUp(body, path) {
    const pending = [];
    for (const el of body.querySelectorAll('*')) {
      for (const { name } of [...el.attributes]) {
        if (/^on/i.test(name) || name === 'srcset') el.removeAttribute(name);
      }
      if (el.localName === 'font' && el.hasAttribute('size') && el.style) {
        const size = el.getAttribute('size').trim();
        const step = Math.min(7, Math.max(1, (/^[+-]/.test(size) ? 3 : 0) + (parseInt(size, 10) || 0)));
        el.removeAttribute('size');
        el.style.fontSize ||= FONT_TAG[step - 1];
      }
      if (el.style?.fontSize) scaleFont(el.style);
      if (el.localName === 'img') {
        const src = el.getAttribute('src');
        el.removeAttribute('src');
        if (src) pending.push(this.#url(path, src).then((url) => url && el.setAttribute('src', url)));
      } else if (el.localName === 'image') {
        const href = el.getAttributeNS(XLINK, 'href') ?? el.getAttribute('xlink:href') ?? el.getAttribute('href');
        el.removeAttributeNS(XLINK, 'href');
        el.removeAttribute('xlink:href');
        el.removeAttribute('href');
        if (href) pending.push(this.#url(path, href).then((url) => url && el.setAttribute('href', url)));
      }
    }
    await Promise.all(pending);
  }

  // Measures how much text each chapter holds, for estimating reading time.
  async countText() {
    for (const item of this.spine) {
      const text = await this.zip.text(item.path).catch(() => '') ?? '';
      item.chars = text
        .replace(/<(head|script|style)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]*>/g, '')
        .replace(/&#?\w+;/g, '-')
        .replace(/\s+/g, ' ').length;
    }
  }

  close() {
    for (const promise of this.urls.values()) {
      promise.then((url) => url && URL.revokeObjectURL(url), () => {});
    }
    this.chapters.clear();
  }
}
