// Chargement de firmwares : ELF 32 bits (segments PT_LOAD), Intel HEX, binaire brut.
// Renvoie une liste de blocs { addr, data: Uint8Array } et, pour l'ELF, la table des symboles.

export function parseFirmware(bytes, name = '') {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8[0] === 0x7F && u8[1] === 0x45 && u8[2] === 0x4C && u8[3] === 0x46) return parseELF(u8);
  const head = new TextDecoder().decode(u8.subarray(0, 64)).trimStart();
  if (head.startsWith(':') || /\.hex$/i.test(name)) return parseHex(new TextDecoder().decode(u8));
  return { format: 'bin', blocks: [{ addr: 0x08000000, data: u8 }], symbols: null, entry: null };
}

function parseELF(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (u8[4] !== 1) throw new Error('ELF 64 bits non supporté (il faut un ELF ARM 32 bits)');
  if (u8[5] !== 1) throw new Error('ELF big-endian non supporté');
  const machine = dv.getUint16(18, true);
  if (machine !== 40) throw new Error(`ce fichier ELF ne vise pas un processeur ARM (e_machine = ${machine})`);
  const entry = dv.getUint32(24, true);
  const phoff = dv.getUint32(28, true), shoff = dv.getUint32(32, true);
  const phentsize = dv.getUint16(42, true), phnum = dv.getUint16(44, true);
  const shentsize = dv.getUint16(46, true), shnum = dv.getUint16(48, true);
  const blocks = [];
  for (let i = 0; i < phnum; i++) {
    const o = phoff + i * phentsize;
    const type = dv.getUint32(o, true);
    if (type !== 1) continue; // PT_LOAD
    const offset = dv.getUint32(o + 4, true), paddr = dv.getUint32(o + 12, true);
    const filesz = dv.getUint32(o + 16, true);
    if (filesz === 0) continue;
    blocks.push({ addr: paddr, data: u8.slice(offset, offset + filesz) });
  }
  // symboles (pour afficher la fonction en cours lors d'une faute)
  let symbols = null;
  try {
    const secs = [];
    for (let i = 0; i < shnum; i++) {
      const o = shoff + i * shentsize;
      secs.push({ type: dv.getUint32(o + 4, true), offset: dv.getUint32(o + 16, true), size: dv.getUint32(o + 20, true), link: dv.getUint32(o + 24, true), entsize: dv.getUint32(o + 36, true) });
    }
    const symtab = secs.find((s) => s.type === 2);
    if (symtab) {
      const strtab = secs[symtab.link];
      const dec = new TextDecoder();
      symbols = [];
      for (let o = symtab.offset; o < symtab.offset + symtab.size; o += 16) {
        const nameOff = dv.getUint32(o, true), value = dv.getUint32(o + 4, true), size = dv.getUint32(o + 8, true), info = u8[o + 12];
        const type = info & 15;
        if (type !== 2 && type !== 1) continue; // FUNC, OBJECT
        let end = strtab.offset + nameOff; while (u8[end]) end++;
        const name = dec.decode(u8.subarray(strtab.offset + nameOff, end));
        if (name) symbols.push({ name, addr: type === 2 ? value & ~1 : value, size, func: type === 2 });
      }
      symbols.sort((a, b) => a.addr - b.addr);
    }
  } catch { symbols = null; }
  return { format: 'elf', blocks, symbols, entry };
}

function parseHex(text) {
  const blocks = [];
  let base = 0, cur = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line[0] !== ':') throw new Error('ligne Intel HEX invalide : ' + line.slice(0, 20));
    const b = new Uint8Array(line.length / 2 - 0.5 | 0);
    for (let i = 0; i < b.length; i++) b[i] = parseInt(line.substr(1 + 2 * i, 2), 16);
    const len = b[0], off = (b[1] << 8) | b[2], type = b[3];
    if (type === 0) {
      const addr = (base + off) >>> 0;
      if (!cur || cur.addr + cur.len !== addr) { cur = { addr, parts: [], len: 0 }; blocks.push(cur); }
      cur.parts.push(b.subarray(4, 4 + len)); cur.len += len;
    } else if (type === 1) break;
    else if (type === 2) base = (((b[4] << 8) | b[5]) << 4) >>> 0;
    else if (type === 4) base = (((b[4] << 8) | b[5]) << 16) >>> 0;
  }
  return {
    format: 'hex', symbols: null, entry: null,
    blocks: blocks.map((c) => { const d = new Uint8Array(c.len); let p = 0; for (const x of c.parts) { d.set(x, p); p += x.length; } return { addr: c.addr, data: d }; }),
  };
}

export function symbolAt(symbols, addr) {
  if (!symbols) return null;
  let lo = 0, hi = symbols.length - 1, best = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (symbols[mid].addr <= addr) { best = symbols[mid]; lo = mid + 1; } else hi = mid - 1;
  }
  if (best && (best.size === 0 || addr < best.addr + best.size + 4)) return best.name + (addr !== best.addr ? '+0x' + (addr - best.addr).toString(16) : '');
  return null;
}
