// Contrôleur Ethernet du STM32F746 (MAC 10/100 + DMA à descripteurs, RM0385 chap. 38) et PHY LAN8742A
// de la carte Discovery (adresse MDIO 0, RMII). Les trames circulent sur un « câble » : voir net.js.
import { sumBE, foldSum } from './net.js';

const ETH_IRQ = 61;
const NIS_SRC = (1 << 0) | (1 << 2) | (1 << 6) | (1 << 14);
const AIS_SRC = (1 << 1) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 7) | (1 << 8) | (1 << 9) | (1 << 10) | (1 << 13);
const RX_FIFO = 48;            // trames en attente au plus ; au-delà elles sont perdues (compteur MFBOCR)
const AUTONEG = 0.5;           // durée de l'auto-négociation (s simulées)
const RMII = [[0, 1], [0, 2], [0, 7], [2, 1], [2, 4], [2, 5], [6, 11], [6, 13], [6, 14]];   // REF_CLK MDIO CRS_DV MDC RXD0 RXD1 TX_EN TXD0 TXD1

class PHY {
  constructor() { this.cable = true; this.reset(); }
  reset() {
    this.bcr = 0x3100; this.anar = 0x01E1; this.imr = 0; this.isf = 0;
    this.neg = AUTONEG; this.latch = true;         // BSR.2 garde la trace d'une perte de lien jusqu'à sa lecture
  }
  get link() { return this.cable && this.neg <= 0 && !(this.bcr & 0x0C00); }
  get mbit() { return (this.bcr & 0x1000) ? ((this.anar & 0x0180) ? 100 : 10) : (this.bcr & 0x2000) ? 100 : 10; }
  get full() { return (this.bcr & 0x1000) ? !!(this.anar & (this.mbit === 100 ? 0x100 : 0x40)) : !!(this.bcr & 0x100); }
  plug(on) { if (on === this.cable) return; this.cable = on; this.neg = AUTONEG; if (!on) { this.latch = true; this.isf |= 0x10; } }
  advance(dt) { if (this.neg > 0 && this.cable) { this.neg -= dt; if (this.neg <= 0) this.isf |= 0x40; } }
  read(r) {
    switch (r) {
      case 0: return this.bcr;
      case 1: { const up = this.link && !this.latch; this.latch = !this.link; return 0x7809 | (this.link && (this.bcr & 0x1000) ? 0x20 : 0) | (up ? 4 : 0); }
      case 2: return 0x0007;
      case 3: return 0xC131;
      case 4: return this.anar;
      case 5: return this.link ? 0x45E1 : 0;
      case 6: return this.link ? 1 : 0;
      case 17: return this.link ? 2 : 0;
      case 18: return 0x60E0;                                   // PHYAD = 0
      case 29: { const v = this.isf; this.isf = 0; return v; }
      case 30: return this.imr;
      case 31: return 0x40 | (this.link && (this.bcr & 0x1000) ? 0x1000 : 0) | (this.mbit === 100 ? 8 : 4) | (this.full ? 16 : 0);
    }
    return 0;
  }
  write(r, v) {
    if (r === 0) {
      if (v & 0x8000) { this.reset(); return; }
      const renegotiate = (v & 0x1000) && ((v & 0x200) || !(this.bcr & 0x1000));
      if (renegotiate || ((v ^ this.bcr) & 0x3900)) { this.neg = renegotiate ? AUTONEG : 0.01; this.latch = true; }
      this.bcr = v & 0x7D80;
    } else if (r === 4) this.anar = v;
    else if (r === 30) this.imr = v;
  }
}

export const ethernet = (Periph) => class Ethernet extends Periph {
  constructor(board, net) {
    super(board, 'ETHERNET', 0x40028000, 0x1400);
    this.phy = new PHY(); this.net = net; this.stats = { tx: 0, rx: 0, lost: 0 };
    net.onSend = (f) => this.wireIn(f);
  }
  reset() { this.softReset(); if (this.phy) { this.phy.reset(); this.stats = { tx: 0, rx: 0, lost: 0 }; this.net.boardReset(); } }
  softReset() {
    super.reset();
    const r = this.regs;
    r[0] = 0x8000; r[0x40 >> 2] = 0x8000FFFF; r[0x44 >> 2] = 0xFFFFFFFF;
    for (const a of [0x48, 0x50, 0x58]) { r[a >> 2] = 0xFFFF; r[(a + 4) >> 2] = 0xFFFFFFFF; }
    r[0x1000 >> 2] = 0x00020100;   // bit SR retombé : remise à zéro terminée
    this.sr = 0; this.fifo = []; this.rxWait = 0; this.txDesc = 0; this.rxDesc = 0; this.tx = null; this.missed = 0;
    if (this.phy) this.update();
  }
  get omr() { return this.regs[0x1018 >> 2]; }
  get macaddr() { const h = this.regs[0x40 >> 2], l = this.regs[0x44 >> 2]; return [l & 255, (l >>> 8) & 255, (l >>> 16) & 255, l >>> 24, h & 255, (h >>> 8) & 255]; }
  get running() { return (this.regs[0] & 0xC) === 0xC; }

  checkSetup() {        // oublis classiques : sans effet ici, bloquants sur la vraie carte
    const en = this.board.rcc.regs[0x30 >> 2];
    if (((en >>> 25) & 7) !== 7) this.board.warn('Ethernet : horloges ETHMAC, ETHMACTX et ETHMACRX non activées dans RCC_AHB1ENR. Sur la vraie carte, le contrôleur ne répondrait pas.');
    if (!(this.board.syscfg.regs[1] & (1 << 23))) this.board.warn('Ethernet : mode RMII non sélectionné (SYSCFG_PMC, MII_RMII_SEL). Le PHY de la carte est câblé en RMII.');
    const bad = RMII.filter(([p, b]) => { const g = this.board.gpio[p]; return g.mode(b) !== 2 || g.af(b) !== 11; });
    if (bad.length) this.board.warn('Ethernet : broches RMII à configurer en fonction alternative 11 : ' + bad.map(([p, b]) => 'P' + 'ABCDEFG'[p] + b).join(', ') + '. Sur la vraie carte, la liaison ne fonctionnerait pas.');
  }

  read(off) {
    if (off === 0x14) return this.regs[5];
    if (off === 0x1014) {
      const st = this.omr, tps = !(st & 0x2000) ? 0 : this.tx ? 3 : 6, rps = !(st & 2) ? 0 : (this.sr & 0x80) ? 4 : 3;
      return (this.sr | (rps << 17) | (tps << 20)) >>> 0;
    }
    if (off === 0x1020) { const v = this.missed & 0xFFFF; this.missed = 0; return v; }
    if (off === 0x1048) return this.txDesc;
    if (off === 0x104C) return this.rxDesc;
    if (off === 0x700 + 8) return Math.floor(this.board.time) >>> 0;
    if (off === 0x700 + 12) return Math.floor((this.board.time % 1) * 1e9) >>> 0;
    return super.read(off);
  }
  write(off, v, mask) {
    switch (off) {
      case 0x10: {                                              // MACMIIAR : accès MDIO au PHY
        super.write(off, v, mask);
        const a = this.regs[4];
        if (a & 1) {
          const here = ((a >>> 11) & 31) === 0, reg = (a >>> 6) & 31;
          if (a & 2) { if (here) this.phy.write(reg, this.regs[5] & 0xFFFF); }
          else this.regs[5] = here ? this.phy.read(reg) : 0xFFFF;
          this.regs[4] = a & ~1;
        }
        return;
      }
      case 0x1000:                                              // DMABMR
        if (v & mask & 1) { this.checkClock(); this.softReset(); return; }
        super.write(off, v, mask); return;
      case 0x1004: this.poll(); return;                         // DMATPDR
      case 0x1008: this.sr &= ~0x80; this.deliver(); return;    // DMARPDR
      case 0x100C: super.write(off, v, mask); this.rxDesc = this.regs[off >> 2] & ~3; return;
      case 0x1010: super.write(off, v, mask); this.txDesc = this.regs[off >> 2] & ~3; return;
      case 0x1014: this.sr &= ~(v & mask & 0x1FFFF); this.summary(0); return;
      case 0x1018: {                                            // DMAOMR
        const old = this.omr;
        super.write(off, v & ~(1 << 20), mask);                 // FTF : la vidange de la FIFO est immédiate
        const now = this.omr;
        if ((old & 2) && !(now & 2)) this.summary(1 << 8);
        if ((old & 0x2000) && !(now & 0x2000)) this.summary(1 << 1);
        if (now & 0x2000) this.poll();
        return;
      }
      case 0x101C: super.write(off, v, mask); this.update(); return;
      case 0x00: super.write(off, v, mask); if (this.running) { this.checkSetup(); this.poll(); } return;
    }
    super.write(off, v, mask);
  }
  checkClock() { if (((this.board.rcc.regs[0x30 >> 2] >>> 25) & 7) !== 7) this.checkSetup(); }
  summary(bits) {
    this.sr |= bits;
    const ie = this.regs[0x101C >> 2];
    if (this.sr & ie & NIS_SRC) this.sr |= 1 << 16;
    if (this.sr & ie & AIS_SRC) this.sr |= 1 << 15;
    this.update();
  }
  update() {
    const ie = this.regs[0x101C >> 2];
    const lvl = ((this.sr & (1 << 16)) && (ie & (1 << 16)) && (this.sr & ie & NIS_SRC)) || ((this.sr & (1 << 15)) && (ie & (1 << 15)) && (this.sr & ie & AIS_SRC));
    this.cpu.setIRQLevel(ETH_IRQ, lvl ? 1 : 0);
  }
  mem(a, n) {              // octets [a, a+n[ de la mémoire, ou erreur de bus du DMA
    const r = n > 0 ? this.board.region(a >>> 0, n) : null;
    return r ? new Uint8Array(r[0].buffer, r[0].byteOffset + r[1], n) : null;
  }
  busError(what, a) {
    this.board.warn(`Ethernet : le DMA accède à une adresse invalide (${what} à 0x${(a >>> 0).toString(16)}).`);
    this.regs[0x1018 >> 2] &= ~0x2002; this.summary(1 << 13);
  }
  next(d, last, chained, list) {
    if (chained) return this.board.rawRead32(d + 12) & ~3;
    if (last) return this.regs[list >> 2] & ~3;
    const bmr = this.regs[0x1000 >> 2];
    return (d + ((bmr & 0x80) ? 32 : 16) + ((bmr >>> 2) & 31) * 4) >>> 0;
  }

  // ---- émission : une trame à la fois, avec sa durée réelle sur le câble
  poll() {
    if (this.tx || !(this.omr & 0x2000) || !(this.regs[0] & 8)) return;
    const b = this.board, descs = [], parts = [];
    let d = this.txDesc, len = 0, cic = 0;
    for (let k = 0; k < 256; k++) {
      if (!this.mem(d, 16)) { this.busError('descripteur d\'émission', d); return; }
      const d0 = b.rawRead32(d), d1 = b.rawRead32(d + 4);
      if (!(d0 & 0x80000000)) { if (!k) this.summary(1 << 2); return; }        // descripteur au CPU : TBUS, attente de DMATPDR
      if (d0 & (1 << 28)) { cic = (d0 >>> 22) & 3; parts.length = 0; len = 0; }
      const n1 = d1 & 0x1FFF, n2 = (d0 & (1 << 20)) ? 0 : (d1 >>> 16) & 0x1FFF;
      for (const [n, a] of [[n1, d + 8], [n2, d + 12]]) if (n) {
        const p = b.rawRead32(a), m = this.mem(p, n);
        if (!m) { this.busError('tampon d\'émission', p); return; }
        parts.push(m); len += n;
      }
      descs.push([d, d0]);
      d = this.next(d, d0 & (1 << 21), d0 & (1 << 20), 0x1010);
      if (d0 & (1 << 29)) break;
    }
    const f = new Uint8Array(Math.max(60, len)); let o = 0;
    for (const p of parts) { f.set(p, o); o += p.length; }
    if (cic) insertChecksums(f, cic);
    this.tx = { f, descs, next: d, left: this.wireCycles(f.length) };
  }
  wireCycles(n) { return Math.max(1, (n + 24) * 8 / (this.phy.mbit * 1e6) * this.board.cpuHz); }   // préambule, CRC et intervalle compris
  txDone() {
    const { f, descs, next } = this.tx, link = this.phy.link;
    this.tx = null; this.txDesc = next;
    let ic = false;
    for (const [d, d0] of descs) {
      if (d0 & (1 << 30)) ic = true;
      this.board.rawWrite32(d, (d0 & 0x7FFC0000 | (link ? 0 : (1 << 15) | (1 << 11))) >>> 0);        // sans lien : perte de porteuse
    }
    if ((this.regs[0] & (1 << 12)) || (this.phy.bcr & 0x4000)) this.wireIn(f, true);                 // bouclage interne
    else if (link) { this.stats.tx++; this.regs[0x168 >> 2]++; this.net.fromBoard(f); }
    this.summary(ic ? 1 : 0);
    this.poll();
  }

  // ---- réception
  wireIn(f, loop = false) {
    if (!loop && !this.phy.link) return false;
    if (!(this.regs[0] & 4) || !(this.omr & 2) || !this.accept(f)) return false;
    if (this.fifo.length >= RX_FIFO) { this.missed++; this.stats.lost++; return false; }
    if (!this.fifo.length || this.rxWait <= 0) this.rxWait = this.wireCycles(f.length);   // une nouvelle trame relance aussi une réception suspendue
    this.fifo.push(f);
    return true;
  }
  accept(f) {
    const ff = this.regs[1];
    if (ff & 0x80000001) return true;
    if (f[0] & 1) return f.subarray(0, 6).every((x) => x === 255) ? !(ff & 0x20) : !!(ff & 0x14);
    for (let i = 0; i < 4; i++) {
      const h = this.regs[(0x40 + i * 8) >> 2], l = this.regs[(0x44 + i * 8) >> 2];
      if ((i === 0 || (h & 0x80000000)) && f[0] === (l & 255) && f[1] === ((l >>> 8) & 255) && f[2] === ((l >>> 16) & 255) && f[3] === (l >>> 24) && f[4] === (h & 255) && f[5] === ((h >>> 8) & 255)) return true;
    }
    return !!(ff & 2);
  }
  deliver() {
    const b = this.board;
    while (this.fifo.length && this.rxWait <= 0 && (this.omr & 2)) {
      const f = this.fifo[0];
      // CRC retiré si CSTF (trames « type ») ou APCS (trames « longueur »), sinon compté dans FL comme sur le circuit
      const et = f[12] << 8 | f[13], strip = et >= 0x600 ? this.regs[0] & (1 << 25) : this.regs[0] & (1 << 7);
      const total = f.length + (strip ? 0 : 4), use = [];
      let d = this.rxDesc, left = total;
      while (left > 0) {                       // les descripteurs nécessaires sont-ils tous libres ?
        if (!this.mem(d, 16)) { this.busError('descripteur de réception', d); return; }
        const d0 = b.rawRead32(d), d1 = b.rawRead32(d + 4);
        if (!(d0 & 0x80000000) || use.some((u) => u.d === d)) { if (!(this.sr & 0x80)) this.summary(1 << 7); return; }   // RBUS, attente de DMARPDR
        const ch = d1 & (1 << 14), bufs = [[d1 & 0x1FFF, b.rawRead32(d + 8)], [ch ? 0 : (d1 >>> 16) & 0x1FFF, b.rawRead32(d + 12)]];
        const u = { d, d1, parts: [] };
        for (const [n, a] of bufs) { const k = Math.min(n, left); if (k) { u.parts.push([a, k]); left -= k; } }
        if (!u.parts.length) { this.busError('tampon de réception vide, descripteur', d); return; }
        use.push(u); d = this.next(d, d1 & (1 << 15), ch, 0x100C);
      }
      let o = 0, ri = false;
      for (const [i, u] of use.entries()) {
        for (const [a, n] of u.parts) {
          const m = this.mem(a, n); if (!m) { this.busError('tampon de réception', a); return; }
          m.fill(0); m.set(f.subarray(Math.min(o, f.length), Math.min(o + n, f.length))); o += n;
        }
        const last = i === use.length - 1, ext = this.regs[0x1000 >> 2] & 0x80;
        if (ext && last) b.rawWrite32(u.d + 16, extStatus(f));
        b.rawWrite32(u.d, ((o << 16) | (i ? 0 : 1 << 9) | (last ? 1 << 8 : 0) | (et >= 0x600 ? 1 << 5 : 0) | (ext && last ? 1 : 0)) >>> 0);
        if (last && !(u.d1 & 0x80000000)) ri = true;
      }
      this.board.fbDirty = true;
      this.rxDesc = d; this.fifo.shift(); this.stats.rx++; this.regs[0x1C4 >> 2]++;
      if (this.fifo.length) this.rxWait += this.wireCycles(this.fifo[0].length);
      this.summary(ri ? 1 << 6 : 0);
    }
  }
  advance(cycles) {
    const dt = cycles / this.board.cpuHz;
    if (!this.tx && !this.fifo.length && this.phy.neg <= 0 && this.net.idle) { this.net.now += dt; return; }      // rien en cours
    this.phy.advance(dt);
    if (this.tx) { this.tx.left -= cycles; if (this.tx.left <= 0) this.txDone(); }
    if (this.fifo.length && this.rxWait > 0) { this.rxWait -= cycles; if (this.rxWait <= 0) this.deliver(); }
    this.net.advance(dt);
  }
  nextEvent() {
    if (!this.tx && !this.fifo.length && this.net.idle) return Infinity;
    let n = this.net.untilTimer() * this.board.cpuHz;
    if (this.tx) n = Math.min(n, this.tx.left);
    if (this.fifo.length && this.rxWait > 0) n = Math.min(n, this.rxWait);
    return Math.max(1, n);
  }
};

function extStatus(f) {
  if ((f[12] << 8 | f[13]) !== 0x0800) return 0;
  return 0x40 | ({ 17: 1, 6: 2, 1: 3 }[f[23]] || 0);
}
// Sommes de contrôle calculées par le matériel (bits CIC du descripteur d'émission)
function insertChecksums(f, cic) {
  if ((f[12] << 8 | f[13]) !== 0x0800) return;
  const ihl = (f[14] & 15) * 4, p = 14 + ihl, end = 14 + (f[16] << 8 | f[17]), proto = f[23];
  if (end > f.length || ihl < 20) return;
  f[24] = f[25] = 0;
  const c = foldSum(sumBE(f, 14, p)); f[24] = c >> 8; f[25] = c & 255;
  if (cic < 2 || ((f[20] << 8 | f[21]) & 0x3FFF)) return;                    // pas de calcul sur un paquet fragmenté
  const at = { 6: 16, 17: 6, 1: 2 }[proto]; if (at === undefined || p + at + 2 > end) return;
  let s = 0;
  if (cic === 3) { f[p + at] = f[p + at + 1] = 0; if (proto !== 1) s = sumBE(f, 26, 34) + proto + (end - p); }
  let k = foldSum(sumBE(f, p, end) + s); if (proto === 17 && !k) k = 0xFFFF;
  f[p + at] = k >> 8; f[p + at + 1] = k & 255;
}
