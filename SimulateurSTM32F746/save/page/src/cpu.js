// Cortex-M7 (ARMv7E-M + FPv5-SP) : interpréteur d'instructions Thumb/Thumb-2,
// exceptions, NVIC, SysTick, SCB, DWT. Indépendant de la carte : la mémoire et
// les périphériques passent par `bus` (read8/16/32, write8/16/32, fetch16).

export class BusFault extends Error {
  constructor(addr, write) {
    super(`accès ${write ? 'en écriture' : 'en lecture'} à une adresse non mappée 0x${(addr >>> 0).toString(16).padStart(8, '0')}`);
    this.addr = addr >>> 0;
    this.write = write;
  }
}

export class CpuHalt extends Error {}

const EXC_RESET = 1, EXC_NMI = 2, EXC_HARDFAULT = 3, EXC_MEMMANAGE = 4, EXC_BUSFAULT = 5,
  EXC_USAGEFAULT = 6, EXC_SVCALL = 11, EXC_DEBUGMON = 12, EXC_PENDSV = 14, EXC_SYSTICK = 15;

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const fround = Math.fround;

function ror(v, n) { n &= 31; return n === 0 ? v >>> 0 : ((v >>> n) | (v << (32 - n))) >>> 0; }
function bits(v, hi, lo) { return (v >>> lo) & ((1 << (hi - lo + 1)) - 1); }
function sext(v, nbits) { const s = 32 - nbits; return (v << s) >> s; }
function hex(v) { return '0x' + (v >>> 0).toString(16).padStart(8, '0'); }

export class CortexM7 {
  constructor(bus, opts = {}) {
    this.bus = bus;
    this.nIRQ = opts.nIRQ ?? 98;
    this.cpuid = opts.cpuid ?? 0x410FC271; // Cortex-M7 r0p1 (STM32F746)
    this.r = new Uint32Array(16);
    this.s = new Float32Array(32);
    this.su = new Uint32Array(this.s.buffer);
    this.icache = new Map();
    this.codePages = new Set();
    this.onFault = null;         // (info) => void : HardFault signalé à l'interface
    this.semihosting = null;     // (cpu, op) => résultat, pour les tests
    this.trace = null;           // (cpu) => void avant chaque instruction (tests)
    this.reset();
  }

  // ------------------------------------------------------------------ état
  reset() {
    this.r.fill(0);
    this.s.fill(0);
    this.N = 0; this.Z = 0; this.C = 0; this.V = 0; this.Q = 0; this.GE = 0;
    this.it = 0;
    this.ipsr = 0;
    this.control = 0;
    this.primask = 0; this.faultmask = 0; this.basepri = 0;
    this.fpscr = 0;
    this.msp = 0; this.psp = 0;
    const nExc = 16 + this.nIRQ;
    this.pending = new Uint8Array(nExc);
    this.active = new Uint8Array(nExc);
    this.enabled = new Uint8Array(nExc);
    this.prio = new Uint8Array(nExc);
    this.irqLine = new Uint8Array(this.nIRQ);
    this.activeCount = 0;
    this.irqCheck = true;
    // SCB
    this.vtor = this.bootVTOR ?? 0;
    this.aircr_prigroup = 0;
    this.scr = 0;
    this.ccr = 0x00000200;   // STKALIGN
    this.shcsr = 0;
    this.cfsr = 0; this.hfsr = 0; this.mmfar = 0; this.bfar = 0;
    this.cpacr = 0;
    this.fpccr = 0xC0000000; // ASPEN | LSPEN
    this.fpcar = 0; this.fpdscr = 0;
    this.csselr = 0;
    // SysTick
    this.st_ctrl = 0; this.st_load = 0; this.st_val = 0; this.st_calib = 0x40000000 | 24999;
    // DWT
    this.demcr = 0; this.dwt_ctrl = 0x40000000; this.cyccnt = 0;
    this.cycles = 0;          // cycles virtuels écoulés
    this.instructions = 0;
    this.sleeping = false;
    this.halted = false;
    this.lastFault = null;
    this.icache.clear();
    this.codePages.clear();
    this.fcache = new Array(0x80000);
  }
  clearCodeCache() { this.icache.clear(); this.codePages.clear(); this.fcache = new Array(0x80000); }

  // Chargement du vecteur de reset (SP initial, PC initial) depuis VTOR.
  boot(vtor) {
    this.bootVTOR = vtor >>> 0;
    this.reset();
    this.vtor = this.bootVTOR;
    this.msp = this.read32(this.vtor) & ~3;
    this.r[13] = this.msp;
    const pc = this.read32(this.vtor + 4);
    this.pc = pc & ~1;
    this.r[14] = 0xFFFFFFFF;
  }

  get handlerMode() { return this.ipsr !== 0; }

  // SP actif : r[13]. Les copies msp/psp sont tenues à jour lors des changements.
  currentStackIsPSP() { return this.ipsr === 0 && (this.control & 2) !== 0; }
  saveSP() { if (this.currentStackIsPSP()) this.psp = this.r[13]; else this.msp = this.r[13]; }
  loadSP() { this.r[13] = this.currentStackIsPSP() ? this.psp : this.msp; }
  getMSP() { return this.currentStackIsPSP() ? this.msp : this.r[13]; }
  getPSP() { return this.currentStackIsPSP() ? this.r[13] : this.psp; }
  setMSP(v) { v = (v & ~3) >>> 0; if (this.currentStackIsPSP()) this.msp = v; else { this.msp = v; this.r[13] = v; } }
  setPSP(v) { v = (v & ~3) >>> 0; if (this.currentStackIsPSP()) { this.psp = v; this.r[13] = v; } else this.psp = v; }

  get apsr() { return (this.N << 31 | this.Z << 30 | this.C << 29 | this.V << 28 | this.Q << 27 | this.GE << 16) >>> 0; }
  set apsr(v) { this.N = v >>> 31; this.Z = (v >>> 30) & 1; this.C = (v >>> 29) & 1; this.V = (v >>> 28) & 1; this.Q = (v >>> 27) & 1; this.GE = (v >>> 16) & 15; }
  get epsr() { return (1 << 24) | ((this.it & 3) << 25) | ((this.it >>> 2) << 10); }
  get xpsr() { return (this.apsr | this.epsr | this.ipsr) >>> 0; }

  // ------------------------------------------------------------------ mémoire
  read8(a) { a >>>= 0; return a >= 0xE0000000 ? this.ppbRead((a & ~3) >>> 0) >>> ((a & 3) * 8) & 0xFF : this.bus.read8(a); }
  read16(a) { a >>>= 0; return a >= 0xE0000000 ? this.ppbRead((a & ~3) >>> 0) >>> ((a & 2) * 8) & 0xFFFF : this.bus.read16(a); }
  read32(a) { a >>>= 0; return a >= 0xE0000000 ? this.ppbRead(a) >>> 0 : this.bus.read32(a); }
  write8(a, v) {
    a >>>= 0;
    if (a >= 0xE0000000) return this.ppbWrite((a & ~3) >>> 0, (v & 0xFF) << ((a & 3) * 8), 0xFF << ((a & 3) * 8));
    this.bus.write8(a, v & 0xFF);
    if (this.codePages.size && this.codePages.has(a >>> 10)) this.invalidate(a);
  }
  write16(a, v) {
    a >>>= 0;
    if (a >= 0xE0000000) return this.ppbWrite((a & ~3) >>> 0, (v & 0xFFFF) << ((a & 2) * 8), 0xFFFF << ((a & 2) * 8));
    this.bus.write16(a, v & 0xFFFF);
    if (this.codePages.size && this.codePages.has(a >>> 10)) this.invalidate(a);
  }
  write32(a, v) {
    a >>>= 0;
    if (a >= 0xE0000000) return this.ppbWrite(a, v >>> 0, 0xFFFFFFFF);
    this.bus.write32(a, v >>> 0);
    if (this.codePages.size && this.codePages.has(a >>> 10)) this.invalidate(a);
  }
  invalidate(a) {
    for (let d = -2; d <= 3; d++) this.icache.delete((a + d) >>> 0);
  }

  // ------------------------------------------------------------------ PPB (SCS)
  ppbRead(a) {
    switch (a) {
      case 0xE000E004: return ((this.nIRQ + 31) >> 5) - 1;          // ICTR
      case 0xE000E010: { const v = this.st_ctrl; this.st_ctrl &= ~0x10000; return v; }
      case 0xE000E014: return this.st_load;
      case 0xE000E018: return this.st_val;
      case 0xE000E01C: return this.st_calib;
      case 0xE000ED00: return this.cpuid;
      case 0xE000ED04: return this.icsrRead();
      case 0xE000ED08: return this.vtor;
      case 0xE000ED0C: return 0xFA050000 | (this.aircr_prigroup << 8);
      case 0xE000ED10: return this.scr;
      case 0xE000ED14: return this.ccr;
      case 0xE000ED18: return this.prio[4] | this.prio[5] << 8 | this.prio[6] << 16 | this.prio[7] << 24;
      case 0xE000ED1C: return this.prio[8] | this.prio[9] << 8 | this.prio[10] << 16 | this.prio[11] << 24;
      case 0xE000ED20: return this.prio[12] | this.prio[13] << 8 | this.prio[14] << 16 | this.prio[15] << 24;
      case 0xE000ED24: return this.shcsr | (this.active[4] ? 1 : 0) | (this.active[5] ? 2 : 0) | (this.active[6] ? 8 : 0)
        | (this.active[11] ? 0x80 : 0) | (this.active[14] ? 0x400 : 0) | (this.active[15] ? 0x800 : 0);
      case 0xE000ED28: return this.cfsr;
      case 0xE000ED2C: return this.hfsr;
      case 0xE000ED34: return this.mmfar;
      case 0xE000ED38: return this.bfar;
      case 0xE000ED78: return 0x09000003;   // CLIDR : I-cache + D-cache de niveau 1
      case 0xE000ED7C: return 0x8303C003;   // CTR
      case 0xE000ED80: return (this.csselr & 1) ? 0xF01FE019 : 0xF003E019; // CCSIDR : 4 Ko I / 4 Ko D (F746)
      case 0xE000ED84: return this.csselr;
      case 0xE000ED88: return this.cpacr;
      case 0xE000EDFC: return this.demcr;
      case 0xE000EF34: return this.fpccr;
      case 0xE000EF38: return this.fpcar;
      case 0xE000EF3C: return this.fpdscr;
      case 0xE000EF40: return 0x10110021;   // MVFR0 : simple précision
      case 0xE000EF44: return 0x11000011;   // MVFR1
      case 0xE000EF48: return 0x00000040;   // MVFR2
      case 0xE0001000: return this.dwt_ctrl;
      case 0xE0001004: return this.cyccnt >>> 0;
      case 0xE000ED90: return 0x00000800;   // MPU_TYPE : 8 régions
    }
    if (a >= 0xE000E100 && a < 0xE000E180) return this.nvicBits(this.enabled, (a - 0xE000E100) >> 2);
    if (a >= 0xE000E180 && a < 0xE000E200) return this.nvicBits(this.enabled, (a - 0xE000E180) >> 2);
    if (a >= 0xE000E200 && a < 0xE000E280) return this.nvicBits(this.pending, (a - 0xE000E200) >> 2);
    if (a >= 0xE000E280 && a < 0xE000E300) return this.nvicBits(this.pending, (a - 0xE000E280) >> 2);
    if (a >= 0xE000E300 && a < 0xE000E380) return this.nvicBits(this.active, (a - 0xE000E300) >> 2);
    if (a >= 0xE000E400 && a < 0xE000E400 + this.nIRQ) {
      const b = 16 + (a - 0xE000E400);
      return this.prio[b] | this.prio[b + 1] << 8 | this.prio[b + 2] << 16 | this.prio[b + 3] << 24;
    }
    if (this.bus.ppbRead) return this.bus.ppbRead(a) >>> 0;
    return 0; // le reste du SCS (MPU, ITM, TPIU, FPB…) se lit à zéro
  }
  nvicBits(arr, word) {
    let v = 0;
    for (let i = 0; i < 32; i++) { const e = 16 + word * 32 + i; if (e < arr.length && arr[e]) v |= 1 << i; }
    return v >>> 0;
  }
  nvicSet(arr, word, value, on) {
    for (let i = 0; i < 32; i++) if (value & (1 << i)) { const e = 16 + word * 32 + i; if (e < arr.length) arr[e] = on; }
    this.irqCheck = true;
  }
  icsrRead() {
    let vectpending = 0;
    const p = this.highestPending();
    if (p) vectpending = p.exc;
    let rettobase = this.activeCount <= 1 ? 1 : 0;
    return (this.pending[EXC_NMI] ? 1 << 31 : 0) | (this.pending[EXC_PENDSV] ? 1 << 28 : 0) | (this.pending[EXC_SYSTICK] ? 1 << 26 : 0)
      | (vectpending << 12) | (rettobase << 11) | this.ipsr;
  }
  ppbWrite(a, v, mask) {
    if (mask !== 0xFFFFFFFF) v = ((this.ppbRead(a) & ~mask) | (v & mask)) >>> 0;
    switch (a) {
      case 0xE000E010: this.st_ctrl = (this.st_ctrl & 0x10000) | (v & 7); return;
      case 0xE000E014: this.st_load = v & 0xFFFFFF; return;
      case 0xE000E018: this.st_val = 0; this.st_ctrl &= ~0x10000; return;
      case 0xE000ED04:
        if (v & (1 << 31)) this.pending[EXC_NMI] = 1;
        if (v & (1 << 28)) this.pending[EXC_PENDSV] = 1;
        if (v & (1 << 27)) this.pending[EXC_PENDSV] = 0;
        if (v & (1 << 26)) this.pending[EXC_SYSTICK] = 1;
        if (v & (1 << 25)) this.pending[EXC_SYSTICK] = 0;
        this.irqCheck = true; return;
      case 0xE000ED08: this.vtor = v & 0xFFFFFF80; return;
      case 0xE000ED0C:
        if ((v >>> 16) !== 0x05FA) return;
        this.aircr_prigroup = (v >> 8) & 7;
        if (v & 4) throw new SystemReset();
        this.irqCheck = true; return;
      case 0xE000ED10: this.scr = v & 0x16; return;
      case 0xE000ED14: this.ccr = v & 0x7031B; return;
      case 0xE000ED18: this.setSHPR(4, v); return;
      case 0xE000ED1C: this.setSHPR(8, v); return;
      case 0xE000ED20: this.setSHPR(12, v); return;
      case 0xE000ED24: this.shcsr = v & 0x70000; return;
      case 0xE000ED28: this.cfsr &= ~v; return;
      case 0xE000ED2C: this.hfsr &= ~v; return;
      case 0xE000ED84: this.csselr = v & 0xF; return;
      case 0xE000ED88: this.cpacr = v & 0x00F00000; return;
      case 0xE000EDFC: this.demcr = v; return;
      case 0xE000EF00: { // STIR
        const e = 16 + (v & 0x1FF); if (e < this.pending.length) { this.pending[e] = 1; this.irqCheck = true; } return;
      }
      case 0xE000EF34: this.fpccr = v & 0xC00001FB; return;
      case 0xE000EF38: this.fpcar = v & ~7; return;
      case 0xE000EF3C: this.fpdscr = v & 0x07C00000; return;
      case 0xE0001000: this.dwt_ctrl = (this.dwt_ctrl & 0xFFFF0000) | (v & 0xFFFF); return;
      case 0xE0001004: this.cyccnt = v >>> 0; return;
    }
    if (a >= 0xE000E100 && a < 0xE000E180) return this.nvicSet(this.enabled, (a - 0xE000E100) >> 2, v, 1);
    if (a >= 0xE000E180 && a < 0xE000E200) return this.nvicSet(this.enabled, (a - 0xE000E180) >> 2, v, 0);
    if (a >= 0xE000E200 && a < 0xE000E280) return this.nvicSet(this.pending, (a - 0xE000E200) >> 2, v, 1);
    if (a >= 0xE000E280 && a < 0xE000E300) {
      this.nvicSet(this.pending, (a - 0xE000E280) >> 2, v, 0);
      for (let i = 0; i < this.nIRQ; i++) if (this.irqLine[i] && !this.active[16 + i]) this.pending[16 + i] = 1;
      return;
    }
    if (a >= 0xE000E400 && a < 0xE000E400 + this.nIRQ) {
      const b = 16 + (a - 0xE000E400);
      for (let i = 0; i < 4; i++) if (b + i < this.prio.length) this.prio[b + i] = (v >>> (8 * i)) & 0xF0;
      this.irqCheck = true; return;
    }
    if (this.bus.ppbWrite) this.bus.ppbWrite(a, v);
    // écritures ignorées : MPU, maintenance des caches (ICIALLU, DCISW…), ITM…
  }
  setSHPR(first, v) {
    for (let i = 0; i < 4; i++) {
      const e = first + i;
      if (e === 4 || e === 5 || e === 6 || e === 11 || e === 12 || e === 14 || e === 15) this.prio[e] = (v >>> (8 * i)) & 0xF0;
    }
    this.irqCheck = true;
  }

  // ------------------------------------------------------------------ interruptions
  // Interruption externe (numéro IRQ STM32) levée par un périphérique.
  setIRQ(n) { const e = 16 + n; if (!this.pending[e]) { this.pending[e] = 1; this.irqCheck = true; } }
  // Ligne d'interruption à niveau (périphérique) : un niveau haut rend l'IRQ en attente,
  // et la remet en attente au retour du handler tant que le drapeau n'est pas effacé.
  setIRQLevel(n, level) {
    if (this.irqLine[n] === level) return;
    this.irqLine[n] = level;
    if (level && !this.active[16 + n]) { this.pending[16 + n] = 1; this.irqCheck = true; }
  }

  groupPrio(p) {
    const mask = (0xFF << (this.aircr_prigroup + 1)) & 0xFF;
    return p & mask;
  }
  excPrio(e) {
    if (e === EXC_RESET) return -3;
    if (e === EXC_NMI) return -2;
    if (e === EXC_HARDFAULT) return -1;
    return this.prio[e];
  }
  executionPriority() {
    let prio = 256;
    if (this.activeCount) {
      for (let e = 1; e < this.active.length; e++) {
        if (this.active[e]) {
          const p = this.excPrio(e); const g = p < 0 ? p : this.groupPrio(p);
          if (g < prio) prio = g;
        }
      }
    }
    if (this.basepri && this.groupPrio(this.basepri) < prio) prio = this.groupPrio(this.basepri);
    if (this.primask && prio > 0) prio = 0;
    if (this.faultmask && prio > -1) prio = -1;
    return prio;
  }
  highestPending() {
    let best = 0, bestP = 1000;
    for (let e = 2; e < this.pending.length; e++) {
      if (!this.pending[e]) continue;
      if (e >= 16 && !this.enabled[e]) continue;
      const p = this.excPrio(e);
      if (p < bestP) { bestP = p; best = e; }
    }
    return best ? { exc: best, prio: bestP < 0 ? bestP : this.groupPrio(bestP) } : null;
  }
  checkInterrupts() {
    this.irqCheck = false;
    const p = this.highestPending();
    if (!p) return false;
    if (p.prio < this.executionPriority()) {
      this.sleeping = false;
      this.pending[p.exc] = 0;
      this.exceptionEntry(p.exc, this.pc);
      return true;
    }
    // Une interruption non prise réveille quand même un WFI si SEVONPEND… on réveille simplement.
    if (this.sleeping && (p.exc >= 16 ? this.enabled[p.exc] : true)) this.sleeping = false;
    return false;
  }

  exceptionEntry(exc, returnAddress) {
    const fpca = (this.control & 4) !== 0;
    const framesize = fpca ? 0x68 : 0x20;
    const forcealign = fpca ? true : (this.ccr & 0x200) !== 0;
    let sp = this.r[13];
    const frameptralign = forcealign && (sp & 4) ? 1 : 0;
    sp = ((sp - framesize) & (forcealign ? ~7 : ~3)) >>> 0;
    const xpsr = (this.xpsr & ~(1 << 9)) | (frameptralign << 9);
    this.write32(sp, this.r[0]); this.write32(sp + 4, this.r[1]); this.write32(sp + 8, this.r[2]);
    this.write32(sp + 12, this.r[3]); this.write32(sp + 16, this.r[12]); this.write32(sp + 20, this.r[14]);
    this.write32(sp + 24, returnAddress); this.write32(sp + 28, xpsr);
    if (fpca) {
      for (let i = 0; i < 16; i++) this.write32(sp + 32 + 4 * i, this.su[i]);
      this.write32(sp + 0x60, this.fpscr);
    }
    let excReturn;
    if (this.ipsr !== 0) excReturn = 0xFFFFFFF1;
    else excReturn = (this.control & 2) ? 0xFFFFFFFD : 0xFFFFFFF9;
    if (fpca) excReturn &= ~0x10;
    // passage en mode handler, pile MSP
    if (this.currentStackIsPSP()) this.psp = sp; else this.msp = sp;
    this.ipsr = exc;
    this.control &= ~4;
    this.r[13] = this.msp;
    this.r[14] = excReturn >>> 0;
    this.it = 0;
    this.active[exc] = 1;
    this.activeCount++;
    if (exc >= 16) this.pending[exc] = 0;
    const vec = this.read32(this.vtor + 4 * exc);
    this.pc = vec & ~1;
    this.sleeping = false;
    this.irqCheck = true;
  }

  exceptionReturn(value) {
    value >>>= 0;
    const exc = this.ipsr;
    if (this.active[exc]) { this.active[exc] = 0; this.activeCount--; }
    if (exc >= 16 && this.irqLine[exc - 16]) this.pending[exc] = 1;
    if (exc === EXC_HARDFAULT || exc === EXC_NMI) this.faultmask = 0;
    const low = value & 0xF;
    let toThread, usePSP;
    if (low === 0x1) { toThread = false; usePSP = false; }
    else if (low === 0x9) { toThread = true; usePSP = false; }
    else if (low === 0xD) { toThread = true; usePSP = true; }
    else { this.raiseFault(EXC_USAGEFAULT, 'EXC_RETURN invalide ' + hex(value)); return; }
    const fpFrame = (value & 0x10) === 0;
    // pile d'où l'on dépile
    this.msp = this.r[13]; // en mode handler, r13 = MSP
    let sp = usePSP ? this.psp : this.msp;
    this.r[0] = this.read32(sp); this.r[1] = this.read32(sp + 4); this.r[2] = this.read32(sp + 8);
    this.r[3] = this.read32(sp + 12); this.r[12] = this.read32(sp + 16); this.r[14] = this.read32(sp + 20);
    const pc = this.read32(sp + 24); const psr = this.read32(sp + 28);
    if (fpFrame) {
      for (let i = 0; i < 16; i++) this.su[i] = this.read32(sp + 32 + 4 * i);
      this.fpscr = this.read32(sp + 0x60);
    }
    sp = (sp + (fpFrame ? 0x68 : 0x20)) >>> 0;
    if (psr & (1 << 9)) sp = (sp | 4) >>> 0;
    if (usePSP) this.psp = sp; else this.msp = sp;
    this.control = (this.control & ~4) | (fpFrame ? 4 : 0);
    if (toThread) this.control = (this.control & ~2) | (usePSP ? 2 : 0);
    this.ipsr = toThread ? 0 : (psr & 0x1FF);
    if (!toThread && this.ipsr === 0) this.ipsr = 1; // garde-fou
    this.apsr = psr;
    this.it = (((psr >>> 25) & 3) | (((psr >>> 10) & 0x3F) << 2)) & 0xFF;
    this.r[13] = this.currentStackIsPSP() ? this.psp : this.msp;
    this.nextPC = pc & ~1;
    this.irqCheck = true;
  }

  raiseFault(exc, reason) {
    // Les fautes configurables désactivées remontent en HardFault.
    let e = exc;
    const enabledBits = { [EXC_MEMMANAGE]: 0x10000, [EXC_BUSFAULT]: 0x20000, [EXC_USAGEFAULT]: 0x40000 };
    if (e !== EXC_HARDFAULT && !(this.shcsr & enabledBits[e])) { e = EXC_HARDFAULT; this.hfsr |= 1 << 30; }
    if (e === EXC_HARDFAULT && this.ipsr === EXC_HARDFAULT) {
      this.halted = true;
      this.lastFault = { reason: 'Lockup (faute dans le HardFault) : ' + reason, pc: this.pc };
      throw new CpuHalt(this.lastFault.reason);
    }
    this.lastFault = { reason, pc: this.pc, exc: e };
    if (this.onFault) this.onFault(this.lastFault);
    this.exceptionEntry(e, this.pc);
    this.nextPC = this.pc;
  }

  // ------------------------------------------------------------------ temps
  // Avance les compteurs internes de `cycles` cycles (SysTick, DWT).
  tick(cycles) {
    this.cycles += cycles;
    if ((this.demcr & (1 << 24)) && (this.dwt_ctrl & 1)) this.cyccnt = (this.cyccnt + cycles) >>> 0;
    if (this.st_ctrl & 1) {
      // SysTick cadencé par le cœur (CLKSOURCE=1) ou par HCLK/8
      const c = (this.st_ctrl & 4) ? cycles : cycles / 8;
      this.st_frac = (this.st_frac || 0) + c;
      let n = Math.floor(this.st_frac); this.st_frac -= n;
      if (n <= 0) return;
      const period = this.st_load + 1;
      if (n < this.st_val) { this.st_val -= n; return; }
      n -= this.st_val;
      this.st_ctrl |= 0x10000;
      if (this.st_ctrl & 2) { this.pending[EXC_SYSTICK] = 1; this.irqCheck = true; }
      if (period > 1) { this.st_val = this.st_load - (n % period); if (this.st_val === 0) this.st_val = this.st_load; }
      else this.st_val = 0;
    }
  }
  // Nombre de cycles jusqu'au prochain débordement de SysTick (pour WFI).
  cyclesToSysTick() {
    if (!(this.st_ctrl & 1) || !(this.st_ctrl & 2)) return Infinity;
    const v = this.st_val || this.st_load + 1;
    return (this.st_ctrl & 4) ? v : v * 8;
  }

  // ------------------------------------------------------------------ exécution
  // Exécute au plus `n` instructions ; renvoie le nombre exécuté.
  run(n) {
    let done = 0;
    try {
      while (done < n) {
        if (this.irqCheck) this.checkInterrupts();
        if (this.sleeping || this.halted) break;
        this.step();
        done++;
      }
    } catch (e) {
      if (e instanceof CpuHalt || e instanceof SystemReset) throw e;
      throw e;
    }
    this.instructions += done;
    return done;
  }

  step() {
    const pc = this.pc;
    let ins;
    const fo = pc - 0x08000000;
    if (fo >= 0 && fo < 0x100000) {
      ins = this.fcache[fo >> 1];
      if (ins === undefined) { ins = this.decode(pc); this.fcache[fo >> 1] = ins; }
    } else {
      ins = this.icache.get(pc);
      if (ins === undefined) {
        ins = this.decode(pc);
        this.icache.set(pc, ins);
        if (pc >= 0x20000000 && pc < 0x60000000 || pc >= 0xC0000000 || pc < 0x4000) this.codePages.add(pc >>> 10);
      }
    }
    if (this.trace) this.trace(this);
    const it = this.it;
    if (it !== 0 && ins.itcond) {
      const cond = it >>> 4;
      if (!this.condPassed(cond)) {
        this.pc = pc + ins.len;
        this.advanceIT();
        return;
      }
    }
    this.nextPC = pc + ins.len;
    try {
      ins.exec(this);
    } catch (e) {
      if (e instanceof BusFault) {
        this.nextPC = pc;
        this.bfar = e.addr; this.cfsr |= 0x8200; // PRECISERR | BFARVALID
        this.raiseFault(EXC_BUSFAULT, e.message + ' (PC = ' + hex(pc) + ')');
        this.pc = this.nextPC;
        return;
      }
      if (e instanceof UndefinedInstruction) {
        this.cfsr |= 0x10000; // UNDEFINSTR
        this.raiseFault(EXC_USAGEFAULT, `instruction non reconnue ${e.message} à ${hex(pc)}`);
        this.pc = this.nextPC;
        return;
      }
      throw e;
    }
    if (it !== 0 && ins.itcond) this.advanceIT();
    this.pc = this.nextPC;
  }

  advanceIT() {
    if ((this.it & 7) === 0) this.it = 0;
    else this.it = (this.it & 0xE0) | ((this.it << 1) & 0x1F);
  }

  condPassed(cond) {
    switch (cond) {
      case 0: return this.Z === 1;
      case 1: return this.Z === 0;
      case 2: return this.C === 1;
      case 3: return this.C === 0;
      case 4: return this.N === 1;
      case 5: return this.N === 0;
      case 6: return this.V === 1;
      case 7: return this.V === 0;
      case 8: return this.C === 1 && this.Z === 0;
      case 9: return this.C === 0 || this.Z === 1;
      case 10: return this.N === this.V;
      case 11: return this.N !== this.V;
      case 12: return this.Z === 0 && this.N === this.V;
      case 13: return this.Z === 1 || this.N !== this.V;
      default: return true;
    }
  }

  // ---- aides arithmétiques (positionnent this.tc / this.tv)
  addc(x, y, c) {
    const u = (x >>> 0) + (y >>> 0) + c;
    const res = u >>> 0;
    this.tc = u > 0xFFFFFFFF ? 1 : 0;
    const s = (x | 0) + (y | 0) + c;
    this.tv = s !== (res | 0) ? 1 : 0;
    return res;
  }
  setNZ(v) { this.N = v >>> 31; this.Z = (v >>> 0) === 0 ? 1 : 0; }
  setNZCV(v) { this.N = v >>> 31; this.Z = (v >>> 0) === 0 ? 1 : 0; this.C = this.tc; this.V = this.tv; }

  // Décalage avec retenue ; type 0..3 = LSL LSR ASR ROR, type 4 = RRX
  shiftC(value, type, amount, cin) {
    value >>>= 0;
    if (type === 4) { this.sc = value & 1; return ((cin << 31) | (value >>> 1)) >>> 0; }
    if (amount === 0) { this.sc = cin; return value; }
    switch (type) {
      case 0:
        if (amount < 32) { this.sc = (value >>> (32 - amount)) & 1; return (value << amount) >>> 0; }
        this.sc = amount === 32 ? value & 1 : 0; return 0;
      case 1:
        if (amount < 32) { this.sc = (value >>> (amount - 1)) & 1; return value >>> amount; }
        this.sc = amount === 32 ? value >>> 31 : 0; return 0;
      case 2:
        if (amount < 32) { this.sc = (value >>> (amount - 1)) & 1; return ((value | 0) >> amount) >>> 0; }
        this.sc = value >>> 31; return ((value | 0) >> 31) >>> 0;
      default: {
        const m = amount & 31;
        const res = m === 0 ? value : ror(value, m);
        this.sc = res >>> 31; return res;
      }
    }
  }
  shift(value, type, amount, cin) { return this.shiftC(value, type, amount, cin); }

  // Écritures du PC
  branchTo(addr) { this.nextPC = (addr & ~1) >>> 0; }
  bxWritePC(addr) {
    addr >>>= 0;
    if (this.ipsr !== 0 && (addr >>> 28) === 0xF) { this.exceptionReturn(addr); return; }
    if ((addr & 1) === 0) {
      this.cfsr |= 0x20000; // INVSTATE
      this.nextPC = addr;
      throw new UndefinedInstruction('passage en mode ARM (bit T à 0), adresse ' + hex(addr));
    }
    this.nextPC = (addr & ~1) >>> 0;
  }

  fpCheck() {
    if (((this.cpacr >>> 20) & 0xF) !== 0xF && ((this.cpacr >>> 20) & 0xF) !== 0x5) {
      this.cfsr |= 0x80000; // NOCP
      throw new UndefinedInstruction('FPU non activée (CPACR) ; SystemInit doit activer CP10/CP11');
    }
    if (this.fpccr & 0x80000000) this.control |= 4; // ASPEN : contexte FP actif
  }

  // Lecture d'un registre en opérande : PC = adresse de l'instruction + 4
  reg(n, pc) { return n === 15 ? ((pc + 4) >>> 0) : this.r[n]; }

  // ------------------------------------------------------------------ décodage
  decode(pc) {
    const hw1 = this.bus.fetch16(pc);
    if ((hw1 >>> 11) >= 0x1D) {
      const hw2 = this.bus.fetch16(pc + 2);
      const d = decode32(hw1, hw2, pc);
      d.len = 4;
      if (d.itcond === undefined) d.itcond = true;
      return d;
    }
    const d = decode16(hw1, pc);
    d.len = 2;
    if (d.itcond === undefined) d.itcond = true;
    return d;
  }
}

export class UndefinedInstruction extends Error {}
export class SystemReset extends Error { constructor() { super('Reset logiciel (SYSRESETREQ)'); } }

function undef(hw, pc) {
  return { exec(c) { throw new UndefinedInstruction(hw.toString(16).padStart(hw > 0xFFFF ? 8 : 4, '0')); } };
}

// ============================================================================ 16 bits
function decode16(hw, pc) {
  const op = hw >>> 10;
  const rd3 = hw & 7, rn3 = (hw >>> 3) & 7, rm3 = (hw >>> 6) & 7;

  if ((op & 0x30) === 0x00) {
    const opc = (hw >>> 11) & 7;
    const imm5 = (hw >>> 6) & 31;
    switch (opc) {
      case 0: // LSL imm (MOV reg si imm5 = 0)
        if (imm5 === 0) return { exec(c) { const v = c.r[rn3]; c.r[rd3] = v; if (c.it === 0) c.setNZ(v); } };
        return { exec(c) { const v = c.shiftC(c.r[rn3], 0, imm5, c.C); c.r[rd3] = v; if (c.it === 0) { c.setNZ(v); c.C = c.sc; } } };
      case 1: { const n = imm5 || 32; return { exec(c) { const v = c.shiftC(c.r[rn3], 1, n, c.C); c.r[rd3] = v; if (c.it === 0) { c.setNZ(v); c.C = c.sc; } } }; }
      case 2: { const n = imm5 || 32; return { exec(c) { const v = c.shiftC(c.r[rn3], 2, n, c.C); c.r[rd3] = v; if (c.it === 0) { c.setNZ(v); c.C = c.sc; } } }; }
      case 3: {
        const sub = (hw >>> 9) & 1, imm = (hw >>> 10) & 1;
        const rm = rm3;
        if (!imm) {
          if (!sub) return { exec(c) { const v = c.addc(c.r[rn3], c.r[rm], 0); c.r[rd3] = v; if (c.it === 0) c.setNZCV(v); } };
          return { exec(c) { const v = c.addc(c.r[rn3], ~c.r[rm] >>> 0, 1); c.r[rd3] = v; if (c.it === 0) c.setNZCV(v); } };
        }
        const i3 = rm3;
        if (!sub) return { exec(c) { const v = c.addc(c.r[rn3], i3, 0); c.r[rd3] = v; if (c.it === 0) c.setNZCV(v); } };
        return { exec(c) { const v = c.addc(c.r[rn3], ~i3 >>> 0, 1); c.r[rd3] = v; if (c.it === 0) c.setNZCV(v); } };
      }
      case 4: { const rd = (hw >>> 8) & 7, i8 = hw & 0xFF; return { exec(c) { c.r[rd] = i8; if (c.it === 0) c.setNZ(i8); } }; }
      case 5: { const rn = (hw >>> 8) & 7, i8 = hw & 0xFF; return { exec(c) { const v = c.addc(c.r[rn], ~i8 >>> 0, 1); c.setNZCV(v); } }; }
      case 6: { const rd = (hw >>> 8) & 7, i8 = hw & 0xFF; return { exec(c) { const v = c.addc(c.r[rd], i8, 0); c.r[rd] = v; if (c.it === 0) c.setNZCV(v); } }; }
      case 7: { const rd = (hw >>> 8) & 7, i8 = hw & 0xFF; return { exec(c) { const v = c.addc(c.r[rd], ~i8 >>> 0, 1); c.r[rd] = v; if (c.it === 0) c.setNZCV(v); } }; }
    }
  }

  if (op === 0x10) { // traitement de données
    const opc = (hw >>> 6) & 15;
    const rdn = rd3, rm = rn3;
    switch (opc) {
      case 0: return { exec(c) { const v = (c.r[rdn] & c.r[rm]) >>> 0; c.r[rdn] = v; if (c.it === 0) c.setNZ(v); } };
      case 1: return { exec(c) { const v = (c.r[rdn] ^ c.r[rm]) >>> 0; c.r[rdn] = v; if (c.it === 0) c.setNZ(v); } };
      case 2: return { exec(c) { const v = c.shiftC(c.r[rdn], 0, c.r[rm] & 0xFF, c.C); c.r[rdn] = v; if (c.it === 0) { c.setNZ(v); c.C = c.sc; } } };
      case 3: return { exec(c) { const v = c.shiftC(c.r[rdn], 1, c.r[rm] & 0xFF, c.C); c.r[rdn] = v; if (c.it === 0) { c.setNZ(v); c.C = c.sc; } } };
      case 4: return { exec(c) { const v = c.shiftC(c.r[rdn], 2, c.r[rm] & 0xFF, c.C); c.r[rdn] = v; if (c.it === 0) { c.setNZ(v); c.C = c.sc; } } };
      case 5: return { exec(c) { const v = c.addc(c.r[rdn], c.r[rm], c.C); c.r[rdn] = v; if (c.it === 0) c.setNZCV(v); } };
      case 6: return { exec(c) { const v = c.addc(c.r[rdn], ~c.r[rm] >>> 0, c.C); c.r[rdn] = v; if (c.it === 0) c.setNZCV(v); } };
      case 7: return { exec(c) { const v = c.shiftC(c.r[rdn], 3, c.r[rm] & 0xFF, c.C); c.r[rdn] = v; if (c.it === 0) { c.setNZ(v); c.C = c.sc; } } };
      case 8: return { exec(c) { const v = (c.r[rdn] & c.r[rm]) >>> 0; c.setNZ(v); } };
      case 9: return { exec(c) { const v = c.addc(~c.r[rm] >>> 0, 0, 1); c.r[rdn] = v; if (c.it === 0) c.setNZCV(v); } }; // RSB #0
      case 10: return { exec(c) { const v = c.addc(c.r[rdn], ~c.r[rm] >>> 0, 1); c.setNZCV(v); } };
      case 11: return { exec(c) { const v = c.addc(c.r[rdn], c.r[rm], 0); c.setNZCV(v); } };
      case 12: return { exec(c) { const v = (c.r[rdn] | c.r[rm]) >>> 0; c.r[rdn] = v; if (c.it === 0) c.setNZ(v); } };
      case 13: return { exec(c) { const v = Math.imul(c.r[rdn], c.r[rm]) >>> 0; c.r[rdn] = v; if (c.it === 0) c.setNZ(v); } };
      case 14: return { exec(c) { const v = (c.r[rdn] & ~c.r[rm]) >>> 0; c.r[rdn] = v; if (c.it === 0) c.setNZ(v); } };
      case 15: return { exec(c) { const v = (~c.r[rm]) >>> 0; c.r[rdn] = v; if (c.it === 0) c.setNZ(v); } };
    }
  }

  if (op === 0x11) { // registres hauts, BX, BLX
    const opc = (hw >>> 8) & 3;
    const rd = ((hw >>> 4) & 8) | rd3;
    const rm = (hw >>> 3) & 15;
    if (opc === 0) {
      if (rd === 15) return { exec(c) { c.branchTo((c.reg(15, pc) + c.reg(rm, pc)) >>> 0); } };
      if (rd === 13) return { exec(c) { c.r[13] = ((c.r[13] + c.reg(rm, pc)) & ~3) >>> 0; } };
      return { exec(c) { c.r[rd] = (c.reg(rd, pc) + c.reg(rm, pc)) >>> 0; } };
    }
    if (opc === 1) return { exec(c) { const v = c.addc(c.reg(rd, pc), ~c.reg(rm, pc) >>> 0, 1); c.setNZCV(v); } };
    if (opc === 2) {
      if (rd === 15) return { exec(c) { c.branchTo(c.reg(rm, pc)); } };
      if (rd === 13) return { exec(c) { c.r[13] = (c.reg(rm, pc) & ~3) >>> 0; } };
      return { exec(c) { c.r[rd] = c.reg(rm, pc); } };
    }
    if ((hw & 0x80) === 0) return { exec(c) { c.bxWritePC(c.reg(rm, pc)); } };                        // BX
    return { exec(c) { const t = c.r[rm]; c.r[14] = ((pc + 2) | 1) >>> 0; c.bxWritePC(t); } };         // BLX
  }

  if ((op & 0x3E) === 0x12) { // LDR littéral
    const rt = (hw >>> 8) & 7, imm = (hw & 0xFF) << 2;
    const addr = (((pc + 4) & ~3) + imm) >>> 0;
    return { exec(c) { c.r[rt] = c.read32(addr); } };
  }

  if ((op & 0x3C) === 0x14) { // load/store, registre
    const opB = (hw >>> 9) & 7;
    const rt = rd3, rn = rn3, rm = rm3;
    switch (opB) {
      case 0: return { exec(c) { c.write32((c.r[rn] + c.r[rm]) >>> 0, c.r[rt]); } };
      case 1: return { exec(c) { c.write16((c.r[rn] + c.r[rm]) >>> 0, c.r[rt]); } };
      case 2: return { exec(c) { c.write8((c.r[rn] + c.r[rm]) >>> 0, c.r[rt]); } };
      case 3: return { exec(c) { c.r[rt] = sext(c.read8((c.r[rn] + c.r[rm]) >>> 0), 8) >>> 0; } };
      case 4: return { exec(c) { c.r[rt] = c.read32((c.r[rn] + c.r[rm]) >>> 0); } };
      case 5: return { exec(c) { c.r[rt] = c.read16((c.r[rn] + c.r[rm]) >>> 0); } };
      case 6: return { exec(c) { c.r[rt] = c.read8((c.r[rn] + c.r[rm]) >>> 0); } };
      case 7: return { exec(c) { c.r[rt] = sext(c.read16((c.r[rn] + c.r[rm]) >>> 0), 16) >>> 0; } };
    }
  }

  if ((op & 0x38) === 0x18) { // STR/LDR imm (mot, octet)
    const b = (hw >>> 12) & 1, l = (hw >>> 11) & 1;
    const imm5 = (hw >>> 6) & 31, rt = rd3, rn = rn3;
    if (!b) {
      const off = imm5 << 2;
      if (l) return { exec(c) { c.r[rt] = c.read32((c.r[rn] + off) >>> 0); } };
      return { exec(c) { c.write32((c.r[rn] + off) >>> 0, c.r[rt]); } };
    }
    if (l) return { exec(c) { c.r[rt] = c.read8((c.r[rn] + imm5) >>> 0); } };
    return { exec(c) { c.write8((c.r[rn] + imm5) >>> 0, c.r[rt]); } };
  }

  if ((op & 0x3C) === 0x20) { // STRH/LDRH imm
    const l = (hw >>> 11) & 1, off = ((hw >>> 6) & 31) << 1, rt = rd3, rn = rn3;
    if (l) return { exec(c) { c.r[rt] = c.read16((c.r[rn] + off) >>> 0); } };
    return { exec(c) { c.write16((c.r[rn] + off) >>> 0, c.r[rt]); } };
  }

  if ((op & 0x3C) === 0x24) { // STR/LDR relatif à SP
    const l = (hw >>> 11) & 1, rt = (hw >>> 8) & 7, off = (hw & 0xFF) << 2;
    if (l) return { exec(c) { c.r[rt] = c.read32((c.r[13] + off) >>> 0); } };
    return { exec(c) { c.write32((c.r[13] + off) >>> 0, c.r[rt]); } };
  }

  if ((op & 0x3E) === 0x28) { // ADR
    const rd = (hw >>> 8) & 7, imm = (hw & 0xFF) << 2;
    const v = (((pc + 4) & ~3) + imm) >>> 0;
    return { exec(c) { c.r[rd] = v; } };
  }
  if ((op & 0x3E) === 0x2A) { // ADD rd, SP, imm
    const rd = (hw >>> 8) & 7, imm = (hw & 0xFF) << 2;
    return { exec(c) { c.r[rd] = (c.r[13] + imm) >>> 0; } };
  }

  if ((op & 0x3C) === 0x2C) return decodeMisc16(hw, pc);

  if ((op & 0x3E) === 0x30) { // STMIA rn!
    const rn = (hw >>> 8) & 7, list = hw & 0xFF;
    return {
      exec(c) {
        let a = c.r[rn];
        for (let i = 0; i < 8; i++) if (list & (1 << i)) { c.write32(a, c.r[i]); a = (a + 4) >>> 0; }
        c.r[rn] = a;
      },
    };
  }
  if ((op & 0x3E) === 0x32) { // LDMIA rn(!)
    const rn = (hw >>> 8) & 7, list = hw & 0xFF;
    const wb = !(list & (1 << rn));
    return {
      exec(c) {
        let a = c.r[rn];
        for (let i = 0; i < 8; i++) if (list & (1 << i)) { c.r[i] = c.read32(a); a = (a + 4) >>> 0; }
        if (wb) c.r[rn] = a;
      },
    };
  }

  if ((op & 0x3C) === 0x34) { // B cond, SVC, UDF
    const cond = (hw >>> 8) & 15;
    if (cond === 14) return undef(hw, pc);
    if (cond === 15) { // SVC
      const imm = hw & 0xFF;
      return {
        exec(c) {
          c.pending[EXC_SVCALL] = 0;
          if (c.executionPriority() <= c.excPrio(EXC_SVCALL)) {
            c.raiseFault(EXC_HARDFAULT, 'SVC appelé avec une priorité insuffisante (interruptions masquées ?)');
            return;
          }
          c.exceptionEntry(EXC_SVCALL, c.nextPC);
          c.nextPC = c.pc;
        },
      };
    }
    const target = (pc + 4 + (sext(hw & 0xFF, 8) << 1)) >>> 0;
    return { itcond: false, exec(c) { if (c.condPassed(cond)) c.nextPC = target; } };
  }

  if ((op & 0x3E) === 0x38) { // B
    const target = (pc + 4 + (sext(hw & 0x7FF, 11) << 1)) >>> 0;
    return { exec(c) { c.nextPC = target; } };
  }

  return undef(hw, pc);
}

function decodeMisc16(hw, pc) {
  const op = (hw >>> 5) & 0x7F;
  if ((op & 0x7C) === 0x00) { const imm = (hw & 0x7F) << 2; return { exec(c) { c.r[13] = (c.r[13] + imm) >>> 0; } }; }
  if ((op & 0x7C) === 0x04) { const imm = (hw & 0x7F) << 2; return { exec(c) { c.r[13] = (c.r[13] - imm) >>> 0; } }; }
  if ((op & 0x28) === 0x08) { // CBZ / CBNZ
    const nz = (hw >>> 11) & 1, rn = hw & 7;
    const off = (((hw >>> 9) & 1) << 6) | (((hw >>> 3) & 31) << 1);
    const target = (pc + 4 + off) >>> 0;
    return { exec(c) { if ((c.r[rn] === 0) !== (nz === 1)) c.nextPC = target; } };
  }
  const rd = hw & 7, rm = (hw >>> 3) & 7;
  if ((op & 0x7E) === 0x10) return { exec(c) { c.r[rd] = sext(c.r[rm] & 0xFFFF, 16) >>> 0; } };
  if ((op & 0x7E) === 0x12) return { exec(c) { c.r[rd] = sext(c.r[rm] & 0xFF, 8) >>> 0; } };
  if ((op & 0x7E) === 0x14) return { exec(c) { c.r[rd] = c.r[rm] & 0xFFFF; } };
  if ((op & 0x7E) === 0x16) return { exec(c) { c.r[rd] = c.r[rm] & 0xFF; } };
  if ((op & 0x70) === 0x20) { // PUSH
    const list = (hw & 0xFF) | ((hw & 0x100) ? 0x4000 : 0);
    let count = 0; for (let i = 0; i < 16; i++) if (list & (1 << i)) count++;
    return {
      exec(c) {
        let a = (c.r[13] - 4 * count) >>> 0;
        const start = a;
        for (let i = 0; i < 15; i++) if (list & (1 << i)) { c.write32(a, c.r[i]); a = (a + 4) >>> 0; }
        c.r[13] = start;
      },
    };
  }
  if (op === 0x33) { // CPS
    const im = (hw >>> 4) & 1, i = (hw >>> 1) & 1, f = hw & 1;
    return {
      exec(c) {
        if (c.control & 1 && c.ipsr === 0) return; // non privilégié
        if (i) c.primask = im;
        if (f && !(im && c.ipsr === EXC_NMI)) c.faultmask = im;
        c.irqCheck = true;
      },
    };
  }
  if ((op & 0x7E) === 0x50) return { exec(c) { const v = c.r[rm]; c.r[rd] = ((v >>> 24) | ((v >>> 8) & 0xFF00) | ((v << 8) & 0xFF0000) | (v << 24)) >>> 0; } };
  if ((op & 0x7E) === 0x52) return { exec(c) { const v = c.r[rm]; c.r[rd] = (((v >>> 8) & 0x00FF00FF) | ((v << 8) & 0xFF00FF00)) >>> 0; } };
  if ((op & 0x7E) === 0x56) return { exec(c) { const v = c.r[rm]; c.r[rd] = sext(((v & 0xFF) << 8) | ((v >>> 8) & 0xFF), 16) >>> 0; } };
  if ((op & 0x70) === 0x60) { // POP
    const list = (hw & 0xFF) | ((hw & 0x100) ? 0x8000 : 0);
    return {
      exec(c) {
        let a = c.r[13];
        for (let i = 0; i < 15; i++) if (list & (1 << i)) { c.r[i] = c.read32(a); a = (a + 4) >>> 0; }
        if (list & 0x8000) { const v = c.read32(a); a = (a + 4) >>> 0; c.r[13] = a; c.bxWritePC(v); return; }
        c.r[13] = a;
      },
    };
  }
  if ((op & 0x78) === 0x70) { // BKPT
    const imm = hw & 0xFF;
    return {
      itcond: false,
      exec(c) {
        if (imm === 0xAB && c.semihosting) { c.r[0] = c.semihosting(c, c.r[0], c.r[1]) >>> 0; return; }
        c.halted = true;
        c.lastFault = { reason: `BKPT #${imm} (point d'arrêt)`, pc };
        throw new CpuHalt(c.lastFault.reason);
      },
    };
  }
  if ((op & 0x78) === 0x78) { // IT et indications
    const mask = hw & 15, firstcond = (hw >>> 4) & 15;
    if (mask !== 0) return { itcond: false, exec(c) { c.it = ((firstcond << 4) | mask) & 0xFF; } };
    const hint = (hw >>> 4) & 15;
    if (hint === 3) return { exec(c) { c.sleeping = true; } };          // WFI
    if (hint === 2) return { exec(c) { if (c.eventReg) c.eventReg = 0; else c.sleeping = true; } }; // WFE
    if (hint === 4) return { exec(c) { c.eventReg = 1; } };             // SEV
    return { exec() {} };                                               // NOP, YIELD
  }
  return undef(hw, pc);
}

// ============================================================================ 32 bits
function decode32(hw1, hw2, pc) {
  const ins = ((hw1 << 16) | hw2) >>> 0;
  const op1 = (hw1 >>> 11) & 3;
  const op2 = (hw1 >>> 4) & 0x7F;
  const op = (hw2 >>> 15) & 1;

  if (op1 === 1) {
    if ((op2 & 0x64) === 0x00) return decodeLdmStm(hw1, hw2, ins, pc);
    if ((op2 & 0x64) === 0x04) return decodeDualExcl(hw1, hw2, ins, pc);
    if ((op2 & 0x60) === 0x20) return decodeDPShiftedReg(hw1, hw2, ins, pc);
    if ((op2 & 0x40) === 0x40) return decodeCoproc(hw1, hw2, ins, pc);
  } else if (op1 === 2) {
    if (op === 0) {
      if ((op2 & 0x20) === 0) return decodeDPModImm(hw1, hw2, ins, pc);
      return decodeDPPlainImm(hw1, hw2, ins, pc);
    }
    return decodeBranchMisc(hw1, hw2, ins, pc);
  } else if (op1 === 3) {
    if ((op2 & 0x71) === 0x00) return decodeStoreSingle(hw1, hw2, ins, pc);
    if ((op2 & 0x67) === 0x01) return decodeLoad(hw1, hw2, ins, pc, 1, false);
    if ((op2 & 0x67) === 0x03) return decodeLoad(hw1, hw2, ins, pc, 2, false);
    if ((op2 & 0x67) === 0x05) return decodeLoad(hw1, hw2, ins, pc, 4, false);
    if ((op2 & 0x70) === 0x20) return decodeDPReg(hw1, hw2, ins, pc);
    if ((op2 & 0x78) === 0x30) return decodeMul(hw1, hw2, ins, pc);
    if ((op2 & 0x78) === 0x38) return decodeLongMul(hw1, hw2, ins, pc);
    if ((op2 & 0x40) === 0x40) return decodeCoproc(hw1, hw2, ins, pc);
  }
  return undef(ins, pc);
}

function regList16(list) { let n = 0; for (let i = 0; i < 16; i++) if (list & (1 << i)) n++; return n; }

function decodeLdmStm(hw1, hw2, ins, pc) {
  const opc = (hw1 >>> 7) & 3, w = (hw1 >>> 5) & 1, l = (hw1 >>> 4) & 1, rn = hw1 & 15;
  const list = hw2;
  const n = regList16(list);
  if (opc === 1) { // IA
    if (l) return {
      exec(c) {
        let a = c.r[rn];
        let pcv = -1;
        for (let i = 0; i < 16; i++) if (list & (1 << i)) {
          const v = c.read32(a); a = (a + 4) >>> 0;
          if (i === 15) pcv = v; else if (i === 13) c.r[13] = v & ~3; else c.r[i] = v;
        }
        if (w && !(list & (1 << rn))) c.r[rn] = a;
        if (pcv !== -1) c.bxWritePC(pcv);
      },
    };
    return {
      exec(c) {
        let a = c.r[rn];
        for (let i = 0; i < 15; i++) if (list & (1 << i)) { c.write32(a, c.r[i]); a = (a + 4) >>> 0; }
        if (w) c.r[rn] = a;
      },
    };
  }
  if (opc === 2) { // DB
    if (l) return {
      exec(c) {
        let a = (c.r[rn] - 4 * n) >>> 0;
        const start = a;
        let pcv = -1;
        for (let i = 0; i < 16; i++) if (list & (1 << i)) {
          const v = c.read32(a); a = (a + 4) >>> 0;
          if (i === 15) pcv = v; else c.r[i] = v;
        }
        if (w && !(list & (1 << rn))) c.r[rn] = start;
        if (pcv !== -1) c.bxWritePC(pcv);
      },
    };
    return {
      exec(c) {
        let a = (c.r[rn] - 4 * n) >>> 0;
        const start = a;
        for (let i = 0; i < 15; i++) if (list & (1 << i)) { c.write32(a, c.r[i]); a = (a + 4) >>> 0; }
        if (w) c.r[rn] = start;
      },
    };
  }
  return undef(ins, pc);
}

function decodeDualExcl(hw1, hw2, ins, pc) {
  const op1 = (hw1 >>> 7) & 3, op2 = (hw1 >>> 4) & 3, op3 = (hw2 >>> 4) & 15;
  const rn = hw1 & 15, rt = (hw2 >>> 12) & 15, rd = (hw2 >>> 8) & 15;
  if (op1 === 0 && op2 === 0) { // STREX
    const imm = (hw2 & 0xFF) << 2;
    return { exec(c) { const a = (c.r[rn] + imm) >>> 0; if (c.excl === a) { c.write32(a, c.r[rt]); c.r[rd] = 0; } else c.r[rd] = 1; c.excl = -1; } };
  }
  if (op1 === 0 && op2 === 1) { // LDREX
    const imm = (hw2 & 0xFF) << 2;
    return { exec(c) { const a = (c.r[rn] + imm) >>> 0; c.excl = a; c.r[rt] = c.read32(a); } };
  }
  if ((op1 & 2) === 0 && op2 === 2 || (op1 & 2) === 2 && (op2 & 1) === 0) { // STRD
    return ldrdStrd(hw1, hw2, false, pc);
  }
  if ((op1 & 2) === 0 && op2 === 3 || (op1 & 2) === 2 && (op2 & 1) === 1) { // LDRD
    return ldrdStrd(hw1, hw2, true, pc);
  }
  if (op1 === 1 && op2 === 0) { // STREXB/H
    if (op3 === 4) return { exec(c) { const a = c.r[rn]; if (c.excl === a) { c.write8(a, c.r[rt]); c.r[hw2 & 15] = 0; } else c.r[hw2 & 15] = 1; c.excl = -1; } };
    if (op3 === 5) return { exec(c) { const a = c.r[rn]; if (c.excl === a) { c.write16(a, c.r[rt]); c.r[hw2 & 15] = 0; } else c.r[hw2 & 15] = 1; c.excl = -1; } };
  }
  if (op1 === 1 && op2 === 1) {
    const rm = hw2 & 15;
    if (op3 === 0) return { exec(c) { c.nextPC = (pc + 4 + 2 * c.read8((c.reg(rn, pc) + c.r[rm]) >>> 0)) >>> 0; } };                 // TBB
    if (op3 === 1) return { exec(c) { c.nextPC = (pc + 4 + 2 * c.read16((c.reg(rn, pc) + 2 * c.r[rm]) >>> 0)) >>> 0; } };            // TBH
    if (op3 === 4) return { exec(c) { const a = c.r[rn]; c.excl = a; c.r[rt] = c.read8(a); } };   // LDREXB
    if (op3 === 5) return { exec(c) { const a = c.r[rn]; c.excl = a; c.r[rt] = c.read16(a); } };  // LDREXH
  }
  return undef(ins, pc);
}

function ldrdStrd(hw1, hw2, load, pc) {
  const p = (hw1 >>> 8) & 1, u = (hw1 >>> 7) & 1, w = (hw1 >>> 5) & 1, rn = hw1 & 15;
  const rt = (hw2 >>> 12) & 15, rt2 = (hw2 >>> 8) & 15, imm = (hw2 & 0xFF) << 2;
  return {
    exec(c) {
      const base = rn === 15 ? ((pc + 4) & ~3) >>> 0 : c.r[rn];
      const off = u ? (base + imm) >>> 0 : (base - imm) >>> 0;
      const a = p ? off : base;
      if (load) { const v1 = c.read32(a), v2 = c.read32((a + 4) >>> 0); c.r[rt] = v1; c.r[rt2] = v2; }
      else { c.write32(a, c.r[rt]); c.write32((a + 4) >>> 0, c.r[rt2]); }
      if (w) c.r[rn] = off;
    },
  };
}

// ---- traitement de données, registre décalé
function decodeDPShiftedReg(hw1, hw2, ins, pc) {
  const opc = (hw1 >>> 5) & 15, s = (hw1 >>> 4) & 1, rn = hw1 & 15;
  const rd = (hw2 >>> 8) & 15, rm = hw2 & 15;
  const imm5 = (((hw2 >>> 12) & 7) << 2) | ((hw2 >>> 6) & 3);
  let type = (hw2 >>> 4) & 3, amount = imm5;
  if (type === 1 || type === 2) { if (imm5 === 0) amount = 32; }
  else if (type === 3 && imm5 === 0) { type = 4; amount = 1; }
  const T = type, A = amount;
  const opnd = (c) => c.shiftC(c.reg(rm, pc), T, A, c.C);
  return dataProc(opc, s, rn, rd, opnd, pc, ins, false, (hw1 >>> 4) & 1, hw2);
}

// ---- traitement de données, immédiat modifié
function thumbExpandImmC(imm12, cin, c) {
  if ((imm12 >>> 10) === 0) {
    const b = imm12 & 0xFF;
    c.sc = cin;
    switch ((imm12 >>> 8) & 3) {
      case 0: return b;
      case 1: return ((b << 16) | b) >>> 0;
      case 2: return ((b << 24) | (b << 8)) >>> 0;
      default: return ((b << 24) | (b << 16) | (b << 8) | b) >>> 0;
    }
  }
  const v = ror(0x80 | (imm12 & 0x7F), imm12 >>> 7);
  c.sc = v >>> 31;
  return v;
}
function decodeDPModImm(hw1, hw2, ins, pc) {
  const opc = (hw1 >>> 5) & 15, s = (hw1 >>> 4) & 1, rn = hw1 & 15;
  const rd = (hw2 >>> 8) & 15;
  const imm12 = (((hw1 >>> 10) & 1) << 11) | (((hw2 >>> 12) & 7) << 8) | (hw2 & 0xFF);
  // l'immédiat est constant ; seule la retenue dépend de C quand imm12[11:10] = 00
  const opnd = (c) => thumbExpandImmC(imm12, c.C, c);
  return dataProc(opc, s, rn, rd, opnd, pc, ins, true, s, hw2);
}

// Opérations communes (registre décalé ou immédiat modifié)
function dataProc(opc, s, rn, rd, opnd, pc, ins, isImm, S, hw2) {
  const R = (c, n) => c.reg(n, pc);
  switch (opc) {
    case 0: // AND / TST
      if (rd === 15 && s) return { exec(c) { const v = (R(c, rn) & opnd(c)) >>> 0; c.setNZ(v); c.C = c.sc; } };
      return { exec(c) { const v = (R(c, rn) & opnd(c)) >>> 0; c.r[rd] = v; if (s) { c.setNZ(v); c.C = c.sc; } } };
    case 1: return { exec(c) { const v = (R(c, rn) & ~opnd(c)) >>> 0; c.r[rd] = v; if (s) { c.setNZ(v); c.C = c.sc; } } }; // BIC
    case 2: // ORR / MOV
      if (rn === 15) return {
        exec(c) { const v = opnd(c); if (rd === 15) c.branchTo(v); else if (rd === 13) c.r[13] = v & ~3; else c.r[rd] = v; if (s) { c.setNZ(v); c.C = c.sc; } },
      };
      return { exec(c) { const v = (R(c, rn) | opnd(c)) >>> 0; c.r[rd] = v; if (s) { c.setNZ(v); c.C = c.sc; } } };
    case 3: // ORN / MVN
      if (rn === 15) return { exec(c) { const v = (~opnd(c)) >>> 0; c.r[rd] = v; if (s) { c.setNZ(v); c.C = c.sc; } } };
      return { exec(c) { const v = (R(c, rn) | ~opnd(c)) >>> 0; c.r[rd] = v; if (s) { c.setNZ(v); c.C = c.sc; } } };
    case 4: // EOR / TEQ
      if (rd === 15 && s) return { exec(c) { const v = (R(c, rn) ^ opnd(c)) >>> 0; c.setNZ(v); c.C = c.sc; } };
      return { exec(c) { const v = (R(c, rn) ^ opnd(c)) >>> 0; c.r[rd] = v; if (s) { c.setNZ(v); c.C = c.sc; } } };
    case 6: // PKHBT / PKHTB (registre seulement)
      if (!isImm) {
        const tb = (hw2 >>> 5) & 1;
        return {
          exec(c) {
            const sh = opnd(c); const n = R(c, rn);
            c.r[rd] = tb ? ((n & 0xFFFF0000) | (sh & 0xFFFF)) >>> 0 : ((sh & 0xFFFF0000) | (n & 0xFFFF)) >>> 0;
          },
        };
      }
      break;
    case 8: // ADD / CMN
      if (rd === 15 && s) return { exec(c) { const v = c.addc(R(c, rn), opnd(c), 0); c.setNZCV(v); } };
      return { exec(c) { const v = c.addc(R(c, rn), opnd(c), 0); if (rd === 13) c.r[13] = v & ~3; else c.r[rd] = v; if (s) c.setNZCV(v); } };
    case 10: return { exec(c) { const v = c.addc(R(c, rn), opnd(c), c.C); c.r[rd] = v; if (s) c.setNZCV(v); } }; // ADC
    case 11: return { exec(c) { const v = c.addc(R(c, rn), ~opnd(c) >>> 0, c.C); c.r[rd] = v; if (s) c.setNZCV(v); } }; // SBC
    case 13: // SUB / CMP
      if (rd === 15 && s) return { exec(c) { const v = c.addc(R(c, rn), ~opnd(c) >>> 0, 1); c.setNZCV(v); } };
      return { exec(c) { const v = c.addc(R(c, rn), ~opnd(c) >>> 0, 1); if (rd === 13) c.r[13] = v & ~3; else c.r[rd] = v; if (s) c.setNZCV(v); } };
    case 14: return { exec(c) { const v = c.addc(~R(c, rn) >>> 0, opnd(c), 1); c.r[rd] = v; if (s) c.setNZCV(v); } }; // RSB
  }
  return undef(ins, pc);
}

// ---- immédiat binaire simple
function decodeDPPlainImm(hw1, hw2, ins, pc) {
  const opc = (hw1 >>> 4) & 31, rn = hw1 & 15, rd = (hw2 >>> 8) & 15;
  const i = (hw1 >>> 10) & 1, imm3 = (hw2 >>> 12) & 7, imm8 = hw2 & 0xFF;
  const imm12 = (i << 11) | (imm3 << 8) | imm8;
  switch (opc) {
    case 0: // ADDW / ADR
      if (rn === 15) { const v = (((pc + 4) & ~3) + imm12) >>> 0; return { exec(c) { c.r[rd] = v; } }; }
      return { exec(c) { const v = (c.r[rn] + imm12) >>> 0; c.r[rd] = rd === 13 ? v & ~3 : v; } };
    case 4: { // MOVW
      const imm16 = (rn << 12) | imm12;
      return { exec(c) { c.r[rd] = imm16; } };
    }
    case 10: // SUBW / ADR
      if (rn === 15) { const v = (((pc + 4) & ~3) - imm12) >>> 0; return { exec(c) { c.r[rd] = v; } }; }
      return { exec(c) { const v = (c.r[rn] - imm12) >>> 0; c.r[rd] = rd === 13 ? v & ~3 : v; } };
    case 12: { // MOVT
      const imm16 = (rn << 12) | imm12;
      return { exec(c) { c.r[rd] = ((c.r[rd] & 0xFFFF) | (imm16 << 16)) >>> 0; } };
    }
    case 16: case 18: { // SSAT (LSL / ASR)
      const sh = (opc & 2) ? 2 : 0;
      const amount = (imm3 << 2) | ((hw2 >>> 6) & 3);
      const satTo = (hw2 & 31) + 1;
      if (sh === 2 && amount === 0) break; // SSAT16 non géré
      return {
        exec(c) {
          const v = c.shiftC(c.r[rn], sh, sh === 2 ? amount : amount, c.C) | 0;
          const max = 2 ** (satTo - 1) - 1, min = -(2 ** (satTo - 1));
          let res = v;
          if (v > max) { res = max; c.Q = 1; } else if (v < min) { res = min; c.Q = 1; }
          c.r[rd] = res >>> 0;
        },
      };
    }
    case 20: { // SBFX
      const lsb = (imm3 << 2) | ((hw2 >>> 6) & 3), width = (hw2 & 31) + 1;
      return { exec(c) { c.r[rd] = sext((c.r[rn] >>> lsb) & (width === 32 ? 0xFFFFFFFF : (1 << width) - 1), width) >>> 0; } };
    }
    case 22: { // BFI / BFC
      const lsb = (imm3 << 2) | ((hw2 >>> 6) & 3), msb = hw2 & 31;
      if (msb < lsb) break;
      const width = msb - lsb + 1;
      const mask = (width === 32 ? 0xFFFFFFFF : ((1 << width) - 1) << lsb) >>> 0;
      if (rn === 15) return { exec(c) { c.r[rd] = (c.r[rd] & ~mask) >>> 0; } };
      return { exec(c) { c.r[rd] = ((c.r[rd] & ~mask) | ((c.r[rn] << lsb) & mask)) >>> 0; } };
    }
    case 24: case 26: { // USAT
      const sh = (opc & 2) ? 2 : 0;
      const amount = (imm3 << 2) | ((hw2 >>> 6) & 3);
      const satTo = hw2 & 31;
      if (sh === 2 && amount === 0) break;
      return {
        exec(c) {
          const v = c.shiftC(c.r[rn], sh, amount, c.C) | 0;
          const max = 2 ** satTo - 1;
          let res = v;
          if (v > max) { res = max; c.Q = 1; } else if (v < 0) { res = 0; c.Q = 1; }
          c.r[rd] = res >>> 0;
        },
      };
    }
    case 28: { // UBFX
      const lsb = (imm3 << 2) | ((hw2 >>> 6) & 3), width = (hw2 & 31) + 1;
      return { exec(c) { c.r[rd] = ((c.r[rn] >>> lsb) & (width === 32 ? 0xFFFFFFFF : (1 << width) - 1)) >>> 0; } };
    }
  }
  return undef(ins, pc);
}

// ---- branchements et contrôle
function decodeBranchMisc(hw1, hw2, ins, pc) {
  const op = (hw1 >>> 4) & 0x7F, op1 = (hw2 >>> 12) & 7;
  if ((op1 & 5) === 0) {
    if ((op & 0x38) !== 0x38) { // B cond
      const cond = (hw1 >>> 6) & 15;
      const s = (hw1 >>> 10) & 1, j1 = (hw2 >>> 13) & 1, j2 = (hw2 >>> 11) & 1;
      const imm = sext((s << 20) | (j2 << 19) | (j1 << 18) | ((hw1 & 63) << 12) | ((hw2 & 0x7FF) << 1), 21);
      const target = (pc + 4 + imm) >>> 0;
      return { itcond: false, exec(c) { if (c.condPassed(cond)) c.nextPC = target; } };
    }
    if ((op & 0x7E) === 0x38) { // MSR
      const rn = hw1 & 15, sysm = hw2 & 0xFF, mask = (hw2 >>> 10) & 3;
      return { exec(c) { msr(c, sysm, c.r[rn], mask); } };
    }
    if (op === 0x3A) { // indications
      const h = hw2 & 0xFF;
      if (h === 3) return { exec(c) { c.sleeping = true; } };
      if (h === 2) return { exec(c) { if (c.eventReg) c.eventReg = 0; else c.sleeping = true; } };
      if (h === 4) return { exec(c) { c.eventReg = 1; } };
      return { exec() {} };
    }
    if (op === 0x3B) { // DSB, DMB, ISB, CLREX
      const o = (hw2 >>> 4) & 15;
      if (o === 2) return { exec(c) { c.excl = -1; } };
      return { exec() {} };
    }
    if ((op & 0x7E) === 0x3E) { // MRS
      const rd = (hw2 >>> 8) & 15, sysm = hw2 & 0xFF;
      return { exec(c) { c.r[rd] = mrs(c, sysm); } };
    }
  }
  if (op1 === 2 && op === 0x7F) return undef(ins, pc); // UDF
  const s = (hw1 >>> 10) & 1, j1 = (hw2 >>> 13) & 1, j2 = (hw2 >>> 11) & 1;
  const i1 = (~(j1 ^ s)) & 1, i2 = (~(j2 ^ s)) & 1;
  const imm = sext((s << 24) | (i1 << 23) | (i2 << 22) | ((hw1 & 0x3FF) << 12) | ((hw2 & 0x7FF) << 1), 25);
  const target = (pc + 4 + imm) >>> 0;
  if ((op1 & 5) === 1) return { exec(c) { c.nextPC = target; } };                                  // B.W
  if ((op1 & 5) === 5) return { exec(c) { c.r[14] = ((pc + 4) | 1) >>> 0; c.nextPC = target; } };  // BL
  return undef(ins, pc);
}

function mrs(c, sysm) {
  switch (sysm >> 3) {
    case 0: {
      let v = 0;
      if (sysm & 1) v |= c.ipsr;
      if (!(sysm & 4)) v |= c.apsr;
      return v >>> 0;
    }
    case 1:
      if (sysm === 8) return c.getMSP();
      if (sysm === 9) return c.getPSP();
      break;
    case 2:
      if (sysm === 16) return c.primask;
      if (sysm === 17 || sysm === 18) return c.basepri;
      if (sysm === 19) return c.faultmask;
      if (sysm === 20) return c.control & 7;
  }
  return 0;
}
function msr(c, sysm, v, mask) {
  const priv = c.ipsr !== 0 || !(c.control & 1);
  switch (sysm >> 3) {
    case 0:
      if (!(sysm & 4)) {
        if (mask & 2) { c.N = v >>> 31; c.Z = (v >>> 30) & 1; c.C = (v >>> 29) & 1; c.V = (v >>> 28) & 1; c.Q = (v >>> 27) & 1; }
        if (mask & 1) c.GE = (v >>> 16) & 15;
      }
      return;
    case 1:
      if (!priv) return;
      if (sysm === 8) c.setMSP(v);
      else if (sysm === 9) c.setPSP(v);
      return;
    case 2:
      if (!priv) return;
      if (sysm === 16) c.primask = v & 1;
      else if (sysm === 17) c.basepri = v & 0xF0;
      else if (sysm === 18) { const nv = v & 0xF0; if (nv !== 0 && (nv < c.basepri || c.basepri === 0)) c.basepri = nv; }
      else if (sysm === 19) { if (c.ipsr !== EXC_NMI) c.faultmask = v & 1; }
      else if (sysm === 20) {
        if (c.ipsr === 0) {
          c.saveSP();
          c.control = (c.control & ~3) | (v & 3);
          c.loadSP();
        }
        c.control = (c.control & ~4) | (v & 4);
      }
      c.irqCheck = true;
  }
}

// ---- stores simples
function decodeStoreSingle(hw1, hw2, ins, pc) {
  const op1 = (hw1 >>> 5) & 7, rn = hw1 & 15, rt = (hw2 >>> 12) & 15;
  const size = (op1 & 3) === 0 ? 1 : (op1 & 3) === 1 ? 2 : 4;
  const W = size === 1 ? (c, a, v) => c.write8(a, v) : size === 2 ? (c, a, v) => c.write16(a, v) : (c, a, v) => c.write32(a, v);
  if (op1 & 4) { // imm12
    const imm = hw2 & 0xFFF;
    return { exec(c) { W(c, (c.r[rn] + imm) >>> 0, c.reg(rt, pc)); } };
  }
  if ((hw2 & 0x800) === 0) { // registre
    const rm = hw2 & 15, sh = (hw2 >>> 4) & 3;
    return { exec(c) { W(c, (c.r[rn] + (c.r[rm] << sh)) >>> 0, c.reg(rt, pc)); } };
  }
  const p = (hw2 >>> 10) & 1, u = (hw2 >>> 9) & 1, w = (hw2 >>> 8) & 1, imm8 = hw2 & 0xFF;
  return {
    exec(c) {
      const base = c.r[rn];
      const off = u ? (base + imm8) >>> 0 : (base - imm8) >>> 0;
      W(c, p ? off : base, c.reg(rt, pc));
      if (w) c.r[rn] = off;
    },
  };
}

// ---- chargements simples (taille 1, 2, 4 ; signés si bit 8 de hw1)
function decodeLoad(hw1, hw2, ins, pc, size) {
  const signed = (hw1 >>> 8) & 1, rn = hw1 & 15, rt = (hw2 >>> 12) & 15;
  const Rd = size === 1 ? (signed ? (c, a) => sext(c.read8(a), 8) >>> 0 : (c, a) => c.read8(a))
    : size === 2 ? (signed ? (c, a) => sext(c.read16(a), 16) >>> 0 : (c, a) => c.read16(a))
      : (c, a) => c.read32(a);
  const put = (c, v) => {
    if (rt === 15) { if (size === 4) c.bxWritePC(v); return; } // PLD/PLI : rt = 15 pour les octets/demi-mots
    c.r[rt] = v;
  };
  if (rn === 15) { // littéral
    const u = (hw1 >>> 7) & 1, imm = hw2 & 0xFFF;
    const a = u ? (((pc + 4) & ~3) + imm) >>> 0 : (((pc + 4) & ~3) - imm) >>> 0;
    if (rt === 15 && size !== 4) return { exec() {} };
    return { exec(c) { put(c, Rd(c, a)); } };
  }
  if ((hw1 >>> 7) & 1) { // imm12
    const imm = hw2 & 0xFFF;
    if (rt === 15 && size !== 4) return { exec() {} };
    return { exec(c) { put(c, Rd(c, (c.r[rn] + imm) >>> 0)); } };
  }
  if ((hw2 & 0x800) === 0) {
    if ((hw2 & 0xFC0) !== 0) return undef(ins, pc);
    const rm = hw2 & 15, sh = (hw2 >>> 4) & 3;
    if (rt === 15 && size !== 4) return { exec() {} };
    return { exec(c) { put(c, Rd(c, (c.r[rn] + (c.r[rm] << sh)) >>> 0)); } };
  }
  const p = (hw2 >>> 10) & 1, u = (hw2 >>> 9) & 1, w = (hw2 >>> 8) & 1, imm8 = hw2 & 0xFF;
  if (p && u && !w) { // LDRT (non privilégié) : traité comme un chargement normal
    return { exec(c) { put(c, Rd(c, (c.r[rn] + imm8) >>> 0)); } };
  }
  if (rt === 15 && size !== 4 && p && !u && !w) return { exec() {} }; // PLD imm8 négatif
  return {
    exec(c) {
      const base = c.r[rn];
      const off = u ? (base + imm8) >>> 0 : (base - imm8) >>> 0;
      const v = Rd(c, p ? off : base);
      if (w) c.r[rn] = off;
      put(c, v);
    },
  };
}

// ---- traitement de données, registre (décalages par registre, extensions, divers)
function decodeDPReg(hw1, hw2, ins, pc) {
  const op1 = (hw1 >>> 4) & 15, op2 = (hw2 >>> 4) & 15, rn = hw1 & 15, rd = (hw2 >>> 8) & 15, rm = hw2 & 15;
  if ((op1 & 8) === 0 && op2 === 0) { // LSL/LSR/ASR/ROR par registre
    const type = (op1 >>> 1) & 3, s = op1 & 1;
    return { exec(c) { const v = c.shiftC(c.r[rn], type, c.r[rm] & 0xFF, c.C); c.r[rd] = v; if (s) { c.setNZ(v); c.C = c.sc; } } };
  }
  if ((op1 & 8) === 0 && (op2 & 8) === 8) { // extensions avec rotation
    const rot = ((hw2 >>> 4) & 3) * 8;
    const add = rn !== 15;
    let f;
    switch (op1) {
      case 0: f = (v) => sext(v & 0xFFFF, 16); break;             // SXTAH/SXTH
      case 1: f = (v) => v & 0xFFFF; break;                       // UXTAH/UXTH
      case 2: f = null; break;                                    // SXTAB16
      case 3: f = null; break;                                    // UXTAB16
      case 4: f = (v) => sext(v & 0xFF, 8); break;                // SXTAB/SXTB
      case 5: f = (v) => v & 0xFF; break;                         // UXTAB/UXTB
    }
    if (op1 === 3) return { exec(c) { const v = ror(c.r[rm], rot); const lo = v & 0xFF, hi = (v >>> 16) & 0xFF; if (add) { const n = c.r[rn]; c.r[rd] = ((((n & 0xFFFF) + lo) & 0xFFFF) | ((((n >>> 16) + hi) & 0xFFFF) << 16)) >>> 0; } else c.r[rd] = (lo | (hi << 16)) >>> 0; } };
    if (op1 === 2) return { exec(c) { const v = ror(c.r[rm], rot); const lo = sext(v & 0xFF, 8), hi = sext((v >>> 16) & 0xFF, 8); if (add) { const n = c.r[rn]; c.r[rd] = ((((n & 0xFFFF) + lo) & 0xFFFF) | ((((n >>> 16) + hi) & 0xFFFF) << 16)) >>> 0; } else c.r[rd] = ((lo & 0xFFFF) | ((hi & 0xFFFF) << 16)) >>> 0; } };
    if (!f) return undef(ins, pc);
    if (add) return { exec(c) { c.r[rd] = (c.r[rn] + f(ror(c.r[rm], rot))) >>> 0; } };
    return { exec(c) { c.r[rd] = f(ror(c.r[rm], rot)) >>> 0; } };
  }
  if ((op1 & 8) === 8 && (op2 & 0xC) === 0) return decodeParallel(hw1, hw2, ins, pc, false);
  if ((op1 & 8) === 8 && (op2 & 0xC) === 4) return decodeParallel(hw1, hw2, ins, pc, true);
  if ((op1 & 0xC) === 8 && (op2 & 0xC) === 8) { // divers
    const o1 = op1 & 3, o2 = op2 & 3;
    if (o1 === 0) { // QADD, QDADD, QSUB, QDSUB
      const sat = (v, c) => { if (v > 0x7FFFFFFF) { c.Q = 1; return 0x7FFFFFFF; } if (v < -0x80000000) { c.Q = 1; return -0x80000000; } return v; };
      if (o2 === 0) return { exec(c) { c.r[rd] = sat((c.r[rm] | 0) + (c.r[rn] | 0), c) >>> 0; } };
      if (o2 === 1) return { exec(c) { const d = sat(2 * (c.r[rn] | 0), c); c.r[rd] = sat((c.r[rm] | 0) + d, c) >>> 0; } };
      if (o2 === 2) return { exec(c) { c.r[rd] = sat((c.r[rm] | 0) - (c.r[rn] | 0), c) >>> 0; } };
      if (o2 === 3) return { exec(c) { const d = sat(2 * (c.r[rn] | 0), c); c.r[rd] = sat((c.r[rm] | 0) - d, c) >>> 0; } };
    }
    if (o1 === 1) {
      if (o2 === 0) return { exec(c) { const v = c.r[rm]; c.r[rd] = ((v >>> 24) | ((v >>> 8) & 0xFF00) | ((v << 8) & 0xFF0000) | (v << 24)) >>> 0; } };
      if (o2 === 1) return { exec(c) { const v = c.r[rm]; c.r[rd] = (((v >>> 8) & 0x00FF00FF) | ((v << 8) & 0xFF00FF00)) >>> 0; } };
      if (o2 === 2) return { exec(c) { let v = c.r[rm], r = 0; for (let i = 0; i < 32; i++) { r = (r << 1) | (v & 1); v >>>= 1; } c.r[rd] = r >>> 0; } };
      if (o2 === 3) return { exec(c) { const v = c.r[rm]; c.r[rd] = sext(((v & 0xFF) << 8) | ((v >>> 8) & 0xFF), 16) >>> 0; } };
    }
    if (o1 === 2 && o2 === 0) return { exec(c) { const g = c.GE, n = c.r[rn], m = c.r[rm]; let r = 0; for (let i = 0; i < 4; i++) r |= ((g >> i) & 1 ? n : m) & (0xFF << (8 * i)); c.r[rd] = r >>> 0; } }; // SEL
    if (o1 === 3 && o2 === 0) return { exec(c) { c.r[rd] = Math.clz32(c.r[rm]); } }; // CLZ
  }
  return undef(ins, pc);
}

// Additions/soustractions parallèles (SIMD) : signées, non signées, saturées, divisées par 2
function decodeParallel(hw1, hw2, ins, pc, unsignedFamily) {
  const op1 = (hw1 >>> 4) & 7, op2 = (hw2 >>> 4) & 3, rn = hw1 & 15, rd = (hw2 >>> 8) & 15, rm = hw2 & 15;
  // op2 : 0 normal (positionne GE), 1 saturé (Q), 2 divisé par 2 (H)
  const kind = op2;
  const lanes8 = op1 === 0 || op1 === 4;
  const opname = ['ADD8', 'ADD16', 'ASX', 'SAX', 'SUB8', 'SUB16'];
  // index d'opération : 1=ADD16, 2=ASX, 0=ADD8, 6=SUB8? selon la table ARM : op1 000 ADD8, 001 ADD16, 010 ASX, 110 SAX, 101 SUB16, 100 SUB8
  const opmap = { 0: 'ADD8', 1: 'ADD16', 2: 'ASX', 6: 'SAX', 5: 'SUB16', 4: 'SUB8' };
  const o = opmap[op1];
  if (!o || kind === 3) return undef(ins, pc);
  const signed = !unsignedFamily;
  return {
    exec(c) {
      const n = c.r[rn], m = c.r[rm];
      let res = 0, ge = 0;
      const lane = (v, i, w) => { const x = (v >>> (i * w)) & ((1 << w) - 1); return signed ? sext(x, w) : x; };
      const store = (val, i, w, isAdd) => {
        let r = val;
        if (kind === 1) { const max = signed ? (1 << (w - 1)) - 1 : (1 << w) - 1, min = signed ? -(1 << (w - 1)) : 0; r = Math.max(min, Math.min(max, val)); }
        else if (kind === 2) r = val >> 1;
        else if (signed || !isAdd ? val >= 0 : val >= (1 << w)) ge |= (w === 8 ? 1 : 3) << (i * (w === 8 ? 1 : 2));
        res |= (r & ((1 << w) - 1)) << (i * w);
      };
      if (lanes8) {
        const add = o === 'ADD8';
        for (let i = 0; i < 4; i++) store(add ? lane(n, i, 8) + lane(m, i, 8) : lane(n, i, 8) - lane(m, i, 8), i, 8, add);
      } else if (o === 'ADD16' || o === 'SUB16') {
        const add = o === 'ADD16';
        for (let i = 0; i < 2; i++) store(add ? lane(n, i, 16) + lane(m, i, 16) : lane(n, i, 16) - lane(m, i, 16), i, 16, add);
      } else if (o === 'ASX') {
        store(lane(n, 0, 16) - lane(m, 1, 16), 0, 16, false); store(lane(n, 1, 16) + lane(m, 0, 16), 1, 16, true);
      } else {
        store(lane(n, 0, 16) + lane(m, 1, 16), 0, 16, true); store(lane(n, 1, 16) - lane(m, 0, 16), 1, 16, false);
      }
      c.r[rd] = res >>> 0;
      if (kind === 0) c.GE = ge & 15;
    },
  };
}

// ---- multiplications 32 bits et DSP
function decodeMul(hw1, hw2, ins, pc) {
  const op1 = (hw1 >>> 4) & 7, op2 = (hw2 >>> 4) & 3, rn = hw1 & 15, ra = (hw2 >>> 12) & 15, rd = (hw2 >>> 8) & 15, rm = hw2 & 15;
  const half = (v, top) => sext(top ? v >>> 16 : v & 0xFFFF, 16);
  switch (op1) {
    case 0:
      if (op2 === 0) {
        if (ra === 15) return { exec(c) { c.r[rd] = Math.imul(c.r[rn], c.r[rm]) >>> 0; } };              // MUL
        return { exec(c) { c.r[rd] = (Math.imul(c.r[rn], c.r[rm]) + c.r[ra]) >>> 0; } };                 // MLA
      }
      if (op2 === 1) return { exec(c) { c.r[rd] = (c.r[ra] - Math.imul(c.r[rn], c.r[rm])) >>> 0; } };    // MLS
      break;
    case 1: { // SMLAxy / SMULxy
      const nh = (hw2 >>> 5) & 1, mh = (hw2 >>> 4) & 1;
      if (ra === 15) return { exec(c) { c.r[rd] = Math.imul(half(c.r[rn], nh), half(c.r[rm], mh)) >>> 0; } };
      return { exec(c) { const p = half(c.r[rn], nh) * half(c.r[rm], mh) + (c.r[ra] | 0); if (p > 0x7FFFFFFF || p < -0x80000000) c.Q = 1; c.r[rd] = p >>> 0; } };
    }
    case 2: case 4: { // SMUAD/SMLAD (2), SMUSD/SMLSD (4)
      const x = (hw2 >>> 4) & 1, sub = op1 === 4;
      return {
        exec(c) {
          const n = c.r[rn], m = x ? ror(c.r[rm], 16) : c.r[rm];
          const p1 = half(n, 0) * half(m, 0), p2 = half(n, 1) * half(m, 1);
          let r = sub ? p1 - p2 : p1 + p2;
          if (ra !== 15) r += c.r[ra] | 0;
          if (r > 0x7FFFFFFF || r < -0x80000000) c.Q = 1;
          c.r[rd] = r >>> 0;
        },
      };
    }
    case 3: { // SMLAWy / SMULWy
      const mh = (hw2 >>> 4) & 1;
      return {
        exec(c) {
          const p = BigInt(c.r[rn] | 0) * BigInt(half(c.r[rm], mh));
          let r = Number(p >> 16n);
          if (ra !== 15) { r += c.r[ra] | 0; if (r > 0x7FFFFFFF || r < -0x80000000) c.Q = 1; }
          c.r[rd] = r >>> 0;
        },
      };
    }
    case 5: case 6: { // SMMLA/SMMUL (5), SMMLS (6)
      const round = (hw2 >>> 4) & 1;
      return {
        exec(c) {
          let p = BigInt(c.r[rn] | 0) * BigInt(c.r[rm] | 0);
          if (op1 === 5 && ra !== 15) p = (BigInt(c.r[ra] | 0) << 32n) + p;
          if (op1 === 6) p = (BigInt(c.r[ra] | 0) << 32n) - p;
          if (round) p += 0x80000000n;
          c.r[rd] = Number((p >> 32n) & 0xFFFFFFFFn) >>> 0;
        },
      };
    }
    case 7: // USAD8 / USADA8
      return {
        exec(c) {
          const n = c.r[rn], m = c.r[rm]; let s = 0;
          for (let i = 0; i < 4; i++) s += Math.abs(((n >>> (8 * i)) & 0xFF) - ((m >>> (8 * i)) & 0xFF));
          c.r[rd] = (s + (ra !== 15 ? c.r[ra] : 0)) >>> 0;
        },
      };
  }
  return undef(ins, pc);
}

// ---- multiplications longues et divisions
function decodeLongMul(hw1, hw2, ins, pc) {
  const op1 = (hw1 >>> 4) & 7, op2 = (hw2 >>> 4) & 15, rn = hw1 & 15, rdlo = (hw2 >>> 12) & 15, rdhi = (hw2 >>> 8) & 15, rm = hw2 & 15;
  const put64 = (c, v) => { c.r[rdlo] = Number(v & 0xFFFFFFFFn) >>> 0; c.r[rdhi] = Number((v >> 32n) & 0xFFFFFFFFn) >>> 0; };
  const get64 = (c) => (BigInt(c.r[rdhi]) << 32n) | BigInt(c.r[rdlo]);
  const rd = rdhi;
  switch (op1) {
    case 0: if (op2 === 0) return { exec(c) { put64(c, BigInt.asUintN(64, BigInt(c.r[rn] | 0) * BigInt(c.r[rm] | 0))); } }; break;       // SMULL
    case 1: if (op2 === 15) return { // SDIV
      exec(c) { const n = c.r[rn] | 0, m = c.r[rm] | 0; if (m === 0) { if (c.ccr & 0x10) throw new UndefinedInstruction('division par zéro'); c.r[rd] = 0; } else c.r[rd] = (n === -0x80000000 && m === -1) ? 0x80000000 : (Math.trunc(n / m) >>> 0); },
    }; break;
    case 2: if (op2 === 0) return { exec(c) { put64(c, BigInt(c.r[rn]) * BigInt(c.r[rm])); } }; break;                                    // UMULL
    case 3: if (op2 === 15) return { // UDIV
      exec(c) { const n = c.r[rn], m = c.r[rm]; if (m === 0) { if (c.ccr & 0x10) throw new UndefinedInstruction('division par zéro'); c.r[rd] = 0; } else c.r[rd] = Math.floor(n / m) >>> 0; },
    }; break;
    case 4:
      if (op2 === 0) return { exec(c) { put64(c, BigInt.asUintN(64, get64(c) + BigInt(c.r[rn] | 0) * BigInt(c.r[rm] | 0))); } };          // SMLAL
      if ((op2 & 0xC) === 8) { // SMLALxy
        const nh = (op2 >>> 1) & 1, mh = op2 & 1;
        return { exec(c) { const h = (v, t) => sext(t ? v >>> 16 : v & 0xFFFF, 16); put64(c, BigInt.asUintN(64, get64(c) + BigInt(h(c.r[rn], nh) * h(c.r[rm], mh)))); } };
      }
      if ((op2 & 0xE) === 0xC) { // SMLALD
        const x = op2 & 1;
        return { exec(c) { const h = (v, t) => sext(t ? v >>> 16 : v & 0xFFFF, 16); const m = x ? ror(c.r[rm], 16) : c.r[rm]; put64(c, BigInt.asUintN(64, get64(c) + BigInt(h(c.r[rn], 0) * h(m, 0) + h(c.r[rn], 1) * h(m, 1)))); } };
      }
      break;
    case 5:
      if ((op2 & 0xE) === 0xC) {
        const x = op2 & 1;
        return { exec(c) { const h = (v, t) => sext(t ? v >>> 16 : v & 0xFFFF, 16); const m = x ? ror(c.r[rm], 16) : c.r[rm]; put64(c, BigInt.asUintN(64, get64(c) + BigInt(h(c.r[rn], 0) * h(m, 0) - h(c.r[rn], 1) * h(m, 1)))); } };
      }
      break;
    case 6:
      if (op2 === 0) return { exec(c) { put64(c, BigInt.asUintN(64, get64(c) + BigInt(c.r[rn]) * BigInt(c.r[rm]))); } };                  // UMLAL
      if (op2 === 6) return { exec(c) { put64(c, BigInt(c.r[rn]) * BigInt(c.r[rm]) + BigInt(c.r[rdlo]) + BigInt(c.r[rdhi])); } };        // UMAAL
      break;
  }
  return undef(ins, pc);
}

// ============================================================================ FPU (FPv5 simple précision)
function vfpReg(v, d, sz) { return sz ? (d << 4) | v : (v << 1) | d; }

function decodeCoproc(hw1, hw2, ins, pc) {
  const coproc = (hw2 >>> 8) & 15;
  if ((coproc & 0xE) !== 0xA) return undef(ins, pc);
  const sz = coproc & 1;
  const top = hw1 >>> 8; // 0xEC/0xED/0xEE/0xFE…
  // VSEL, VMAXNM, VMINNM, VRINT{A,N,P,M}, VCVT{A,N,P,M} (espace 0xFE)
  if ((hw1 & 0xFF80) === 0xFE00 && (hw2 & 0x10) === 0) return decodeV8(hw1, hw2, ins, pc, sz, 'sel');
  if ((hw1 & 0xFFB0) === 0xFE80 && (hw2 & 0x10) === 0) return decodeV8(hw1, hw2, ins, pc, sz, 'maxmin');
  if ((hw1 & 0xFFBC) === 0xFEB8 && (hw2 & 0x50) === 0x40) return decodeV8(hw1, hw2, ins, pc, sz, 'rint');
  if ((hw1 & 0xFFBC) === 0xFEBC && (hw2 & 0x50) === 0x40) return decodeV8(hw1, hw2, ins, pc, sz, 'cvt');
  if ((hw1 & 0xEE00) === 0xEC00 && (hw1 & 0x1000) === 0) {
    // 64 bits entre cœur et extension (VMOV)
    if ((hw1 & 0xFFE0) === 0xEC40) {
      const op = (hw1 >>> 4) & 1, rt2 = hw1 & 15, rt = (hw2 >>> 12) & 15, m = (hw2 >>> 5) & 1, vm = hw2 & 15;
      if (sz) { // VMOV Dm <-> Rt, Rt2
        const s0 = ((m << 4) | vm) * 2;
        if (op) return { exec(c) { c.fpCheck(); c.r[rt] = c.su[s0]; c.r[rt2] = c.su[s0 + 1]; } };
        return { exec(c) { c.fpCheck(); c.su[s0] = c.r[rt]; c.su[s0 + 1] = c.r[rt2]; } };
      }
      const s0 = (vm << 1) | m;
      if (op) return { exec(c) { c.fpCheck(); c.r[rt] = c.su[s0]; c.r[rt2] = c.su[(s0 + 1) & 31]; } };
      return { exec(c) { c.fpCheck(); c.su[s0] = c.r[rt]; c.su[(s0 + 1) & 31] = c.r[rt2]; } };
    }
    return decodeVLdSt(hw1, hw2, ins, pc, sz);
  }
  if ((hw1 & 0xEF00) === 0xEE00) {
    if ((hw2 & 0x10) === 0) return decodeVDP(hw1, hw2, ins, pc, sz);
    // transferts 32 bits
    const l = (hw1 >>> 4) & 1, opA = (hw1 >>> 5) & 7, rt = (hw2 >>> 12) & 15;
    if (!sz) {
      if (opA === 0) { // VMOV Sn <-> Rt
        const sn = ((hw1 & 15) << 1) | ((hw2 >>> 7) & 1);
        if (l) return { exec(c) { c.fpCheck(); if (rt === 15) throw new UndefinedInstruction('VMOV vers PC'); c.r[rt] = c.su[sn]; } };
        return { exec(c) { c.fpCheck(); c.su[sn] = c.r[rt]; } };
      }
      if (opA === 7) { // VMSR / VMRS
        const reg = hw1 & 15;
        if (l) return {
          exec(c) {
            c.fpCheck();
            const v = reg === 1 ? c.fpscr : reg === 0 ? 0x41023040 /* FPSID */ : reg === 6 ? 0x11000011 : reg === 7 ? 0x10110021 : 0;
            if (rt === 15) { c.N = v >>> 31; c.Z = (v >>> 30) & 1; c.C = (v >>> 29) & 1; c.V = (v >>> 28) & 1; } else c.r[rt] = v >>> 0;
          },
        };
        return { exec(c) { c.fpCheck(); if (reg === 1) c.fpscr = c.r[rt] & 0xF7C0009F; } };
      }
    } else {
      // VMOV Dd[x] <-> Rt (32 bits)
      const d = (((hw2 >>> 7) & 1) << 4) | (hw1 & 15), x = (hw1 >>> 5) & 1;
      if ((opA & 2) === 0) {
        const s = d * 2 + x;
        if (l) return { exec(c) { c.fpCheck(); c.r[rt] = c.su[s]; } };
        return { exec(c) { c.fpCheck(); c.su[s] = c.r[rt]; } };
      }
    }
  }
  return undef(ins, pc);
}

function decodeVLdSt(hw1, hw2, ins, pc, sz) {
  const p = (hw1 >>> 8) & 1, u = (hw1 >>> 7) & 1, d = (hw1 >>> 6) & 1, w = (hw1 >>> 5) & 1, l = (hw1 >>> 4) & 1;
  const rn = hw1 & 15, vd = (hw2 >>> 12) & 15, imm8 = hw2 & 0xFF;
  if (p && !w) { // VLDR / VSTR
    const off = imm8 << 2;
    if (sz) {
      const s0 = ((d << 4) | vd) * 2;
      return {
        exec(c) {
          c.fpCheck();
          const base = rn === 15 ? ((pc + 4) & ~3) >>> 0 : c.r[rn];
          const a = u ? (base + off) >>> 0 : (base - off) >>> 0;
          if (l) { c.su[s0] = c.read32(a); c.su[s0 + 1] = c.read32((a + 4) >>> 0); }
          else { c.write32(a, c.su[s0]); c.write32((a + 4) >>> 0, c.su[s0 + 1]); }
        },
      };
    }
    const s = (vd << 1) | d;
    return {
      exec(c) {
        c.fpCheck();
        const base = rn === 15 ? ((pc + 4) & ~3) >>> 0 : c.r[rn];
        const a = u ? (base + off) >>> 0 : (base - off) >>> 0;
        if (l) c.su[s] = c.read32(a); else c.write32(a, c.su[s]);
      },
    };
  }
  // VLDM / VSTM (IA, DB), VPUSH / VPOP
  const nwords = sz ? (imm8 & ~1) : imm8;
  const first = sz ? ((d << 4) | vd) * 2 : (vd << 1) | d;
  if (!p && !u) return undef(ins, pc);
  return {
    exec(c) {
      c.fpCheck();
      const base = c.r[rn];
      let a = u ? base : (base - 4 * imm8) >>> 0;
      for (let i = 0; i < nwords; i++) {
        const s = (first + i) & 31;
        if (l) c.su[s] = c.read32(a); else c.write32(a, c.su[s]);
        a = (a + 4) >>> 0;
      }
      if (w) c.r[rn] = u ? (base + 4 * imm8) >>> 0 : (base - 4 * imm8) >>> 0;
    },
  };
}

function setFPFlags(c, a, b) {
  let nzcv;
  if (Number.isNaN(a) || Number.isNaN(b)) nzcv = 0x3;
  else if (a === b) nzcv = 0x6;
  else if (a < b) nzcv = 0x8;
  else nzcv = 0x2;
  c.fpscr = ((c.fpscr & 0x0FFFFFFF) | (nzcv << 28)) >>> 0;
}

function fpRound(c, x) { return c.fpscr & (1 << 24) && Math.abs(x) < 1.1754943508222875e-38 ? (x < 0 ? -0 : 0) : x; }

function roundMode(x, mode) {
  // 0 au plus proche (pair), 1 vers +inf, 2 vers -inf, 3 vers zéro, 4 au plus proche (éloigné de zéro)
  switch (mode) {
    case 0: { const f = Math.floor(x), d = x - f; if (d > 0.5) return f + 1; if (d < 0.5) return f; return f % 2 === 0 ? f : f + 1; }
    case 1: return Math.ceil(x);
    case 2: return Math.floor(x);
    case 3: return Math.trunc(x);
    default: return x < 0 ? -Math.round(-x) : Math.round(x);
  }
}
function fpToInt(x, signed, mode) {
  if (Number.isNaN(x)) return 0;
  let v = roundMode(x, mode);
  if (signed) { if (v > 2147483647) v = 2147483647; if (v < -2147483648) v = -2147483648; return v >>> 0; }
  if (v > 4294967295) v = 4294967295; if (v < 0) v = 0; return v >>> 0;
}

function decodeVDP(hw1, hw2, ins, pc, sz) {
  if (sz) return undef(ins, pc); // pas de double précision sur la F746 (FPv5-SP)
  const D = (hw1 >>> 6) & 1, vn = hw1 & 15, vd = (hw2 >>> 12) & 15, N = (hw2 >>> 7) & 1, op = (hw2 >>> 6) & 1, M = (hw2 >>> 5) & 1, vm = hw2 & 15;
  const sd = (vd << 1) | D, sn = (vn << 1) | N, sm = (vm << 1) | M;
  const opc1 = (((hw1 >>> 7) & 1) << 2) | ((hw1 >>> 4) & 3);
  const S = (c) => c.s;
  switch (opc1) {
    case 0: // VMLA / VMLS
      return op ? { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(s[sd] - fround(s[sn] * s[sm])); } }
        : { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(s[sd] + fround(s[sn] * s[sm])); } };
    case 1: // VNMLS (op=0) / VNMLA (op=1)
      return op ? { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(-s[sd] - fround(s[sn] * s[sm])); } }
        : { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(-s[sd] + fround(s[sn] * s[sm])); } };
    case 2: // VMUL / VNMUL
      return op ? { exec(c) { c.fpCheck(); const s = c.s; s[sd] = -fround(s[sn] * s[sm]); } }
        : { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(s[sn] * s[sm]); } };
    case 3: // VADD / VSUB
      return op ? { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(s[sn] - s[sm]); } }
        : { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(s[sn] + s[sm]); } };
    case 4: // VDIV
      if (!op) return { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(s[sn] / s[sm]); } };
      break;
    case 5: // VFNMS (op=0) / VFNMA (op=1) : fusionnés (calcul exact en double puis arrondi)
      return op ? { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(-s[sd] - s[sn] * s[sm]); } }
        : { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(-s[sd] + s[sn] * s[sm]); } };
    case 6: // VFMA / VFMS
      return op ? { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(s[sd] - s[sn] * s[sm]); } }
        : { exec(c) { c.fpCheck(); const s = c.s; s[sd] = fround(s[sd] + s[sn] * s[sm]); } };
    case 7: {
      const opc2 = hw1 & 15, opc3 = (hw2 >>> 6) & 3;
      if ((opc3 & 1) === 0) { // VMOV immédiat
        const imm8 = ((hw1 & 15) << 4) | (hw2 & 15);
        const sign = imm8 >>> 7, b = (imm8 >>> 6) & 1;
        const bitsv = ((sign << 31) | ((b ? 0x1F : 0x20) << 25) | ((imm8 & 0x3F) << 19)) >>> 0;
        return { exec(c) { c.fpCheck(); c.su[sd] = bitsv; } };
      }
      switch (opc2) {
        case 0:
          if (opc3 === 1) return { exec(c) { c.fpCheck(); c.su[sd] = c.su[sm]; } };                       // VMOV reg
          return { exec(c) { c.fpCheck(); c.su[sd] = c.su[sm] & 0x7FFFFFFF; } };                          // VABS
        case 1:
          if (opc3 === 1) return { exec(c) { c.fpCheck(); c.su[sd] = (c.su[sm] ^ 0x80000000) >>> 0; } };  // VNEG
          return { exec(c) { c.fpCheck(); c.s[sd] = fround(Math.sqrt(c.s[sm])); } };                      // VSQRT
        case 2: case 3: { // VCVTB/VCVTT demi-précision
          const t = (hw2 >>> 7) & 1, toHalf = opc2 & 1;
          if (toHalf) return { exec(c) { c.fpCheck(); const h = floatToHalf(c.s[sm]); c.su[sd] = t ? ((c.su[sd] & 0xFFFF) | (h << 16)) >>> 0 : ((c.su[sd] & 0xFFFF0000) | h) >>> 0; } };
          return { exec(c) { c.fpCheck(); const h = t ? c.su[sm] >>> 16 : c.su[sm] & 0xFFFF; c.s[sd] = halfToFloat(h); } };
        }
        case 4: return { exec(c) { c.fpCheck(); setFPFlags(c, c.s[sd], c.s[sm]); } };                    // VCMP(E)
        case 5: return { exec(c) { c.fpCheck(); setFPFlags(c, c.s[sd], 0); } };                          // VCMP(E) #0
        case 6: { // VRINTR (op=0) / VRINTZ (op=1)
          const z = (hw2 >>> 7) & 1;
          return { exec(c) { c.fpCheck(); const x = c.s[sm]; c.s[sd] = Number.isFinite(x) ? fround(roundMode(x, z ? 3 : [0, 1, 2, 3][(c.fpscr >>> 22) & 3])) : x; } };
        }
        case 7: { // VRINTX (op=0)
          if (((hw2 >>> 7) & 1) === 0) return { exec(c) { c.fpCheck(); const x = c.s[sm]; c.s[sd] = Number.isFinite(x) ? fround(roundMode(x, [0, 1, 2, 3][(c.fpscr >>> 22) & 3])) : x; } };
          break; // VCVT double/simple : pas de double précision
        }
        case 8: { // VCVT.F32.{S32,U32}
          const signed = (hw2 >>> 7) & 1;
          if (signed) return { exec(c) { c.fpCheck(); c.s[sd] = fround(c.su[sm] | 0); } };
          return { exec(c) { c.fpCheck(); c.s[sd] = fround(c.su[sm] >>> 0); } };
        }
        case 10: case 11: case 14: case 15: { // VCVT virgule fixe
          const toFixed = (opc2 & 4) !== 0, unsigned = opc2 & 1, sx = (hw2 >>> 7) & 1;
          const imm4 = hw2 & 15, i = (hw2 >>> 5) & 1;
          const size = sx ? 32 : 16;
          const fracBits = size - ((imm4 << 1) | i);
          const scale = 2 ** fracBits;
          if (toFixed) return {
            exec(c) {
              c.fpCheck();
              const x = c.s[sd] * scale;
              let v = Number.isNaN(x) ? 0 : Math.trunc(x);
              if (size === 16) { const max = unsigned ? 65535 : 32767, min = unsigned ? 0 : -32768; v = Math.max(min, Math.min(max, v)); c.su[sd] = unsigned ? v : (v & 0xFFFF) | (v < 0 ? 0xFFFF0000 : 0); }
              else c.su[sd] = fpToInt(x, !unsigned, 3);
            },
          };
          return {
            exec(c) {
              c.fpCheck();
              let v = c.su[sd];
              if (size === 16) v = unsigned ? v & 0xFFFF : sext(v & 0xFFFF, 16); else v = unsigned ? v >>> 0 : v | 0;
              c.s[sd] = fround(v / scale);
            },
          };
        }
        case 12: case 13: { // VCVT(R).{U32,S32}.F32
          const signed = opc2 & 1, rz = (hw2 >>> 7) & 1;
          return { exec(c) { c.fpCheck(); c.su[sd] = fpToInt(c.s[sm], signed === 1, rz ? 3 : [0, 1, 2, 3][(c.fpscr >>> 22) & 3]); } };
        }
      }
    }
  }
  return undef(ins, pc);
}

function decodeV8(hw1, hw2, ins, pc, sz, kind) {
  if (sz) return undef(ins, pc);
  const D = (hw1 >>> 6) & 1, vn = hw1 & 15, vd = (hw2 >>> 12) & 15, N = (hw2 >>> 7) & 1, op = (hw2 >>> 6) & 1, M = (hw2 >>> 5) & 1, vm = hw2 & 15;
  const sd = (vd << 1) | D, sn = (vn << 1) | N, sm = (vm << 1) | M;
  if (kind === 'sel') {
    const cc = (hw1 >>> 4) & 3;
    const cond = [0, 6, 10, 12][cc]; // EQ, VS, GE, GT
    return { exec(c) { c.fpCheck(); c.su[sd] = c.condPassed(cond) ? c.su[sn] : c.su[sm]; } };
  }
  if (kind === 'maxmin') {
    return {
      exec(c) {
        c.fpCheck();
        const a = c.s[sn], b = c.s[sm];
        let r;
        if (Number.isNaN(a)) r = b; else if (Number.isNaN(b)) r = a;
        else r = op ? Math.min(a, b) : Math.max(a, b);
        c.s[sd] = r;
      },
    };
  }
  const rm = (hw1 & 3) === 0 ? 4 : (hw1 & 3) === 1 ? 0 : (hw1 & 3) === 2 ? 1 : 2; // A, N, P, M
  const rmBits = (hw2 >>> 16 === 0) ? 0 : 0;
  const mode = [4, 0, 1, 2][(hw1 >>> 0) & 3];
  if (kind === 'rint') {
    const md = [4, 0, 1, 2][(hw2 >>> 16) & 3];
    const rmode = [4, 0, 1, 2][((hw1 & 3))];
    const m = [4, 0, 1, 2][(hw1 & 3)];
    // RM est dans hw1[1:0] pour l'encodage T1 (bits 17:16 de l'instruction)
    return { exec(c) { c.fpCheck(); const x = c.s[sm]; c.s[sd] = Number.isFinite(x) ? fround(roundMode(x, m)) : x; } };
  }
  const m = [4, 0, 1, 2][(hw1 & 3)];
  const signed = op;
  return { exec(c) { c.fpCheck(); c.su[sd] = fpToInt(c.s[sm], signed === 1, m); } };
}

function floatToHalf(x) {
  f32[0] = x; const b = u32[0];
  const sign = (b >>> 16) & 0x8000; let e = ((b >>> 23) & 0xFF) - 127 + 15; let m = b & 0x7FFFFF;
  if (((b >>> 23) & 0xFF) === 0xFF) return sign | 0x7C00 | (m ? 0x200 : 0);
  if (e >= 31) return sign | 0x7C00;
  if (e <= 0) { if (e < -10) return sign; m |= 0x800000; const sh = 14 - e; return sign | ((m + (1 << (sh - 1))) >> sh); }
  return sign | (e << 10) | ((m + 0x1000) >> 13);
}
function halfToFloat(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >>> 10) & 31, m = h & 0x3FF;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

export { hex, EXC_HARDFAULT, EXC_SYSTICK, EXC_PENDSV, EXC_SVCALL };
