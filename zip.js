// Minimal ZIP reader. An EPUB is a ZIP file; entries are unpacked on demand.

export class Zip {
  constructor(buffer) {
    this.buffer = buffer;
    this.view = new DataView(buffer);
    this.entries = new Map();
    this.lowercase = new Map();
    this.#readDirectory();
  }

  #readDirectory() {
    const v = this.view;
    // The end-of-directory record sits in the last 64 KB, before an optional comment.
    let end = -1;
    const stop = Math.max(0, v.byteLength - 22 - 0xffff);
    for (let i = v.byteLength - 22; i >= stop; i--) {
      if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error('This file is damaged or is not an EPUB.');

    const count = v.getUint16(end + 10, true);
    let p = v.getUint32(end + 16, true);
    const utf8 = new TextDecoder();
    for (let i = 0; i < count; i++) {
      if (p + 46 > v.byteLength || v.getUint32(p, true) !== 0x02014b50) {
        throw new Error('This file is damaged.');
      }
      const nameLength = v.getUint16(p + 28, true);
      const name = utf8.decode(new Uint8Array(this.buffer, p + 46, nameLength));
      this.entries.set(name, {
        method: v.getUint16(p + 10, true),
        packed: v.getUint32(p + 20, true),
        size: v.getUint32(p + 24, true),
        offset: v.getUint32(p + 42, true),
      });
      this.lowercase.set(name.toLowerCase(), name);
      p += 46 + nameLength + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
  }

  // Some books refer to files with the wrong letter case, so fall back to ignoring it.
  find(name) {
    return this.entries.get(name) ?? this.entries.get(this.lowercase.get(name.toLowerCase()));
  }

  async bytes(name) {
    const entry = this.find(name);
    if (!entry) return null;
    const start = entry.offset + 30
      + this.view.getUint16(entry.offset + 26, true)
      + this.view.getUint16(entry.offset + 28, true);
    const data = new Uint8Array(this.buffer, start, entry.packed);
    if (entry.method === 0) return data;
    if (entry.method !== 8) throw new Error('This file uses an unsupported kind of compression.');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async text(name) {
    const bytes = await this.bytes(name);
    if (!bytes) return null;
    let encoding = 'utf-8';
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
    else {
      const head = String.fromCharCode(...bytes.subarray(0, 120));
      encoding = head.match(/^\s*<\?xml[^>]*encoding=["']([\w-]+)["']/i)?.[1] ?? encoding;
    }
    try { return new TextDecoder(encoding).decode(bytes); }
    catch { return new TextDecoder().decode(bytes); }
  }
}
