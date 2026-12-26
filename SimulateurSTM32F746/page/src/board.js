// Carte STM32F746G-DISCO : mémoire, bus et périphériques du STM32F746NG.
import { CortexM7, BusFault, CpuHalt, SystemReset } from './cpu.js';
import { parseFirmware } from './loader.js';
import { FT5336, DroneScene, VL53L5CX, LSM6DSO, MPU6050, LSM6DS33, LIS3MDL, ImuRig, DCMotor } from './devices.js';
import { ethernet } from './eth.js';
import { VirtualPC } from './net.js';
export { DCMotor };

const KB = 1024, MB = 1024 * 1024;
const HSE = 25e6, HSI = 16e6;

// ============================================================================ utilitaires
class Periph {
  constructor(board, name, base, size = 0x400) {
    this.board = board; this.name = name; this.base = base; this.size = size;
    this.regs = new Uint32Array(size >> 2);
  }
  reset() { this.regs.fill(0); }
  read(off) { return this.regs[off >> 2]; }
  write(off, v, mask) { const i = off >> 2; this.regs[i] = ((this.regs[i] & ~mask) | (v & mask)) >>> 0; }
  advance() {}
  nextEvent() { return Infinity; }
  get cpu() { return this.board.cpu; }
}

// Périphérique non simulé : se comporte comme une mémoire, avec un avertissement.
class Storage extends Periph {
  constructor(board, name, base, size) { super(board, name, base, size); this.warned = false; }
  touch() {
    if (!this.warned) { this.warned = true; this.board.warn(`Périphérique non simulé : ${this.name} (0x${(this.base >>> 0).toString(16)}) — lectures/écritures conservées sans effet.`); }
  }
  read(off) { this.touch(); return super.read(off); }
  write(off, v, mask) { this.touch(); super.write(off, v, mask); }
}

// ============================================================================ RCC
class RCC extends Periph {
  reset() {
    super.reset();
    const r = this.regs;
    r[0x00 >> 2] = 0x00000083;
    r[0x04 >> 2] = 0x24003010;
    r[0x74 >> 2] = 0x0E000000;
    r[0x84 >> 2] = 0x24003000;
    r[0x88 >> 2] = 0x24003000;
  }
  read(off) {
    const r = this.regs;
    if (off === 0x00) {
      let v = r[0] & ~((1 << 1) | (1 << 17) | (1 << 25) | (1 << 27) | (1 << 29));
      if (v & 1) v |= 1 << 1;               // HSIRDY
      if (v & (1 << 16)) v |= 1 << 17;      // HSERDY
      if (v & (1 << 24)) v |= 1 << 25;      // PLLRDY
      if (v & (1 << 26)) v |= 1 << 27;      // PLLI2SRDY
      if (v & (1 << 28)) v |= 1 << 29;      // PLLSAIRDY
      return v >>> 0;
    }
    if (off === 0x08) { const v = r[2]; return ((v & ~0xC) | ((v & 3) << 2)) >>> 0; } // SWS = SW
    if (off === 0x70) { const v = r[0x70 >> 2]; return ((v & ~2) | ((v & 1) << 1)) >>> 0; }      // LSERDY
    if (off === 0x74) { const v = r[0x74 >> 2]; return ((v & ~2) | ((v & 1) << 1)) >>> 0; }      // LSIRDY
    return r[off >> 2];
  }
  write(off, v, mask) {
    if (off === 0x74 && (v & (1 << 24))) { super.write(off, v & ~0xFF000000, mask); this.regs[0x74 >> 2] &= 0x00FFFFFF; return; } // RMVF
    super.write(off, v, mask);
    if (off === 0x00 || off === 0x04 || off === 0x08) this.board.clocksChanged();
  }
  pllOut(cfg, src) {
    const m = cfg & 63, n = (cfg >>> 6) & 511;
    if (!m) return 0;
    return src / m * n;
  }
  get sysclk() {
    const sw = this.regs[2] & 3;
    if (sw === 1) return HSE;
    if (sw === 2) {
      const cfg = this.regs[1];
      const src = (cfg & (1 << 22)) ? HSE : HSI;
      const p = (((cfg >>> 16) & 3) + 1) * 2;
      return this.pllOut(cfg, src) / p || HSI;
    }
    return HSI;
  }
  get hclk() {
    const hpre = (this.regs[2] >>> 4) & 15;
    const div = hpre < 8 ? 1 : [2, 4, 8, 16, 64, 128, 256, 512][hpre - 8];
    return this.sysclk / div;
  }
  apbDiv(which) { const p = (this.regs[2] >>> (which === 1 ? 10 : 13)) & 7; return p < 4 ? 1 : 1 << (p - 3); }
  pclk(which) { return this.hclk / this.apbDiv(which); }
  timclk(which) {
    const d = this.apbDiv(which);
    const timpre = (this.regs[0x8C >> 2] >>> 24) & 1;
    if (d === 1) return this.hclk;
    if (timpre && d <= 4) return this.hclk;
    return 2 * this.hclk / d;
  }
  // horloge pixel du LTDC (PLLSAI R / DIVR)
  get lcdclk() {
    const cfg = this.regs[1];
    const src = (cfg & (1 << 22)) ? HSE : HSI;
    const m = cfg & 63; if (!m) return 0;
    const sai = this.regs[0x88 >> 2];
    const n = (sai >>> 6) & 511, rr = (sai >>> 28) & 7;
    const divr = [2, 4, 8, 16][(this.regs[0x8C >> 2] >>> 16) & 3];
    if (!rr) return 0;
    return src / m * n / rr / divr;
  }
}

class PWR extends Periph {
  reset() { super.reset(); this.regs[0] = 0x0000C000; }
  read(off) {
    if (off === 0x04) {
      const cr = this.regs[0];
      let v = this.regs[1] | (1 << 14);              // VOSRDY
      if (cr & (1 << 16)) v |= 1 << 16;              // ODRDY
      if (cr & (1 << 17)) v |= 1 << 17;              // ODSWRDY
      return v >>> 0;
    }
    return super.read(off);
  }
}

// Interface flash : ACR, déverrouillage, programmation, effacement de secteur
class FlashIF extends Periph {
  reset() { super.reset(); this.regs[0x10 >> 2] = 0x80000000; this.regs[0x14 >> 2] = 0x0FFFAAED; this.keyStep = 0; }
  write(off, v, mask) {
    const r = this.regs;
    if (off === 0x04) {
      if (this.keyStep === 0 && v === 0x45670123) this.keyStep = 1;
      else if (this.keyStep === 1 && v === 0xCDEF89AB) { r[4] &= ~0x80000000; this.keyStep = 0; }
      else this.keyStep = 0;
      return;
    }
    if (off === 0x0C) { r[3] &= ~(v & 0xF3); return; } // SR : effacement par écriture de 1
    if (off === 0x10) {
      if (r[4] & 0x80000000) { if (v & 0x80000000) r[4] |= 0x80000000; return; }
      super.write(off, v, mask);
      const cr = r[4];
      if ((cr & (1 << 16)) && (cr & 2)) { // STRT + SER
        const snb = (cr >>> 3) & 15;
        const sizes = [32, 32, 32, 32, 128, 256, 256, 256];
        let start = 0; for (let i = 0; i < snb && i < 8; i++) start += sizes[i] * KB;
        if (snb < 8) this.board.flash.fill(0xFF, start, start + sizes[snb] * KB);
        this.board.invalidateCode();
        r[4] &= ~(1 << 16); r[3] |= 1; // EOP
      } else if ((cr & (1 << 16)) && (cr & 4)) { // MER
        this.board.flash.fill(0xFF); this.board.invalidateCode();
        r[4] &= ~(1 << 16); r[3] |= 1;
      }
      return;
    }
    super.write(off, v, mask);
  }
  get programming() { return (this.regs[4] & 1) && !(this.regs[4] & 0x80000000); }
}

class SYSCFG extends Periph {
  read(off) { if (off === 0x20) { const v = this.regs[8]; return (v & 1) ? (v | 0x100) : v; } return super.read(off); }
  extiPort(line) { return (this.regs[2 + (line >> 2)] >>> ((line & 3) * 4)) & 15; }
}

// ============================================================================ EXTI
const EXTI_IRQ = (line) => line <= 4 ? 6 + line : line <= 9 ? 23 : line <= 15 ? 40 : -1;
class EXTI extends Periph {
  write(off, v, mask) {
    if (off === 0x14) { this.regs[5] &= ~v; this.update(); return; }
    if (off === 0x10) { const nv = v & mask & this.regs[0]; this.regs[5] |= nv; this.update(); this.regs[4] = 0; return; }
    super.write(off, v, mask);
    this.update();
  }
  edge(line, rising) {
    const r = this.regs;
    if ((rising ? r[2] : r[3]) & (1 << line)) { r[5] |= 1 << line; this.update(); }
  }
  update() {
    const pend = this.regs[5] & this.regs[0];
    const cpu = this.cpu;
    for (let l = 0; l < 16; l++) {
      const irq = EXTI_IRQ(l);
      let lvl;
      if (irq === 23) lvl = (pend & 0x3E0) ? 1 : 0;
      else if (irq === 40) lvl = (pend & 0xFC00) ? 1 : 0;
      else lvl = (pend >> l) & 1;
      cpu.setIRQLevel(irq, lvl);
    }
  }
}

// ============================================================================ GPIO
const PORTS = 'ABCDEFGHIJK';
class GPIO extends Periph {
  constructor(board, idx) {
    super(board, 'GPIO' + PORTS[idx], 0x40020000 + idx * 0x400);
    this.idx = idx;
    this.ext = new Int8Array(16).fill(-1); // niveau imposé de l'extérieur : -1 = flottant
    this.analog = new Float32Array(16).fill(0);
    this.lastIn = 0;
  }
  reset() {
    super.reset();
    const r = this.regs;
    if (this.idx === 0) { r[0] = 0xA8000000; r[2] = 0x0C000000; r[3] = 0x64000000; }
    if (this.idx === 1) { r[0] = 0x00000280; r[2] = 0x000000C0; r[3] = 0x00000100; }
    this.lastIn = this.inputs();
  }
  mode(pin) { return (this.regs[0] >>> (2 * pin)) & 3; }
  pull(pin) { return (this.regs[3] >>> (2 * pin)) & 3; }
  af(pin) { return (this.regs[8 + (pin >> 3)] >>> ((pin & 7) * 4)) & 15; }
  // niveau logique vu par l'entrée
  pinLevel(pin) {
    const m = this.mode(pin), e = this.ext[pin];
    if (m === 1) {
      const out = (this.regs[5] >>> pin) & 1;
      const od = (this.regs[1] >>> pin) & 1;
      if (od && out && e === 0) return 0;
      if (od && out) return e === -1 ? (this.pull(pin) === 1 ? 1 : 0) : e;
      return out;
    }
    if (m === 2) {
      const drv = this.board.afOutput(this.idx, pin, this.af(pin));
      if (drv !== null) return drv;
    }
    if (e !== -1) return e;
    const p = this.pull(pin);
    return p === 1 ? 1 : 0;
  }
  inputs() { let v = 0; for (let i = 0; i < 16; i++) if (this.pinLevel(i)) v |= 1 << i; return v; }
  read(off) {
    if (off === 0x10) {
      if (this.board.pwmEpoch !== this.idrEpoch) { this.idrEpoch = this.board.pwmEpoch; this.idr = this.inputs(); }
      return this.idr;
    }
    if (off === 0x18) return 0;
    return super.read(off);
  }
  write(off, v, mask) {
    if (off === 0x10) return;
    if (off === 0x18) { v &= mask; const r = this.regs; r[5] = ((r[5] | (v & 0xFFFF)) & ~(v >>> 16)) & 0xFFFF; }
    else if (off === 0x14) { super.write(off, v & 0xFFFF, mask); }
    else super.write(off, v, mask);
    this.board.pinsChanged = true;
    this.board.pwmEpoch++;
    this.checkEdges();
  }
  setExternal(pin, level) { if (this.ext[pin] === level) return; this.ext[pin] = level; this.board.pwmEpoch++; this.checkEdges(); this.board.pinsChanged = true; }
  checkEdges() {
    const now = this.inputs(), diff = now ^ this.lastIn;
    this.lastIn = now;
    if (!diff) return;
    const sys = this.board.syscfg, exti = this.board.exti;
    for (let l = 0; l < 16; l++) if (diff & (1 << l)) {
      if (sys.extiPort(l) === this.idx) exti.edge(l, (now >> l) & 1);
    }
  }
  // état d'une sortie pour l'affichage (LED) : { on, duty }
  outputState(pin) {
    const m = this.mode(pin);
    if (m === 1) { const on = (this.regs[5] >>> pin) & 1; return { driven: true, on, duty: on }; }
    if (m === 2) {
      const pwm = this.board.pwmDuty(this.idx, pin, this.af(pin));
      if (pwm !== null) return { driven: true, on: pwm > 0.5 ? 1 : 0, duty: pwm };
    }
    return { driven: false, on: this.pinLevel(pin), duty: this.pinLevel(pin) };
  }
}

// ============================================================================ USART (USART v2 des STM32F7)
class USART extends Periph {
  constructor(board, name, base, irq, apb) { super(board, name, base); this.irq = irq; this.apb = apb; this.out = null; }
  reset() {
    super.reset();
    this.tdrFull = false; this.tdr = 0; this.shifting = false; this.shiftLeft = 0;
    this.rxQueue = []; this.rxWait = 0; this.rdr = 0;
    this.isr = 0xC0; // TXE | TC
  }
  get enabled() { return this.regs[0] & 1; }
  charCycles() {
    const brr = this.regs[3] || 1;
    const over8 = (this.regs[0] >>> 15) & 1;
    const div = over8 ? ((brr & 0xFFF0) | ((brr & 7) << 1)) : brr;
    const baud = (over8 ? 2 : 1) * this.board.rcc.pclk(this.apb) / div;
    const bits = 1 + (((this.regs[0] >>> 12) & 1) ? 9 : 8) + (((this.regs[1] >>> 12) & 3) === 2 ? 2 : 1);
    return Math.max(1, bits / baud * this.board.cpuHz);
  }
  get baud() {
    const brr = this.regs[3] || 1;
    return this.board.rcc.pclk(this.apb) / brr;
  }
  read(off) {
    switch (off) {
      case 0x1C: {
        const cr1 = this.regs[0];
        let v = this.isr;
        if ((cr1 & 1) && (cr1 & 8)) v |= 1 << 21;
        if ((cr1 & 1) && (cr1 & 4)) v |= 1 << 22;
        return v >>> 0;
      }
      case 0x24: { const d = this.rdr; this.isr &= ~(1 << 5); this.update(); return d; }
      case 0x28: return this.tdr;
    }
    return super.read(off);
  }
  write(off, v, mask) {
    switch (off) {
      case 0x28: this.writeTDR(v & 0x1FF); return;
      case 0x20: this.isr &= ~(v & 0x00121B5F); this.update(); return;     // ICR
      case 0x18: if (v & 8) this.isr &= ~(1 << 5); if (v & 16) this.isr |= 0x80; this.update(); return; // RQR
      case 0x24: return;
    }
    super.write(off, v, mask);
    this.update();
  }
  writeTDR(d) {
    if (!(this.regs[0] & 1) || !(this.regs[0] & 8)) return;
    this.tdr = d;
    if (!this.shifting) this.startShift(d);
    else { this.tdrFull = true; this.isr &= ~0x80; }
    this.isr &= ~0x40;
    this.update();
  }
  startShift(d) {
    this.shifting = true; this.shiftLeft = this.charCycles();
    if (this.out) this.out(d & 0xFF);
  }
  receive(bytes) { for (const b of bytes) this.rxQueue.push(b); }
  advance(cycles) {
    if (this.shifting) {
      this.shiftLeft -= cycles;
      while (this.shiftLeft <= 0 && this.shifting) {
        if (this.tdrFull) { this.tdrFull = false; this.isr |= 0x80; const over = this.shiftLeft; this.startShift(this.tdr); this.shiftLeft += over; }
        else { this.shifting = false; this.isr |= 0x40; }
        this.update();
      }
    }
    if (this.rxQueue.length && (this.regs[0] & 5) === 5) {
      this.rxWait -= cycles;
      if (this.rxWait <= 0) {
        const b = this.rxQueue.shift();
        if (this.isr & (1 << 5)) this.isr |= 1 << 3; // ORE : l'octet est perdu
        else { this.rdr = b; this.isr |= 1 << 5; }
        this.isr |= 1 << 4; // IDLE (approximation : levé après chaque octet)
        this.rxWait = this.charCycles();
        this.update();
      }
    } else if (!this.rxQueue.length) this.rxWait = 0;
  }
  nextEvent() {
    let n = Infinity;
    if (this.shifting) n = Math.max(1, this.shiftLeft);
    if (this.rxQueue.length && (this.regs[0] & 5) === 5) n = Math.min(n, Math.max(1, this.rxWait));
    return n;
  }
  update() {
    const cr1 = this.regs[0], cr3 = this.regs[2], isr = this.isr;
    const lvl = ((cr1 & 0x80) && (isr & 0x80)) || ((cr1 & 0x40) && (isr & 0x40)) || ((cr1 & 0x20) && (isr & 0x28))
      || ((cr1 & 0x10) && (isr & 0x10)) || ((cr3 & 1) && (isr & 0x0E));
    this.cpu.setIRQLevel(this.irq, lvl ? 1 : 0);
  }
}

// ============================================================================ I2C (v2 des STM32F7)
class I2C extends Periph {
  constructor(board, name, base, irqEv, irqEr) { super(board, name, base); this.irqEv = irqEv; this.irqEr = irqEr; this.devices = new Map(); }
  reset() { super.reset(); this.isr = 1; this.dev = null; this.count = 0; this.rxd = 0; this.active = false; this.reading = false; this.log = []; this.tr = null; this._dispEnd = 0; }
  attach(addr7, dev) { this.devices.set(addr7, dev); }
  detach(addr7) { this.devices.delete(addr7); }
  read(off) {
    if (off === 0x18) return (this.isr | (this.active ? 1 << 15 : 0) | (this.reading ? 1 << 16 : 0)) >>> 0;
    if (off === 0x24) {
      const d = this.rxd;
      if (this.isr & 4) { this.isr &= ~4; this.byteDone(); }
      return d;
    }
    return super.read(off);
  }
  write(off, v, mask) {
    switch (off) {
      case 0x00:
        super.write(off, v, mask);
        if (!(this.regs[0] & 1)) { this.isr = 1; this.active = false; this.dev = null; } // PE = 0 : remise à zéro logicielle
        this.update(); return;
      case 0x04: {
        const old = this.regs[1];
        super.write(off, v, mask);
        const cr2 = this.regs[1];
        if (cr2 & (1 << 13)) { this.regs[1] &= ~(1 << 13); this.start(); }
        else if (this.isr & (1 << 7)) { // TCR : écriture de NBYTES pour la suite du transfert
          this.isr &= ~(1 << 7); this.count = 0; this.next();
        }
        if (this.regs[1] & (1 << 14)) { this.regs[1] &= ~(1 << 14); this.stop(); }
        this.update(); return;
      }
      case 0x1C: this.isr &= ~(v & 0x3F38); this.update(); return; // ICR
      case 0x28:
        if (this.active && !this.reading && (this.isr & 2)) {
          this.isr &= ~3;
          const ok = this.dev ? this.dev.write(v & 0xFF) !== false : false;
          this.trace(v & 0xFF);                           // rejeu oscilloscope
          if (!ok) { this.nack(); this.update(); return; }
          this.byteDone();
        }
        this.update(); return;
    }
    super.write(off, v, mask);
  }
  get nbytes() { return (this.regs[1] >>> 16) & 0xFF; }
  start() {
    const cr2 = this.regs[1];
    const addr = (cr2 & (1 << 11)) ? (cr2 & 0x3FF) : ((cr2 >>> 1) & 0x7F);
    this.reading = !!(cr2 & (1 << 10));
    this.isr &= ~((1 << 6) | (1 << 7) | 4 | 2);
    const dev = this.devices.get(addr);
    this.active = true; this.count = 0;
    if (!dev || (dev.present && !dev.present())) {
      this.dev = null;
      this.isr |= 1 << 4; // NACKF
      if (cr2 & (1 << 25)) this.stop();
      this.update(); return;
    }
    this.dev = dev;
    if (dev.start) dev.start(this.reading);
    this.next();
  }
  next() {
    if (!this.active) return;
    if (this.count >= this.nbytes && this.nbytes !== 0) { this.endOfBlock(); return; }
    if (this.nbytes === 0) { this.endOfBlock(); return; }
    if (this.reading) { this.rxd = this.dev.read() & 0xFF; this.trace(this.rxd); this.isr |= 4; }
    else { this.isr |= 2; this.isr |= 1; }
  }
  byteDone() { this.count++; if (this.count >= this.nbytes) this.endOfBlock(); else this.next(); }
  endOfBlock() {
    const cr2 = this.regs[1];
    if (cr2 & (1 << 24)) this.isr |= 1 << 7;       // TCR
    else if (cr2 & (1 << 25)) this.stop();         // AUTOEND
    else this.isr |= 1 << 6;                       // TC
  }
  nack() { this.isr |= 1 << 4; if (this.regs[1] & (1 << 25)) this.stop(); }
  stop() {
    if (this.dev && this.dev.stop) this.dev.stop();
    this.dev = null; this.active = false; this.reading = false;
    this.isr |= 1 << 5; this.isr |= 1; this.isr &= ~((1 << 6) | (1 << 7) | 2 | 4);
    this.update();
  }
  // Journalise un octet (émis ou lu) pour l'oscilloscope : rejeu étiré, 9 phases
  // par octet (8 bits de données + ACK), à la suite les uns des autres.
  trace(byte) {
    const start = Math.max(this.board.time, this._dispEnd || 0);
    this._dispEnd = start + 9 * SCOPE_TBIT;
    (this.tr || (this.tr = [])).push({ start, end: this._dispEnd, byte: byte & 0xFF });
    if (this.tr.length > 160) this.tr.shift();
  }
  // Niveau logique (0/1) d'une ligne I2C à l'instant scope t : 'scl' | 'sda'.
  // Repos : niveau haut (lignes open-drain + rappel au +).
  scopeLevel(sig, t) {
    const tr = this.tr;
    if (tr) for (let i = tr.length - 1; i >= 0; i--) {
      const e = tr[i]; if (t < e.start || t >= e.end) continue;
      const rel = t - e.start, ph = Math.floor(rel / SCOPE_TBIT);   // 0..8
      if (sig === 'scl') { const f = (rel - ph * SCOPE_TBIT) / SCOPE_TBIT; return (f >= 0.25 && f < 0.75) ? 1 : 0; }
      return ph < 8 ? (e.byte >>> (7 - ph)) & 1 : 0;                // données (MSB d'abord) puis ACK bas
    }
    return 1;
  }
  update() {
    const cr1 = this.regs[0], isr = this.isr;
    const ev = ((cr1 & 2) && (isr & 2)) || ((cr1 & 4) && (isr & 4)) || ((cr1 & 0x10) && (isr & 0x10)) || ((cr1 & 0x20) && (isr & 0x20)) || ((cr1 & 0x40) && (isr & 0xC0));
    const er = (cr1 & 0x80) && (isr & 0x700);
    this.cpu.setIRQLevel(this.irqEv, ev ? 1 : 0);
    this.cpu.setIRQLevel(this.irqEr, er ? 1 : 0);
  }
}

// Durée d'affichage d'un bit sur l'oscilloscope (temps « scope », sans rapport avec
// la fréquence réelle du bus) : ~6 ms/bit → un octet dure ~48 ms, bien visible dans
// la fenêtre de 1 s échantillonnée à ~500 Sa/s. Commun à SPI, I2C et USART.
const SCOPE_TBIT = 0.006;
// ============================================================================ SPI (maître, 8 bits, scrutation)
// Modèle plein duplex minimal : chaque écriture de SPIx->DR échange un octet avec
// le périphérique attaché (this.dev.xfer) et arme RXNE. Suffit pour la HAL et le
// CMSIS-Driver en mode scrutation (TransmitReceive / Send / Receive).
class SPI extends Periph {
  constructor(board, name, base, irq) { super(board, name, base); this.irq = irq; this.dev = null; }
  reset() { super.reset(); this.rxd = 0; this.rxne = false; this.tr = null; this._dispEnd = 0; this._last = null; }
  read(off) {
    if (off === 0x08) {                                   // SR
      let sr = 1 << 1;                                    // TXE : toujours prêt
      if (this.rxne) sr |= (1 << 0) | (1 << 9);           // RXNE + FRLVL = 01
      return sr >>> 0;
    }
    if (off === 0x0C) { this.rxne = false; this.update(); return this.rxd & 0xFF; }   // DR : lecture vide le FIFO RX
    return super.read(off);
  }
  write(off, v, mask) {
    if (off === 0x0C) {                                   // DR : échange plein duplex
      if ((this.regs[0] & (1 << 6)) && (this.regs[0] & (1 << 2))) {    // SPE && MSTR
        this.rxd = this.dev ? (this.dev.xfer(v & 0xFF) & 0xFF) : 0x00;
        this.rxne = true;
        this.trace(v & 0xFF, this.rxd);                   // rejeu oscilloscope
      }
      this.update();
      return;
    }
    super.write(off, v, mask);
    this.update();                                        // CR2 (TXEIE/RXNEIE) ou CR1 (SPE)
  }
  // Journalise un octet échangé pour l'oscilloscope. Les transferts sont logiques
  // (instantanés) : on les rejoue en « temps scope » étiré (SCOPE_TBIT par bit) à la
  // suite les uns des autres pour obtenir une horloge et des données visibles.
  trace(mosi, miso) {
    const cr1 = this.regs[0];
    const start = Math.max(this.board.time, this._dispEnd || 0);
    const e = { start, end: start + 8 * SCOPE_TBIT, mosi, miso, cpol: (cr1 >>> 1) & 1, lsb: (cr1 >>> 7) & 1 };
    this._dispEnd = e.end;
    (this.tr || (this.tr = [])).push(e);
    if (this.tr.length > 160) this.tr.shift();
    this._last = e;
  }
  // Niveau logique (0/1) d'une ligne SPI à l'instant scope t : 'sck' | 'mosi' | 'miso'.
  scopeLevel(sig, t) {
    const cpol = (this.regs[0] >>> 1) & 1, tr = this.tr;
    if (tr) for (let i = tr.length - 1; i >= 0; i--) {
      const e = tr[i]; if (t < e.start || t >= e.end) continue;
      const rel = t - e.start, bit = Math.floor(rel / SCOPE_TBIT), idx = e.lsb ? bit : 7 - bit;
      if (sig === 'sck') { const ph = (rel - bit * SCOPE_TBIT) / SCOPE_TBIT, act = ph >= 0.25 && ph < 0.75; return e.cpol ? (act ? 0 : 1) : (act ? 1 : 0); }
      return ((sig === 'mosi' ? e.mosi : e.miso) >>> idx) & 1;
    }
    if (sig === 'sck') return cpol;                       // repos : niveau CPOL
    return this._last ? ((sig === 'mosi' ? this._last.mosi : this._last.miso) & 1) : 0;
  }
  // Interruption SPI (le CMSIS-Driver est piloté par IT) : TXE est toujours prêt,
  // RXNE dès qu'un octet a été échangé. CR2 : RXNEIE = bit6, TXEIE = bit7.
  update() {
    const cr2 = this.regs[1];
    const txe = 1;                                        // toujours prêt dans ce modèle
    const level = ((cr2 & (1 << 7)) && txe) || ((cr2 & (1 << 6)) && this.rxne) ? 1 : 0;
    this.cpu.setIRQLevel(this.irq, level);
  }
}

// ============================================================================ Timers
class TIM extends Periph {
  constructor(board, name, base, opts) {
    super(board, name, base);
    this.bits32 = !!opts.bits32; this.apb = opts.apb; this.irqUp = opts.irqUp; this.irqCC = opts.irqCC ?? opts.irqUp; this.advanced = !!opts.advanced;
    this.channels = opts.channels ?? 4;
  }
  reset() { super.reset(); this.regs[0x2C >> 2] = this.bits32 ? 0xFFFFFFFF : 0xFFFF; this.frac = 0; this.psc = 0; this.arr = this.regs[0x2C >> 2]; this.cnt = 0; }
  get running() { return this.regs[0] & 1; }
  read(off) {
    if (off === 0x24) { if (this.encoderMode) this.encSync(); return this.cnt >>> 0; }
    if (off === 0x00 && this.encoderMode) { this.encSync(); return (this.regs[0] & ~0x10) | (this.encDir ? 0x10 : 0); }
    return super.read(off);
  }
  // mode codeur incrémental (SMCR.SMS = 1, 2 ou 3) : le compteur suit la position du codeur branché sur CH1/CH2
  get encoderMode() { const sms = this.regs[0x08 >> 2] & 7; return sms >= 1 && sms <= 3; }
  encSync() {
    const r = this.regs;
    const src = this.board.encoderFor(this);
    if (!src || !(r[0] & 1)) { this.encLast = undefined; return; }
    const sms = r[0x08 >> 2] & 7;
    const unit = sms === 3 ? src.c4 : Math.floor(src.c4 / 2);
    if (this.encLast === undefined) { this.encLast = unit; return; }
    let d = unit - this.encLast; this.encLast = unit;
    if (!d) return;
    if (r[8] & 2) d = -d;                       // CC1P : sens inversé
    this.encDir = d < 0;
    const period = this.arr + 1;
    let c = this.cnt + d;
    if (c >= period || c < 0) { if (!(r[0] & 2)) r[4] |= 1; c = ((c % period) + period) % period; this.update(); }
    this.cnt = c;
  }
  write(off, v, mask) {
    const r = this.regs;
    this.board.pwmEpoch++;
    switch (off) {
      case 0x10: r[4] &= (v | ~mask); this.update(); return;           // SR : effacement par 0
      case 0x14:                                                       // EGR
        if (v & 1) { this.cnt = 0; this.frac = 0; this.psc = r[0x28 >> 2] & 0xFFFF; this.arr = r[0x2C >> 2]; if (!(r[0] & 4)) r[4] |= 1; }
        r[4] |= v & 0x1E;
        this.update(); return;
      case 0x24: this.cnt = this.bits32 ? v >>> 0 : v & 0xFFFF; return;
      case 0x2C: super.write(off, v, mask); if (!(r[0] & 0x80)) this.arr = r[0x2C >> 2]; return; // sans ARPE : immédiat
    }
    super.write(off, v, mask);
    if (off === 0x0C) this.update();
  }
  get clock() { return this.board.rcc.timclk(this.apb); }
  ticksPerCycle() { return this.clock / this.board.cpuHz / (this.psc + 1); }
  advance(cycles) {
    if (!(this.regs[0] & 1)) return;
    if (this.encoderMode) { this.encSync(); return; }
    const t = cycles * this.ticksPerCycle() + this.frac;
    let ticks = Math.floor(t); this.frac = t - ticks;
    if (ticks <= 0) return;
    const r = this.regs;
    const period = this.arr + 1;
    const old = this.cnt;
    let c = old + ticks;
    if (c >= period) {
      // dépassement : drapeaux de comparaison sur la portion parcourue, puis débordement
      this.compareFlags(old, period);
      const wraps = Math.floor(c / period);
      c = c % period;
      if (!(r[0] & 2)) { if (!(r[0] & 4) || true) r[4] |= 1; }
      this.psc = r[0x28 >> 2] & 0xFFFF; this.arr = r[0x2C >> 2];
      if (r[0] & 8) { r[0] &= ~1; c = 0; } // OPM
      if (wraps > 1 || c > 0) this.compareFlags(-1, c + 1);
      this.cnt = c;
    } else { this.compareFlags(old, c + 1); this.cnt = c; }
    this.update();
  }
  compareFlags(from, to) {
    const r = this.regs;
    for (let ch = 0; ch < this.channels && ch < 4; ch++) {
      const ccr = r[(0x34 >> 2) + ch];
      if (ccr > from && ccr < to) r[4] |= 2 << ch;
    }
  }
  nextEvent() {
    const r = this.regs;
    if (!(r[0] & 1) || !(r[3] & 0x1F) || this.encoderMode) return Infinity;
    const tpc = this.ticksPerCycle(); if (tpc <= 0) return Infinity;
    let ticks = this.arr + 1 - this.cnt;
    for (let ch = 0; ch < 4; ch++) if (r[3] & (2 << ch)) { const ccr = r[(0x34 >> 2) + ch]; if (ccr > this.cnt) ticks = Math.min(ticks, ccr - this.cnt); }
    return Math.max(1, (ticks - this.frac) / tpc);
  }
  update() {
    const r = this.regs, sr = r[4], dier = r[3];
    const up = (sr & dier & 1) ? 1 : 0;
    const cc = (sr & dier & 0x1E) ? 1 : 0;
    if (this.irqUp === this.irqCC) this.cpu.setIRQLevel(this.irqUp, up | cc);
    else { this.cpu.setIRQLevel(this.irqUp, up); this.cpu.setIRQLevel(this.irqCC, cc); }
  }
  // rapport cyclique d'une voie en mode PWM (ou null si la voie n'est pas en sortie)
  duty(ch, comp = false) {
    const r = this.regs;
    if (((r[(0x18 >> 2) + ((ch - 1) >> 1)] >>> (((ch - 1) & 1) * 8)) & 3) !== 0) return null; // CCxS : voie en entrée
    if (comp) {                                          // sortie complémentaire CHxN (TIM1/TIM8, sans temps mort)
      if (!(r[8] & (4 << (4 * (ch - 1))))) return null;  // CCxNE
      const save = r[8];
      r[8] = (save | (1 << (4 * (ch - 1)))) & ~(2 << (4 * (ch - 1)));
      const d = this.duty(ch);
      r[8] = save;
      if (d === null) return null;
      const npol = (save >>> (4 * (ch - 1) + 3)) & 1;
      return npol ? d : 1 - d;
    }
    if (!(r[8] & (1 << (4 * (ch - 1))))) return null;   // CCxE
    if (this.advanced && !(r[0x44 >> 2] & 0x8000)) return null; // MOE
    const ccmr = r[(0x18 >> 2) + ((ch - 1) >> 1)] >>> (((ch - 1) & 1) * 8);
    const ocm = ((ccmr >>> 4) & 7) | ((ccmr >>> 13) & 8);
    const pol = (r[8] >>> (4 * (ch - 1) + 1)) & 1;
    const arr = r[0x2C >> 2] + 1, ccr = r[(0x34 >> 2) + ch - 1];
    let d;
    if (ocm === 6) d = Math.min(1, ccr / arr);
    else if (ocm === 7) d = 1 - Math.min(1, ccr / arr);
    else if (ocm === 4) d = 0; else if (ocm === 5) d = 1;
    else if (ocm === 3) d = 0.5;
    else return null;
    if (!(r[0] & 1) && ocm >= 6) d = 0;
    return pol ? 1 - d : d;
  }
}

// ============================================================================ ADC1/2/3 + commun
const ADC_PINS = { // ADC3 : voie -> [port, broche]
  0: [0, 0], 1: [0, 1], 2: [0, 2], 3: [0, 3], 4: [5, 6], 5: [5, 7], 6: [5, 8], 7: [5, 9], 8: [5, 10], 9: [5, 3],
  10: [2, 0], 11: [2, 1], 12: [2, 2], 13: [2, 3], 14: [5, 4], 15: [5, 5],
};
const ADC12_PINS = { 0: [0, 0], 1: [0, 1], 2: [0, 2], 3: [0, 3], 4: [0, 4], 5: [0, 5], 6: [0, 6], 7: [0, 7], 8: [1, 0], 9: [1, 1], 10: [2, 0], 11: [2, 1], 12: [2, 2], 13: [2, 3], 14: [2, 4], 15: [2, 5] };
class ADC extends Periph {
  constructor(board) { super(board, 'ADC', 0x40012000); }
  reset() { super.reset(); this.busy = [0, 0, 0]; this.seqPos = [0, 0, 0]; }
  unit(off) { return off >> 8; }
  read(off) {
    const u = off >> 8, o = off & 0xFF;
    if (u === 3) {
      if (o === 0x00) { const r = this.regs; return (r[0] & 0x3F) | ((r[64] & 0x3F) << 8) | ((r[128] & 0x3F) << 16); } // CSR
      return super.read(off);
    }
    if (o === 0x4C) { const v = this.regs[(off >> 2)]; this.regs[(u * 0x100) >> 2] &= ~2; this.update(); return v; } // DR : efface EOC
    return super.read(off);
  }
  write(off, v, mask) {
    const u = off >> 8, o = off & 0xFF, b = (u * 0x100) >> 2, r = this.regs;
    if (u < 3 && o === 0x00) { r[b] &= (v | ~mask | ~0x3F); this.update(); return; }
    super.write(off, v, mask);
    if (u < 3 && o === 0x08) {
      if (!(r[b + 2] & 1)) { this.busy[u] = 0; return; }
      if (r[b + 2] & (1 << 30)) { r[b + 2] &= ~(1 << 30); this.startConv(u); }
    }
    if (u < 3 && o === 0x04) this.update();
  }
  convCycles(u) {
    const pre = [2, 4, 6, 8][(this.regs[(0x304) >> 2] >>> 16) & 3];
    const adcclk = this.board.rcc.pclk(2) / pre;
    const res = [12, 10, 8, 6][(this.regs[((u * 0x100) + 4) >> 2] >>> 24) & 3];
    return Math.max(1, (15 + res) / adcclk * this.board.cpuHz);
  }
  startConv(u) { this.busy[u] = this.convCycles(u); this.regs[(u * 0x100) >> 2] |= 1 << 4; }
  channelVoltage(u, ch) {
    if (ch === 17) return 1.21;                         // VREFINT
    if (ch === 18) return 0.76 + 0.0025 * (30 - 25);    // capteur de température (≈ 30 °C)
    const map = u === 2 ? ADC_PINS : ADC12_PINS;
    const p = map[ch]; if (!p) return 0;
    const g = this.board.gpio[p[0]];
    // L'entrée ADC est reliée au nœud quel que soit le mode GPIO : une source
    // analogique (potentiomètre, tachy, courant) est lue même si le firmware
    // n'a pas (encore) basculé la broche en mode analogique.
    if (g.analog[p[1]]) return g.analog[p[1]];
    if (g.mode(p[1]) !== 3) return g.pinLevel(p[1]) ? 3.3 : 0;
    return 0;
  }
  finish(u) {
    const r = this.regs, b = (u * 0x100) >> 2;
    const sqrLen = ((r[b + (0x2C >> 2)] >>> 20) & 15) + 1;
    const scan = (r[b + 1] >>> 8) & 1;
    const pos = scan ? this.seqPos[u] % sqrLen : 0;
    const sqr = pos < 6 ? r[b + (0x34 >> 2)] : pos < 12 ? r[b + (0x30 >> 2)] : r[b + (0x2C >> 2)];
    const ch = (sqr >>> ((pos % 6) * 5)) & 31;
    const resBits = [12, 10, 8, 6][(r[b + 1] >>> 24) & 3];
    const full = (1 << resBits) - 1;
    let val = Math.round(Math.max(0, Math.min(3.3, this.channelVoltage(u, ch))) / 3.3 * full);
    if (r[b + 2] & (1 << 11)) val <<= 16 - resBits; // ALIGN gauche
    r[b + (0x4C >> 2)] = val;
    if (r[b] & 2) r[b] |= 1 << 5;     // OVR
    r[b] |= 2;                         // EOC
    this.seqPos[u] = scan ? (pos + 1) % sqrLen : 0;
    const cont = r[b + 2] & 2;
    if (cont || (scan && this.seqPos[u] !== 0)) this.busy[u] = this.convCycles(u);
    else { this.busy[u] = 0; r[b] &= ~(1 << 4); }
    this.update();
  }
  advance(cycles) {
    for (let u = 0; u < 3; u++) if (this.busy[u] > 0) { this.busy[u] -= cycles; if (this.busy[u] <= 0) this.finish(u); }
  }
  nextEvent() { let n = Infinity; for (let u = 0; u < 3; u++) if (this.busy[u] > 0) n = Math.min(n, this.busy[u]); return n; }
  update() {
    let lvl = 0;
    for (let u = 0; u < 3; u++) { const b = (u * 0x100) >> 2; const sr = this.regs[b], cr1 = this.regs[b + 1]; if (((cr1 & 0x20) && (sr & 2)) || ((cr1 & (1 << 26)) && (sr & 0x20))) lvl = 1; }
    this.cpu.setIRQLevel(18, lvl);
  }
}

// ============================================================================ LTDC
class LTDC extends Periph {
  reset() {
    super.reset();
    this.regs[0x18 >> 2] = 0x00002220;
    this.shadow = new Uint32Array(this.regs.length);
    this.lineCycles = 0; this.line = 0; this.frames = 0; this.pendingVBR = false;
  }
  read(off) {
    if (off === 0x38) return this.regs[0x38 >> 2];
    if (off === 0x44) return ((0 << 16) | (this.line & 0x7FF)) >>> 0; // CPSR
    if (off === 0x48) { const tw = this.regs[0x14 >> 2] & 0x7FF, aw = this.regs[0x10 >> 2] & 0x7FF; return this.line > aw ? 1 : 2; }
    return super.read(off);
  }
  write(off, v, mask) {
    if (off === 0x3C) { this.regs[0x38 >> 2] &= ~v; this.update(); return; }
    if (off === 0x24) {
      if (v & 1) { this.shadow.set(this.regs); this.regs[0x38 >> 2] |= 8; this.update(); }
      else if (v & 2) this.pendingVBR = true;
      return;
    }
    super.write(off, v, mask);
    if (off === 0x34) this.update();
    if (!this.shadowInit) { this.shadowInit = true; }
    // registres non « ombrés » : on les recopie immédiatement
    if (off < 0x84 && off !== 0x24) this.shadow[off >> 2] = this.regs[off >> 2];
  }
  get enabled() { return this.regs[0x18 >> 2] & 1; }
  get totalLines() { return (this.regs[0x14 >> 2] & 0x7FF) + 1; }
  frameCycles() {
    const tw = ((this.regs[0x14 >> 2] >>> 16) & 0xFFF) + 1, th = this.totalLines;
    const pix = this.board.rcc.lcdclk;
    let fps = pix > 0 ? pix / (tw * th) : 60;
    if (!(fps >= 15 && fps <= 200)) fps = 60;
    return this.board.cpuHz / fps;
  }
  advance(cycles) {
    if (!this.enabled) return;
    const fc = this.frameCycles(), th = this.totalLines;
    const lc = fc / th;
    this.lineCycles += cycles;
    while (this.lineCycles >= lc) {
      this.lineCycles -= lc;
      this.line++;
      if (this.line === (this.regs[0x40 >> 2] & 0x7FF)) { this.regs[0x38 >> 2] |= 1; this.update(); }
      if (this.line >= th) {
        this.line = 0; this.frames++;
        if (this.pendingVBR) { this.pendingVBR = false; this.shadow.set(this.regs); this.regs[0x38 >> 2] |= 8; this.update(); }
      }
    }
  }
  nextEvent() {
    if (!this.enabled) return Infinity;
    const ier = this.regs[0x34 >> 2];
    if (!(ier & 9) && !this.pendingVBR) return Infinity;
    const lc = this.frameCycles() / this.totalLines;
    const lip = this.regs[0x40 >> 2] & 0x7FF;
    let lines = this.totalLines - this.line;
    if ((ier & 1) && lip > this.line) lines = Math.min(lines, lip - this.line);
    return Math.max(1, lines * lc - this.lineCycles);
  }
  update() { const s = this.regs[0x38 >> 2] & this.regs[0x34 >> 2]; this.cpu.setIRQLevel(88, (s & 9) ? 1 : 0); this.cpu.setIRQLevel(89, (s & 6) ? 1 : 0); }
  // description des couches actives pour le rendu
  layers() {
    const s = this.shadow;
    const ahbp = (s[0x0C >> 2] >>> 16) & 0xFFF, avbp = s[0x0C >> 2] & 0x7FF;
    const aw = (s[0x10 >> 2] >>> 16) & 0xFFF, ah = s[0x10 >> 2] & 0x7FF;
    const out = [];
    for (let l = 0; l < 2; l++) {
      const b = (0x84 + l * 0x80) >> 2;
      if (!(s[b] & 1)) continue;
      const whpcr = s[b + 1], wvpcr = s[b + 2];
      out.push({
        x0: (whpcr & 0xFFF) - ahbp - 1, x1: ((whpcr >>> 16) & 0xFFF) - ahbp - 1,
        y0: (wvpcr & 0x7FF) - avbp - 1, y1: ((wvpcr >>> 16) & 0x7FF) - avbp - 1,
        pf: s[b + 4] & 7, alpha: s[b + 5] & 0xFF, dccr: s[b + 6], bf: s[b + 7],
        addr: s[b + 10], pitch: (s[b + 11] >>> 16) & 0x1FFF, lineLen: (s[b + 11] & 0x1FFF) - 3,
        lines: s[b + 12] & 0x7FF, clut: (s[b] & 0x10) ? (this.clut?.[l] ?? null) : null,
        colorKey: (s[b] & 2) ? s[b + 3] : null,
      });
    }
    return { width: aw - ahbp, height: ah - avbp, bg: s[0x2C >> 2] & 0xFFFFFF, layers: out, ahbp, avbp };
  }
}
// CLUT : écritures dans LxCLUTWR
LTDC.prototype._write = LTDC.prototype.write;
LTDC.prototype.write = function (off, v, mask) {
  if (off === 0xC4 || off === 0x144) {
    const l = off === 0xC4 ? 0 : 1;
    this.clut = this.clut || [new Uint32Array(256), new Uint32Array(256)];
    this.clut[l][(v >>> 24) & 0xFF] = v & 0xFFFFFF;
    return;
  }
  this._write(off, v, mask);
};

// ============================================================================ DMA2D
class DMA2D extends Periph {
  reset() { super.reset(); this.fgClut = new Uint32Array(256); this.bgClut = new Uint32Array(256); }
  write(off, v, mask) {
    if (off === 0x08) { this.regs[1] &= ~(v & 0x3F); this.update(); return; }
    if (off >= 0x400 && off < 0x800) { this.fgClut[(off - 0x400) >> 2] = v; return; }
    if (off >= 0x800 && off < 0xC00) { this.bgClut[(off - 0x800) >> 2] = v; return; }
    super.write(off, v, mask);
    if (off === 0x00 && (this.regs[0] & 1)) this.run();
    if (off === 0x1C && (v & 0x20)) { this.loadClut(true); this.regs[7] &= ~0x20; }
    if (off === 0x24 && (v & 0x20)) { this.loadClut(false); this.regs[9] &= ~0x20; }
  }
  read(off) {
    if (off >= 0x400 && off < 0x800) return this.fgClut[(off - 0x400) >> 2];
    if (off >= 0x800 && off < 0xC00) return this.bgClut[(off - 0x800) >> 2];
    return super.read(off);
  }
  loadClut(fg) {
    const r = this.regs, b = this.board;
    const ccr = fg ? r[7] : r[9], addr = fg ? r[0x2C >> 2] : r[0x30 >> 2];
    const n = ((ccr >>> 8) & 0xFF) + 1, rgb = (ccr >>> 4) & 1;
    const clut = fg ? this.fgClut : this.bgClut;
    for (let i = 0; i < n; i++) {
      if (rgb) { const a = addr + i * 3; clut[i] = 0xFF000000 | (b.rawRead8(a + 2) << 16) | (b.rawRead8(a + 1) << 8) | b.rawRead8(a); }
      else clut[i] = b.rawRead32(addr + i * 4);
    }
    r[1] |= 0x10; // CTCIF
    this.update();
  }
  static bpp(cm) { return [4, 3, 2, 2, 2, 1, 1, 2, 0.5, 1, 0.5][cm] ?? 4; }
  readPixel(addr, cm, clut, idx) {
    const b = this.board;
    switch (cm) {
      case 0: return b.rawRead32(addr) >>> 0;
      case 1: return (0xFF000000 | (b.rawRead8(addr + 2) << 16) | (b.rawRead8(addr + 1) << 8) | b.rawRead8(addr)) >>> 0;
      case 2: { const p = b.rawRead16(addr); return (0xFF000000 | (((p >> 11) * 527 + 23) >> 6) << 16 | ((((p >> 5) & 63) * 259 + 33) >> 6) << 8 | (((p & 31) * 527 + 23) >> 6)) >>> 0; }
      case 3: { const p = b.rawRead16(addr); return ((p & 0x8000 ? 0xFF000000 : 0) | (((p >> 10) & 31) * 255 / 31 << 16) | (((p >> 5) & 31) * 255 / 31 << 8) | ((p & 31) * 255 / 31)) >>> 0; }
      case 4: { const p = b.rawRead16(addr); return ((((p >> 12) * 17) << 24) | (((p >> 8) & 15) * 17 << 16) | (((p >> 4) & 15) * 17 << 8) | ((p & 15) * 17)) >>> 0; }
      case 5: return clut[b.rawRead8(addr)] >>> 0;
      case 6: { const p = b.rawRead8(addr); return ((((p >> 4) * 17) << 24) | (clut[p & 15] & 0xFFFFFF)) >>> 0; }
      case 7: { const p = b.rawRead16(addr); return (((p >> 8) << 24) | (clut[p & 0xFF] & 0xFFFFFF)) >>> 0; }
      case 8: { const p = b.rawRead8(addr); return clut[(idx & 1) ? p >> 4 : p & 15] >>> 0; }
      case 9: return (b.rawRead8(addr) << 24) >>> 0;
      case 10: { const p = b.rawRead8(addr); return ((((idx & 1) ? p >> 4 : p & 15) * 17) << 24) >>> 0; }
    }
    return 0;
  }
  writePixel(addr, cm, c) {
    const b = this.board;
    const a = c >>> 24, r = (c >>> 16) & 255, g = (c >>> 8) & 255, bl = c & 255;
    switch (cm) {
      case 0: b.rawWrite32(addr, c >>> 0); break;
      case 1: b.rawWrite8(addr, bl); b.rawWrite8(addr + 1, g); b.rawWrite8(addr + 2, r); break;
      case 2: b.rawWrite16(addr, ((r >> 3) << 11) | ((g >> 2) << 5) | (bl >> 3)); break;
      case 3: b.rawWrite16(addr, ((a >> 7) << 15) | ((r >> 3) << 10) | ((g >> 3) << 5) | (bl >> 3)); break;
      case 4: b.rawWrite16(addr, ((a >> 4) << 12) | ((r >> 4) << 8) | ((g >> 4) << 4) | (bl >> 4)); break;
    }
  }
  applyAlpha(c, pfccr, fixedColor) {
    const am = (pfccr >>> 16) & 3, alpha = pfccr >>> 24;
    let a = c >>> 24;
    if (am === 1) a = alpha; else if (am === 2) a = (a * alpha / 255) | 0;
    return ((a << 24) | (c & 0xFFFFFF)) >>> 0;
  }
  run() {
    const r = this.regs;
    const mode = (r[0] >>> 16) & 3;
    const nlr = r[0x44 >> 2], pl = (nlr >>> 16) & 0x3FFF, nl = nlr & 0xFFFF;
    const ocm = r[0x34 >> 2] & 7, obpp = DMA2D.bpp(ocm);
    const omar = r[0x3C >> 2], oor = r[0x40 >> 2] & 0x3FFF;
    const fgcm = r[7] & 15, bgcm = r[9] & 15;
    const fgmar = r[3], fgor = r[4] & 0x3FFF, bgmar = r[5], bgor = r[6] & 0x3FFF;
    const fbpp = DMA2D.bpp(fgcm), bbpp = DMA2D.bpp(bgcm);
    if (mode === 3) { // registre vers mémoire
      const oc = r[0x38 >> 2];
      let col;
      switch (ocm) {
        case 0: col = oc >>> 0; break;
        case 1: col = 0xFF000000 | (oc & 0xFFFFFF); break;
        case 2: col = 0xFF000000 | ((((oc >> 11) & 31) << 3) << 16) | ((((oc >> 5) & 63) << 2) << 8) | ((oc & 31) << 3); break;
        default: col = oc;
      }
      if (ocm === 2 || ocm === 3 || ocm === 4) {
        for (let y = 0; y < nl; y++) { let a = omar + y * (pl + oor) * obpp; for (let x = 0; x < pl; x++, a += 2) this.board.rawWrite16(a, oc & 0xFFFF); }
      } else if (ocm === 0) {
        this.board.fill32(omar, pl, nl, (pl + oor) * 4, oc >>> 0);
      } else {
        for (let y = 0; y < nl; y++) for (let x = 0; x < pl; x++) this.writePixel(omar + (y * (pl + oor) + x) * obpp, ocm, col);
      }
    } else {
      // copies rapides sans conversion
      if (mode === 0 && fgcm === ocm && (obpp === 2 || obpp === 4)) {
        this.board.copyRect(fgmar, (pl + fgor) * obpp, omar, (pl + oor) * obpp, pl * obpp, nl);
      } else {
        for (let y = 0; y < nl; y++) {
          for (let x = 0; x < pl; x++) {
            const fi = y * (pl + fgor) + x;
            let fg = this.readPixel(fgmar + Math.floor(fi * fbpp), fgcm, this.fgClut, fi);
            fg = this.applyAlpha(fg, r[7]);
            if (fgcm === 9 || fgcm === 10) fg = ((fg & 0xFF000000) | (r[8] & 0xFFFFFF)) >>> 0;
            let outc = fg;
            if (mode === 2) {
              const bi = y * (pl + bgor) + x;
              let bg = this.readPixel(bgmar + Math.floor(bi * bbpp), bgcm, this.bgClut, bi);
              bg = this.applyAlpha(bg, r[9]);
              const af = fg >>> 24, ab = bg >>> 24;
              const amul = (af * ab / 255);
              const ao = af + ab - amul;
              if (ao <= 0) outc = 0;
              else {
                const ch = (s) => Math.round((((fg >>> s) & 255) * af + ((bg >>> s) & 255) * ab - ((bg >>> s) & 255) * amul) / ao);
                outc = ((Math.round(ao) << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)) >>> 0;
              }
            }
            this.writePixel(omar + (y * (pl + oor) + x) * obpp, ocm, outc);
          }
        }
      }
    }
    r[0] &= ~1;
    r[1] |= 2; // TCIF
    this.board.stats.dma2d++; this.board.fbDirty = true;
    this.update();
  }
  update() { const s = this.regs[1], cr = this.regs[0]; this.cpu.setIRQLevel(90, ((s & 2) && (cr & 0x200)) || ((s & 0x10) && (cr & 0x1000)) ? 1 : 0); }
}

// ============================================================================ divers
class FMC extends Periph { read(off) { if (off === 0x158) return 0; return super.read(off); } } // SDSR : jamais occupé
class RNG extends Periph {
  read(off) {
    if (off === 0x04) return (this.regs[0] & 4) ? 1 : 0;
    if (off === 0x08) return (Math.random() * 0x100000000) >>> 0;
    return super.read(off);
  }
  write(off, v, mask) { super.write(off, v, mask); this.cpu.setIRQLevel(80, (this.regs[0] & 0xC) === 0xC ? 1 : 0); }
}
class CRC extends Periph {
  reset() { super.reset(); this.regs[0] = 0xFFFFFFFF; this.regs[4] = 0xFFFFFFFF; this.regs[5] = 0x04C11DB7; }
  write(off, v, mask) {
    if (off === 0x00) {
      const size = mask === 0xFF ? 8 : mask === 0xFFFF ? 16 : 32;
      // seuls les accès 32 bits alignés sont fréquents (HAL) ; les accès partiels utilisent l'octet bas
      this.feed(size === 32 ? v >>> 0 : (v & mask) >>> 0, size);
      return;
    }
    super.write(off, v, mask);
    if (off === 0x08 && (v & 1)) { this.regs[0] = this.regs[4]; this.regs[2] &= ~1; }
  }
  feed(data, size) {
    const cr = this.regs[2], poly = this.regs[5];
    const revIn = (cr >>> 5) & 3, revOut = (cr >>> 7) & 1;
    const psize = [32, 16, 8, 7][(cr >>> 3) & 3];
    const rbits = (v, n) => { let r = 0; for (let i = 0; i < n; i++) if (v & (1 << i)) r |= 1 << (n - 1 - i); return r >>> 0; };
    if (revIn === 1) { let o = 0; for (let i = 0; i < size; i += 8) o |= rbits((data >>> i) & 255, 8) << i; data = o >>> 0; }
    else if (revIn === 2 && size >= 16) { let o = 0; for (let i = 0; i < size; i += 16) o |= rbits((data >>> i) & 0xFFFF, 16) << i; data = o >>> 0; }
    else if (revIn === 3) data = rbits(data, size);
    let crc = this.raw ?? this.regs[0];
    if (revOut) crc = rbits(crc, psize);
    const top = 2 ** (psize - 1), msk = psize === 32 ? 0xFFFFFFFF : (1 << psize) - 1;
    crc = (crc ^ (size >= psize ? data : data * 2 ** (psize - size))) >>> 0;
    if (size < psize) crc = (crc ^ 0) >>> 0;
    for (let i = 0; i < size; i++) crc = (crc & top) ? (((crc * 2) ^ poly) & msk) >>> 0 : ((crc * 2) & msk) >>> 0;
    this.regs[0] = revOut ? rbits(crc, psize) : crc;
  }
}
class IWDG extends Periph {
  reset() { super.reset(); this.regs[1] = 0; this.regs[2] = 0xFFF; this.started = false; this.counter = 0xFFF; this.frac = 0; }
  write(off, v, mask) {
    if (off === 0x00) {
      v &= 0xFFFF;
      if (v === 0xCCCC) { this.started = true; this.counter = this.regs[2] & 0xFFF; this.board.notice('Chien de garde (IWDG) démarré'); }
      else if (v === 0xAAAA) this.counter = this.regs[2] & 0xFFF;
      else if (v === 0x5555) this.unlocked = true;
      return;
    }
    if ((off === 0x04 || off === 0x08 || off === 0x10) && !this.unlocked) return;
    super.write(off, v, mask);
  }
  read(off) { if (off === 0x0C) return 0; return super.read(off); }
  advance(cycles) {
    if (!this.started) return;
    const div = 4 << Math.min(6, this.regs[1] & 7);
    const t = cycles / this.board.cpuHz * 32000 / div + this.frac;
    const n = Math.floor(t); this.frac = t - n;
    this.counter -= n;
    if (this.counter <= 0) { this.board.notice('Reset par le chien de garde (IWDG)'); this.board.requestReset('iwdg'); }
  }
}

// ============================================================================ carte
export class Board {
  constructor() {
    this.flash = new Uint8Array(1 * MB);
    this.flash32 = new Uint32Array(this.flash.buffer); this.flash16 = new Uint16Array(this.flash.buffer); this.flashDV = new DataView(this.flash.buffer);
    this.itcm = new Uint8Array(16 * KB); this.itcmDV = new DataView(this.itcm.buffer);
    this.sram = new Uint8Array(320 * KB); this.sram32 = new Uint32Array(this.sram.buffer); this.sram16 = new Uint16Array(this.sram.buffer); this.sramDV = new DataView(this.sram.buffer);
    this.bkp = new Uint8Array(4 * KB); this.bkpDV = new DataView(this.bkp.buffer);
    this.sdram = new Uint8Array(8 * MB); this.sdram32 = new Uint32Array(this.sdram.buffer); this.sdram16 = new Uint16Array(this.sdram.buffer); this.sdramDV = new DataView(this.sdram.buffer);
    this.qspi = null;
    this.stats = { dma2d: 0 };
    this.warnings = []; this.onWarn = null; this.onNotice = null;
    this.cpu = new CortexM7(this);
    this.pmap = new Map();
    this.periphs = [];
    const add = (p) => { this.periphs.push(p); for (let a = p.base; a < p.base + p.size; a += 0x400) this.pmap.set(a >>> 10, p); return p; };
    this.rcc = add(new RCC(this, 'RCC', 0x40023800));
    this.pwr = add(new PWR(this, 'PWR', 0x40007000));
    this.flashif = add(new FlashIF(this, 'FLASH', 0x40023C00));
    this.syscfg = add(new SYSCFG(this, 'SYSCFG', 0x40013800));
    this.exti = add(new EXTI(this, 'EXTI', 0x40013C00));
    this.gpio = []; for (let i = 0; i < 11; i++) this.gpio.push(add(new GPIO(this, i)));
    this.usart1 = add(new USART(this, 'USART1', 0x40011000, 37, 2));
    this.usart6 = add(new USART(this, 'USART6', 0x40011400, 71, 2));
    add(new USART(this, 'USART2', 0x40004400, 38, 1)); add(new USART(this, 'USART3', 0x40004800, 39, 1));
    add(new USART(this, 'UART4', 0x40004C00, 52, 1)); add(new USART(this, 'UART5', 0x40005000, 53, 1));
    add(new USART(this, 'UART7', 0x40007800, 82, 1)); add(new USART(this, 'UART8', 0x40007C00, 83, 1));
    this.i2c1 = add(new I2C(this, 'I2C1', 0x40005400, 31, 32));
    this.i2c2 = add(new I2C(this, 'I2C2', 0x40005800, 33, 34));
    this.i2c3 = add(new I2C(this, 'I2C3', 0x40005C00, 72, 73));
    this.i2c4 = add(new I2C(this, 'I2C4', 0x40006000, 95, 96));
    this.spi2 = add(new SPI(this, 'SPI2', 0x40003800, 36));   // SPI du connecteur Arduino (D11/D12/D13)
    this.tim = {};
    const T = (n, base, o) => { this.tim[n] = add(new TIM(this, 'TIM' + n, base, o)); };
    T(1, 0x40010000, { apb: 2, irqUp: 25, irqCC: 27, advanced: true }); T(8, 0x40010400, { apb: 2, irqUp: 44, irqCC: 46, advanced: true });
    T(2, 0x40000000, { apb: 1, irqUp: 28, bits32: true }); T(3, 0x40000400, { apb: 1, irqUp: 29 }); T(4, 0x40000800, { apb: 1, irqUp: 30 });
    T(5, 0x40000C00, { apb: 1, irqUp: 50, bits32: true }); T(6, 0x40001000, { apb: 1, irqUp: 54, channels: 0 }); T(7, 0x40001400, { apb: 1, irqUp: 55, channels: 0 });
    T(9, 0x40014000, { apb: 2, irqUp: 24, channels: 2 }); T(10, 0x40014400, { apb: 2, irqUp: 25, channels: 1 }); T(11, 0x40014800, { apb: 2, irqUp: 26, channels: 1 });
    T(12, 0x40001800, { apb: 1, irqUp: 43, channels: 2 }); T(13, 0x40001C00, { apb: 1, irqUp: 44, channels: 1 }); T(14, 0x40002000, { apb: 1, irqUp: 45, channels: 1 });
    this.adc = add(new ADC(this));
    this.ltdc = add(new LTDC(this, 'LTDC', 0x40016800));
    this.dma2d = add(new DMA2D(this, 'DMA2D', 0x4002B000, 0xC00));
    this.fmc = add(new FMC(this, 'FMC', 0xA0000000));
    this.rng = add(new RNG(this, 'RNG', 0x50060800));
    this.crc = add(new CRC(this, 'CRC', 0x40023000));
    this.iwdg = add(new IWDG(this, 'IWDG', 0x40003000));
    this.net = new VirtualPC();                                    // PC virtuel au bout du câble Ethernet
    this.eth = add(new (ethernet(Periph))(this, this.net));
    this.cpuHz = HSI;
    this.time = 0;               // temps simulé (s)
    this.cyclesPerInstr = 1;     // ajusté par l'ordonnanceur en mode « temps réel »
    this.resetRequested = null;
    this.pinsChanged = true;
    this.pwmEpoch = 1;
    this.extras = [];          // modèles physiques externes (moteurs) avancés avec le temps simulé
    this.symbols = null;
    this.firmware = null;
    // circuits de la carte : bouton bleu (PI11, rappel au 0 V), dalle tactile sur I2C3, INT tactile (PI13)
    this.gpio[8].ext[11] = 0;
    this.gpio[8].ext[13] = 1;
    this.touch = new FT5336(this);
    this.i2c3.attach(0x38, this.touch);
    // scène et capteurs externes (branchés à la demande sur I2C1 = D14/D15)
    this.scene = new DroneScene();
    this.imuRig = new ImuRig();   // support d'orientation 3D du MinIMU-9 (onglet dédié)
    this.sensors = { vl53: new VL53L5CX(this, this.scene), lsm: new LSM6DSO(this, this.scene), mpu: new MPU6050(this, this.scene), minimuImu: new LSM6DS33(this, this.imuRig), minimuMag: new LIS3MDL(this, this.imuRig) };
    this.storageNames = [
      [0x40002800, 'RTC'], [0x40002C00, 'WWDG'], [0x40003C00, 'SPI3'], [0x40004000, 'SPDIFRX'],
      [0x40006400, 'CAN1'], [0x40006800, 'CAN2'], [0x40006C00, 'HDMI-CEC'], [0x40007400, 'DAC'], [0x40002400, 'LPTIM1'],
      [0x40011C00, 'SDMMC1'], [0x40013000, 'SPI1'], [0x40013400, 'SPI4'], [0x40015000, 'SPI5'], [0x40015400, 'SPI6'],
      [0x40015800, 'SAI1'], [0x40015C00, 'SAI2'], [0x40026000, 'DMA1'], [0x40026400, 'DMA2'],
      [0x40040000, 'USB OTG HS'], [0x50000000, 'USB OTG FS'], [0x50050000, 'DCMI'], [0xA0001000, 'QUADSPI'], [0x40024000, 'BKPSRAM'],
      [0x40023000, 'CRC'],
    ];
    this.reset();
  }

  warn(msg) { if (this.warnings.includes(msg)) return; this.warnings.push(msg); if (this.onWarn) this.onWarn(msg); }
  notice(msg) { if (this.onNotice) this.onNotice(msg); }
  requestReset(why) { this.resetRequested = why; this.cpu.halted = true; }

  reset() {
    for (const p of this.periphs) p.reset();
    for (const [, p] of this.pmap) if (p instanceof Storage) p.reset();
    this.sram.fill(0); this.itcm.fill(0);
    this.time = 0;
    this.clocksChanged();
    this.cpu.boot(0x08000000);
    this.resetRequested = null;
  }

  // ---- firmware
  load(bytes, name) {
    const fw = parseFirmware(bytes, name);
    this.flash.fill(0xFF);
    this.sdram.fill(0);
    let inFlash = 0;
    for (const b of fw.blocks) {
      let a = b.addr >>> 0;
      if (a >= 0x00200000 && a < 0x00300000) a = a - 0x00200000 + 0x08000000;
      if (a >= 0x08000000 && a + b.data.length <= 0x08100000) { this.flash.set(b.data, a - 0x08000000); inFlash += b.data.length; continue; }
      if (a >= 0x90000000 && a < 0x91000000) { if (!this.qspi) this.qspi = new Uint8Array(16 * MB); this.qspi.set(b.data.subarray(0, Math.min(b.data.length, 0x91000000 - a)), a - 0x90000000); continue; }
      if (a >= 0xC0000000 && a + b.data.length <= 0xC0800000) { this.sdram.set(b.data, a - 0xC0000000); continue; }
      if (a >= 0x20000000 && a < 0x20050000) continue; // .data chargé par le code de démarrage
      throw new Error(`le firmware contient des données à 0x${a.toString(16)}, hors de la mémoire du STM32F746`);
    }
    if (!inFlash) throw new Error('aucune donnée en flash (0x08000000) : le fichier est-il bien un firmware STM32F7 ?');
    const sp = this.flashDV.getUint32(0, true), pc = this.flashDV.getUint32(4, true);
    if (sp < 0x20000000 || sp > 0x20050000 || !(pc & 1) || pc < 0x08000000 || pc >= 0x08100000) {
      if (!(sp >= 0xC0000000 && sp <= 0xC0800000))
        throw new Error(`table des vecteurs inattendue (SP = 0x${sp.toString(16)}, Reset = 0x${pc.toString(16)}) : le firmware doit être lié à 0x08000000 pour le STM32F746`);
    }
    this.symbols = fw.symbols; this.firmware = { name, format: fw.format, size: inFlash };
    this.cpu.clearCodeCache();
    this.warnings = [];
    this.reset();
    return fw;
  }
  invalidateCode() { this.cpu.clearCodeCache(); }

  clocksChanged() { this.cpuHz = this.rcc.hclk || HSI; }

  // ---- broches spéciales (fonctions alternatives qui pilotent un niveau)
  afOutput(port, pin, af) {
    const pwm = this.pwmDuty(port, pin, af);
    if (pwm !== null) return pwm >= 0.5 ? 1 : 0;
    return null;
  }
  pwmDuty(port, pin, af) {
    const key = port * 16 + pin;
    const m = PWM_MAP[key];
    if (!m) return null;
    for (const [a, t, ch, n] of m) if (a === af && this.tim[t]) return this.tim[t].duty(ch, n === 'n');
    return null;
  }
  // fréquence (Hz) de la PWM qui pilote une broche, ou 0 si la broche n'est pas une sortie PWM active
  pwmFreq(port, pin, af) {
    const m = PWM_MAP[port * 16 + pin];
    if (!m) return 0;
    for (const [a, t, ch, n] of m) if (a === af && this.tim[t]) {
      const tim = this.tim[t];
      if (tim.duty(ch, n === 'n') === null || !(tim.regs[0] & 1)) return 0; // voie pas en sortie, ou timer arrêté (CEN)
      const div = (tim.psc + 1) * (tim.arr + 1);
      return div > 0 ? tim.clock / div : 0;
    }
    return 0;
  }
  // voie de timer (entrée de capture / codeur) d'une broche en fonction alternative : [timer, voie] ou null
  timerChannel(port, pin) {
    const g = this.gpio[port]; if (g.mode(pin) !== 2) return null;
    const af = g.af(pin);
    for (const [a, t, ch, n] of PWM_MAP[port * 16 + pin] || []) if (a === af && !n) return [t, ch];
    return null;
  }
  // codeur branché sur CH1/CH2 du timer donné (voir DCMotor dans devices.js)
  encoderFor(tim) {
    const num = +tim.name.slice(3);
    for (const x of this.extras) {
      if (!x.encA || !x.encB) continue;
      const a = this.timerChannel(x.encA.port, x.encA.bit), b = this.timerChannel(x.encB.port, x.encB.bit);
      if (a && b && a[0] === num && b[0] === num && a[1] === 1 && b[1] === 2) return x;
    }
    return null;
  }

  // ---- bus mémoire (appelé par le cœur)
  periph(a, write) {
    const p = this.pmap.get(a >>> 10);
    if (p) return p;
    if ((a >= 0x40000000 && a < 0x60000000) || (a >= 0xA0000000 && a < 0xA0002000)) {
      const base = (a & ~0x3FF) >>> 0;
      const known = this.storageNames.find(([b]) => b === base);
      const s = new Storage(this, known ? known[1] : `périphérique 0x${base.toString(16)}`, base, 0x400);
      if (base === 0x40024000) { s.read = (o) => this.bkpDV.getUint32(o, true); s.write = (o, v, m) => { const old = this.bkpDV.getUint32(o, true); this.bkpDV.setUint32(o, ((old & ~m) | (v & m)) >>> 0, true); }; }
      this.pmap.set(a >>> 10, s);
      return s;
    }
    return null;
  }
  read32(a) {
    if ((a & 3) === 0) {
      if (a >= 0x20000000 && a < 0x20050000) return this.sram32[(a - 0x20000000) >> 2];
      if (a >= 0x08000000 && a < 0x08100000) return this.flash32[(a - 0x08000000) >> 2];
      if (a >= 0xC0000000 && a < 0xC0800000) return this.sdram32[(a - 0xC0000000) >> 2];
    }
    return this.readSlow(a, 4);
  }
  read16(a) {
    if ((a & 1) === 0) {
      if (a >= 0x20000000 && a < 0x20050000) return this.sram16[(a - 0x20000000) >> 1];
      if (a >= 0x08000000 && a < 0x08100000) return this.flash16[(a - 0x08000000) >> 1];
      if (a >= 0xC0000000 && a < 0xC0800000) return this.sdram16[(a - 0xC0000000) >> 1];
    }
    return this.readSlow(a, 2);
  }
  read8(a) {
    if (a >= 0x20000000 && a < 0x20050000) return this.sram[a - 0x20000000];
    if (a >= 0x08000000 && a < 0x08100000) return this.flash[a - 0x08000000];
    if (a >= 0xC0000000 && a < 0xC0800000) return this.sdram[a - 0xC0000000];
    return this.readSlow(a, 1);
  }
  fetch16(a) { return this.read16(a); }
  region(a, n) {
    if (a >= 0x20000000 && a + n <= 0x20050000) return [this.sramDV, a - 0x20000000];
    if (a >= 0x08000000 && a + n <= 0x08100000) return [this.flashDV, a - 0x08000000];
    if (a >= 0x00200000 && a + n <= 0x00300000) return [this.flashDV, a - 0x00200000];
    if (a < 0x4000 && a + n <= 0x4000) return [this.itcmDV, a];
    if (a >= 0xC0000000 && a + n <= 0xC0800000) return [this.sdramDV, a - 0xC0000000];
    if (a >= 0x90000000 && a + n <= 0x91000000) { if (!this.qspi) this.qspi = new Uint8Array(16 * MB); if (!this.qspiDV) this.qspiDV = new DataView(this.qspi.buffer); return [this.qspiDV, a - 0x90000000]; }
    if (a >= 0x1FF0F000 && a + n <= 0x1FF0F420) { // OTP / identifiant unique / taille flash
      if (!this.sysmem) {
        this.sysmem = new DataView(new ArrayBuffer(0x1000));
        this.sysmem.setUint32(0x420, 0x00330026, true); this.sysmem.setUint32(0x424, 0x34365112, true); this.sysmem.setUint32(0x428, 0x30383739, true);
        this.sysmem.setUint16(0x442, 1024, true);        // taille flash (Ko)
        // Calibrations d'usine de l'ADC (cohérentes avec VREFINT=1,21 V et le capteur de température du modèle)
        this.sysmem.setUint16(0x44A, 1502, true);        // VREFINT_CAL : brut VREFINT à VDDA=3,3 V, 30 °C
        this.sysmem.setUint16(0x44C, 959, true);         // TS_CAL1 : capteur de température à 30 °C
        this.sysmem.setUint16(0x44E, 1207, true);        // TS_CAL2 : capteur de température à 110 °C
      }
      return [this.sysmem, a - 0x1FF0F000];
    }
    if (a >= 0x1FF0F420 && a + n <= 0x1FF0F450) return this.region(0x1FF0F000, 1) && [this.sysmem, a - 0x1FF0F000];
    return null;
  }
  readSlow(a, n) {
    a >>>= 0;
    const r = this.region(a, n);
    if (r) { const [dv, o] = r; return n === 4 ? dv.getUint32(o, true) : n === 2 ? dv.getUint16(o, true) : dv.getUint8(o); }
    const p = this.periph(a, false);
    if (p) {
      const off = (a - p.base) & ~3;
      const v = p.read(off) >>> 0;
      const sh = (a & 3) * 8;
      return n === 4 ? v : n === 2 ? (v >>> sh) & 0xFFFF : (v >>> sh) & 0xFF;
    }
    throw new BusFault(a, false);
  }
  write32(a, v) {
    if ((a & 3) === 0 && a >= 0x20000000 && a < 0x20050000) { this.sram32[(a - 0x20000000) >> 2] = v; return; }
    if ((a & 3) === 0 && a >= 0xC0000000 && a < 0xC0800000) { this.sdram32[(a - 0xC0000000) >> 2] = v; this.fbDirty = true; return; }
    this.writeSlow(a, v, 4);
  }
  write16(a, v) {
    if ((a & 1) === 0 && a >= 0x20000000 && a < 0x20050000) { this.sram16[(a - 0x20000000) >> 1] = v; return; }
    if ((a & 1) === 0 && a >= 0xC0000000 && a < 0xC0800000) { this.sdram16[(a - 0xC0000000) >> 1] = v; this.fbDirty = true; return; }
    this.writeSlow(a, v, 2);
  }
  write8(a, v) {
    if (a >= 0x20000000 && a < 0x20050000) { this.sram[a - 0x20000000] = v; return; }
    if (a >= 0xC0000000 && a < 0xC0800000) { this.sdram[a - 0xC0000000] = v; this.fbDirty = true; return; }
    this.writeSlow(a, v, 1);
  }
  writeSlow(a, v, n) {
    a >>>= 0;
    if (a >= 0x08000000 && a < 0x08100000 || a >= 0x00200000 && a < 0x00300000) {
      if (this.flashif.programming) {
        const o = (a & 0xFFFFF);
        for (let i = 0; i < n; i++) this.flash[o + i] &= (v >>> (8 * i)) & 0xFF;
        this.cpu.clearCodeCache();
        return;
      }
      this.flashif.regs[3] |= 1 << 7; // PGSERR
      this.warn('Écriture en flash sans déverrouillage (HAL_FLASH_Unlock) : ignorée.');
      return;
    }
    if (a >= 0x90000000 && a < 0xA0000000) { this.warn('Écriture dans la mémoire QSPI projetée : ignorée (lecture seule).'); return; }
    const r = this.region(a, n);
    if (r) { const [dv, o] = r; if (n === 4) dv.setUint32(o, v, true); else if (n === 2) dv.setUint16(o, v, true); else dv.setUint8(o, v); return; }
    const p = this.periph(a, true);
    if (p) {
      const off = (a - p.base) & ~3;
      const sh = (a & 3) * 8;
      const mask = n === 4 ? 0xFFFFFFFF : n === 2 ? (0xFFFF << sh) >>> 0 : (0xFF << sh) >>> 0;
      p.write(off, n === 4 ? v >>> 0 : (v << sh) >>> 0, mask);
      return;
    }
    throw new BusFault(a, true);
  }
  // DBGMCU et registres du PPB externe
  ppbRead(a) {
    if (a === 0xE0042000) return 0x10016449; // IDCODE : STM32F74x, rév. Z
    return 0;
  }
  ppbWrite() {}

  // accès directs pour DMA2D et le rendu
  rawRead8(a) { const r = this.region(a >>> 0, 1); return r ? r[0].getUint8(r[1]) : 0; }
  rawRead16(a) { a >>>= 0; if ((a & 1) === 0 && a >= 0xC0000000 && a < 0xC0800000) return this.sdram16[(a - 0xC0000000) >> 1]; const r = this.region(a, 2); return r ? r[0].getUint16(r[1], true) : 0; }
  rawRead32(a) { a >>>= 0; if ((a & 3) === 0 && a >= 0xC0000000 && a < 0xC0800000) return this.sdram32[(a - 0xC0000000) >> 2]; const r = this.region(a, 4); return r ? r[0].getUint32(r[1], true) : 0; }
  rawWrite8(a, v) { const r = this.region(a >>> 0, 1); if (r) r[0].setUint8(r[1], v); }
  rawWrite16(a, v) { a >>>= 0; if ((a & 1) === 0 && a >= 0xC0000000 && a < 0xC0800000) { this.sdram16[(a - 0xC0000000) >> 1] = v; return; } const r = this.region(a, 2); if (r) r[0].setUint16(r[1], v, true); }
  rawWrite32(a, v) { a >>>= 0; if ((a & 3) === 0 && a >= 0xC0000000 && a < 0xC0800000) { this.sdram32[(a - 0xC0000000) >> 2] = v; return; } const r = this.region(a, 4); if (r) r[0].setUint32(r[1], v, true); }
  fill32(addr, w, h, stride, v) {
    for (let y = 0; y < h; y++) { let a = addr + y * stride; for (let x = 0; x < w; x++, a += 4) this.rawWrite32(a, v); }
  }
  copyRect(src, sstride, dst, dstride, bytes, lines) {
    const s = this.region(src >>> 0, 1), d = this.region(dst >>> 0, 1);
    if (!s || !d) return;
    const su = new Uint8Array(s[0].buffer), du = new Uint8Array(d[0].buffer);
    for (let y = 0; y < lines; y++) du.copyWithin ? du.set(su.subarray(s[1] + y * sstride, s[1] + y * sstride + bytes), d[1] + y * dstride) : 0;
  }

  // ---- exécution
  // Exécute jusqu'à ce que le temps simulé atteigne `targetTime` (s) ou que `maxInstr` soient exécutées.
  runUntil(targetTime, maxInstr) {
    const cpu = this.cpu;
    let executed = 0;
    while (this.time < targetTime && executed < maxInstr) {
      if (cpu.halted) break;
      if (cpu.irqCheck) cpu.checkInterrupts();
      let cycles;
      if (cpu.sleeping) {
        // WFI : on saute directement au prochain événement
        let next = Math.min(cpu.cyclesToSysTick(), this.nextEvent());
        const left = (targetTime - this.time) * this.cpuHz;
        cycles = Math.max(1, Math.min(next, left));
        if (!isFinite(cycles)) cycles = Math.max(1, left);
        this.sleepCycles = (this.sleepCycles || 0) + cycles;
      } else {
        const budget = Math.min(512, maxInstr - executed);
        const n = cpu.run(budget);
        executed += n;
        cycles = n * this.cyclesPerInstr;
        if (n === 0 && !cpu.sleeping) break;
      }
      cpu.tick(cycles);
      this.time += cycles / this.cpuHz;
      for (const p of this.active) p.advance(cycles);
      for (const x of this.extras) x.advance(cycles);
      if (this.resetRequested) break;
    }
    return executed;
  }
  get active() {
    return this._active || (this._active = this.periphs.filter((p) => p.advance !== Periph.prototype.advance));
  }
  nextEvent() {
    let n = Infinity;
    for (const p of this.active) { const e = p.nextEvent(); if (e < n) n = e; }
    for (const x of this.extras) { const e = x.nextEvent(); if (e < n) n = e; }
    return n;
  }
}

// broches Arduino / sorties PWM : (port*16 + broche) -> [[AF, timer, voie], …]
const P = (port, pin) => 'ABCDEFGHIJK'.indexOf(port) * 16 + pin;
const PWM_MAP = {
  [P('B', 4)]: [[2, 3, 1]], [P('I', 0)]: [[2, 5, 4]], [P('H', 6)]: [[9, 12, 1]], [P('A', 15)]: [[1, 2, 1]],
  [P('A', 8)]: [[1, 1, 1]], [P('B', 15)]: [[9, 12, 2], [1, 1, 3, 'n'], [3, 8, 3, 'n']], [P('B', 14)]: [[9, 12, 1], [1, 1, 2, 'n'], [3, 8, 2, 'n']],
  [P('A', 0)]: [[2, 5, 1], [1, 2, 1]], [P('A', 1)]: [[2, 5, 2], [1, 2, 2]], [P('A', 5)]: [[1, 2, 1]],
  [P('B', 0)]: [[2, 3, 3]], [P('B', 1)]: [[2, 3, 4]], [P('B', 5)]: [[2, 3, 2]], [P('B', 6)]: [[2, 4, 1]],
  [P('B', 7)]: [[2, 4, 2]], [P('B', 8)]: [[2, 4, 3], [3, 10, 1]], [P('B', 9)]: [[2, 4, 4], [3, 11, 1]],
  [P('C', 6)]: [[2, 3, 1], [3, 8, 1]], [P('C', 7)]: [[2, 3, 2], [3, 8, 2]], [P('F', 6)]: [[3, 10, 1]],
  [P('F', 7)]: [[3, 11, 1]], [P('F', 8)]: [[9, 13, 1]], [P('F', 9)]: [[9, 14, 1]], [P('I', 1)]: [], [P('I', 2)]: [[3, 8, 4]],
  [P('H', 9)]: [[9, 12, 2]], [P('H', 10)]: [[2, 5, 1]], [P('H', 11)]: [[2, 5, 2]], [P('H', 12)]: [[2, 5, 3]],
};

export { HSE, HSI, PORTS, Periph };
