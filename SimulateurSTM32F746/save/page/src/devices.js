// Composants I2C simulés : dalle tactile FT5336 (sur la carte), et capteurs externes.

// Périphérique I2C à registres 8 bits : le premier octet écrit est l'adresse de registre,
// les suivants sont écrits à partir de cette adresse ; les lectures s'auto-incrémentent.
export class RegDevice {
  constructor(size = 256) { this.regs = new Uint8Array(size); this.ptr = 0; this.first = true; this.size = size; }
  start(read) { if (!read) this.first = true; }
  write(b) {
    if (this.first) { this.ptr = b; this.first = false; return true; }
    this.writeReg(this.ptr, b); this.ptr = (this.ptr + 1) % this.size; return true;
  }
  read() { const v = this.readReg(this.ptr); this.ptr = (this.ptr + 1) % this.size; return v; }
  stop() {}
  readReg(r) { return this.regs[r]; }
  writeReg(r, v) { this.regs[r] = v; }
}

// Contrôleur tactile capacitif FT5336 (adresse 0x38), câblé sur I2C3 de la carte.
// Registre « X » = ordonnée de l'écran, « Y » = abscisse : le BSP ST permute les axes.
export class FT5336 extends RegDevice {
  constructor(board) {
    super();
    this.board = board;
    this.touch = null;
    this.regs[0xA8] = 0x51;  // identifiant
    this.regs[0xA6] = 0x10;  // version firmware
    this.regs[0xA3] = 0x14;
    this.regs[0xA4] = 0x00;
  }
  setTouch(x, y) {
    this.touch = x === null ? null : { x: Math.max(0, Math.min(479, Math.round(x))), y: Math.max(0, Math.min(271, Math.round(y))) };
    // INT (PI13), actif à l'état bas pendant le contact
    this.board.gpio[8].setExternal(13, this.touch ? 0 : 1);
  }
  readReg(r) {
    const t = this.touch;
    switch (r) {
      case 0x00: return 0;
      case 0x01: return 0;
      case 0x02: return t ? 1 : 0;
      case 0x03: return t ? (0x80 | ((t.y >> 8) & 0x0F)) : 0xFF;
      case 0x04: return t ? (t.y & 0xFF) : 0xFF;
      case 0x05: return t ? ((t.x >> 8) & 0x0F) : 0xFF;
      case 0x06: return t ? (t.x & 0xFF) : 0xFF;
      case 0x07: return t ? 0x20 : 0;
      case 0x08: return t ? 0x10 : 0;
    }
    if (r >= 0x09 && r <= 0x3E) return 0xFF;
    return this.regs[r];
  }
}

// ============================================================================ scène du drone
// Grandeurs « vraies » en fonction du temps simulé : hauteur du capteur au-dessus du sol,
// inclinaisons, accélérations. Partagée par le VL53L5CX et la centrale inertielle.
export class DroneScene {
  constructor() {
    this.mode = 'fixe';        // 'fixe' | 'descente' | 'oscillation'
    this.h0 = 1.0;             // hauteur (m) en mode fixe, ou de départ
    this.vDesc = 0.4;          // vitesse de descente (m/s)
    this.amp = 0.3;            // amplitude d'oscillation (m)
    this.freq = 0.5;           // fréquence d'oscillation (Hz)
    this.roll = 0;             // roulis (°) : rotation autour de l'axe x du capteur
    this.pitch = 0;            // tangage (°)
    this.wobble = 0;           // oscillation d'inclinaison (°), à 1,3 Hz
    this.t0 = 0;               // instant de départ du profil
    this.tofNoise = 1;         // facteur de bruit du VL53L5CX (1 = typique)
    this.imuNoise = 1;         // facteur de bruit de la centrale inertielle
    this.accBias = [0, 0, 0];  // biais de l'accéléromètre (m/s²)
    this.radial = false;       // distances radiales (sinon projetées sur l'axe du capteur)
    this.obstacle = null;      // { h: hauteur (m), x0, x1 } bande au sol (m, axe x)
    this.reflect = 50;         // réflectance du sol (%)
  }
  restart(t) { this.t0 = t; }
  // hauteur, vitesse et accélération verticales à l'instant t
  vertical(t) {
    const u = Math.max(0, t - this.t0);
    if (this.mode === 'descente') {
      // départ en douceur (1 s), vitesse constante, arrêt au sol (h = 0,02 m)
      const v = this.vDesc, ta = 0.5;
      const hEnd = 0.02;
      const dist = Math.max(0, this.h0 - hEnd);
      const tCruise = Math.max(0, (dist - v * ta) / v);
      if (u < ta) return { h: this.h0 - 0.5 * (v / ta) * u * u, v: -(v / ta) * u, a: -v / ta };
      const h1 = this.h0 - 0.5 * v * ta;
      if (u < ta + tCruise) return { h: h1 - v * (u - ta), v: -v, a: 0 };
      const h2 = h1 - v * tCruise, u2 = u - ta - tCruise;
      if (u2 < ta) return { h: h2 - v * u2 + 0.5 * (v / ta) * u2 * u2, v: -v + (v / ta) * u2, a: v / ta };
      return { h: Math.max(hEnd, h2 - 0.5 * v * ta), v: 0, a: 0 };
    }
    if (this.mode === 'oscillation') {
      const w = 2 * Math.PI * this.freq;
      return { h: this.h0 + this.amp * Math.sin(w * u), v: this.amp * w * Math.cos(w * u), a: -this.amp * w * w * Math.sin(w * u) };
    }
    return { h: this.h0, v: 0, a: 0 };
  }
  attitude(t) {
    const w = 2 * Math.PI * 1.3, u = t - this.t0;
    const d = this.wobble * Math.sin(w * u), dd = this.wobble * w * Math.cos(w * u);
    return { roll: this.roll + d, pitch: this.pitch + 0.6 * d, rollRate: dd, pitchRate: 0.6 * dd };
  }
  state(t) { return { ...this.vertical(t), ...this.attitude(t) }; }
}

// Rotation : repère capteur -> monde (roulis autour de x, puis tangage autour de y)
function rotMatrix(rollDeg, pitchDeg) {
  const r = rollDeg * Math.PI / 180, p = pitchDeg * Math.PI / 180;
  const cr = Math.cos(r), sr = Math.sin(r), cp = Math.cos(p), sp = Math.sin(p);
  // R = Ry(p) * Rx(r)
  return [
    [cp, sp * sr, sp * cr],
    [0, cr, -sr],
    [-sp, cp * sr, cp * cr],
  ];
}
// Ajoute le lacet (rotation autour de l'axe vertical z du monde) : R3 = Rz(lacet)·R(roulis,tangage).
// Avec lacet = 0 on retrouve rotMatrix. La 3e colonne (gravité) reste indépendante du lacet.
function rotMatrix3(rollDeg, pitchDeg, yawDeg) {
  const M = rotMatrix(rollDeg, pitchDeg);
  const y = (yawDeg || 0) * Math.PI / 180, cy = Math.cos(y), sy = Math.sin(y);
  return [
    [cy * M[0][0] - sy * M[1][0], cy * M[0][1] - sy * M[1][1], cy * M[0][2] - sy * M[1][2]],
    [sy * M[0][0] + cy * M[1][0], sy * M[0][1] + cy * M[1][1], sy * M[0][2] + cy * M[1][2]],
    M[2],
  ];
}
function gauss() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

// ============================================================================ VL53L5CX
// Émule le protocole du pilote ST « ULD » (v1.x et v2.0) : pages (0x7FFF), démarrage,
// téléchargement du firmware, interface de commande (0x2C00-0x2FFF), DCI, flux de mesures.
const SWAP4 = (src) => { const o = new Uint8Array(src.length); for (let i = 0; i + 3 < src.length; i += 4) { o[i] = src[i + 3]; o[i + 1] = src[i + 2]; o[i + 2] = src[i + 1]; o[i + 3] = src[i]; } return o; };

export class VL53L5CX {
  constructor(board, scene) {
    this.board = board; this.scene = scene;
    this.addr7 = 0x29;
    this.powered = true;
    this.reset();
    this.log = [];
  }
  reset() {
    this.page = 0;
    this.p0 = new Uint8Array(0x8000);
    this.p0[0] = 0xF0; this.p0[1] = 0x02;
    this.power = 0x04;
    this.booted = false;
    this.mcuJustReset = 0;
    this.mcuStopped = false;
    this.ui = new Uint8Array(0x400);   // 0x2C00..0x2FFF
    this.ui.set([0x02, 0x03, 0x00, 0x00], 0);
    this.dci = new Map();
    const def = (idx, bytes) => this.dci.set(idx, Uint8Array.from(bytes));
    def(0x5450, [4, 4, 0, 0, 8, 8, 0, 0]);                    // ZONE_CONFIG : 4x4
    def(0x5458, [0, 1, 0, 0]);                                  // FREQ_HZ : 1 Hz
    def(0x545C, [0x20, 0x4E, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // INT_TIME : 20 ms
    def(0xAD30, [0, 1, 0, 3, 0, 0, 0, 0]);                      // RANGING_MODE : continu
    def(0xAE64, [2, 0, 0, 0]);                                  // TARGET_ORDER : plus forte
    const sh = new Uint8Array(16); sh[0xD] = 12; this.dci.set(0xAED8, sh); // SHARPENER : 5 %
    this.ranging = false; this.startTime = 0; this.frameIdx = -1;
    this.outList = null; this.outEnable = null; this.dataSize = 0;
    this.ptr = 0; this.nAddr = 0; this.writing = false;
    this.fwBytes = 0;
    this.cmdLow = 0x3000;
  }
  present() { return this.powered; }
  // ---- I2C
  start(read) { if (!read) { this.nAddr = 0; this.writing = true; } else this.writing = false; }
  write(b) {
    if (this.nAddr < 2) { this.ptr = this.nAddr === 0 ? (b << 8) : (this.ptr | b); this.nAddr++; return true; }
    this.writeByte(this.ptr, b); this.ptr = (this.ptr + 1) & 0xFFFF; return true;
  }
  read() { const v = this.readByte(this.ptr); this.ptr = (this.ptr + 1) & 0xFFFF; return v; }
  stop() {}
  // ---- registres
  writeByte(a, v) {
    if (a === 0x7FFF) { this.page = v; return; }
    const pg = this.page;
    if (pg === 0) {
      this.p0[a] = v;
      if (a === 0x000A && v === 0x01) this.booted = true;           // fin de la séquence de redémarrage
      if (a === 0x0009) this.power = v;
      if (a === 0x000B && v === 0x01) this.mcuJustReset = 1;       // MCU relâché
      if (a === 0x0014) this.mcuStopped = v === 0x01;
      return;
    }
    if (pg === 9 || pg === 10 || pg === 11) { this.fwBytes++; return; } // téléchargement du firmware
    if (pg === 2 && a >= 0x2C00 && a <= 0x2FFF) {
      this.ui[a - 0x2C00] = v;
      if (this.cmdLow === undefined || a < this.cmdLow) this.cmdLow = a;
      if (a === 0x2FFF) this.command();
      return;
    }
  }
  readByte(a) {
    if (a === 0x7FFF) return this.page;
    const pg = this.page;
    if (pg === 0) {
      if (a === 0x06) {
        if (this.mcuStopped) return 0x81;
        if (this.mcuJustReset === 1) { this.mcuJustReset = 2; return 0x00; }
        if (!this.booted) return 0x00;
        return this.power === 0x02 ? 0x00 : 0x01;
      }
      if (a === 0x07) return this.mcuStopped ? 0x84 : 0x00;
      if (a === 0x09) return this.power === 0x05 ? 0x04 : this.power;
      return this.p0[a];
    }
    if (pg === 1) { if (a === 0x21) return 0x10; return 0; }
    if (pg === 2) {
      if (a >= 0x2C00 && a <= 0x2FFF) return this.ui[a - 0x2C00];
      if (a < 0x2C00) return this.frameByte(a);
    }
    return 0;
  }
  // ---- interface de commande (déclenchée par l'écriture de l'octet 0x2FFF)
  // La commande occupe les octets écrits depuis l'adresse la plus basse (cmdLow) jusqu'à 0x2FFF ;
  // elle se termine par un pied de 8 octets [0,0,0,0x0F, type, …].
  command() {
    const ui = this.ui, end = 0x400;
    const low = Math.max(4, (this.cmdLow ?? 0x2FFC) - 0x2C00);
    this.cmdLow = 0x3000;
    const len = end - low;
    const f = ui.subarray(end - 8, end);
    if (len === 4 && ui[end - 4] === 0x00 && ui[end - 3] === 0x03 && ui[end - 2] === 0x00 && ui[end - 1] === 0x00) {
      this.startRanging();
    } else if (f[3] === 0x0F && f[4] === 0x00 && f[5] === 0x02 && f[7] === 0x08 && len === 12) {   // lecture DCI
      const c = ui.subarray(end - 12, end);
      const idx = (c[0] << 8) | c[1], size = (c[2] << 4) | (c[3] >> 4);
      const logical = new Uint8Array(size + 12);
      logical.set(this.dciGet(idx, size), 4);
      const dev = SWAP4(logical);
      this.ui.set(dev.subarray(0, Math.min(dev.length, 0x3F0)), 4);
    } else if (f[3] === 0x0F && f[4] === 0x05) {                                                  // écriture DCI (un ou plusieurs blocs)
      let p = low;
      while (p + 4 <= end - 8) {
        const idx = (ui[p] << 8) | ui[p + 1], size = (ui[p + 2] << 4) | (ui[p + 3] >> 4);
        if (p + 4 + size > end - 8) break;
        this.dciSet(idx, SWAP4(ui.slice(p + 4, p + 4 + size)));
        p += 4 + size;
      }
    } else if (f[3] === 0x0F && f[4] === 0x02) {                                                  // lecture NVM
      this.ui.fill(0, 4, 4 + 492);
    }
    // le reste (offset, diaphonie) est simplement acquitté
    this.ui[0] = 0x02; this.ui[1] = 0x03; this.ui[2] = 0x00; this.ui[3] = 0x00;
  }
  dciGet(idx, size) {
    const out = new Uint8Array(size);
    const v = this.dci.get(idx);
    if (v) out.set(v.subarray(0, Math.min(size, v.length)));
    if (idx === 0x5440 && size >= 10) { out[8] = this.dataSize & 0xFF; out[9] = (this.dataSize >> 8) & 0xFF; }
    return out;
  }
  dciSet(idx, data) {
    const old = this.dci.get(idx);
    const v = new Uint8Array(Math.max(data.length, old ? old.length : 0));
    if (old) v.set(old); v.set(data);
    this.dci.set(idx, v);
    const dv = new DataView(v.buffer);
    // indices DCI des sorties : ULD 1.x (0xCD60/68/78) et ULD 2.x (0xD968/70/80)
    if (idx === 0xCD78 || idx === 0xD980) { this.outList = []; for (let i = 0; i + 4 <= v.length; i += 4) this.outList.push(dv.getUint32(i, true)); }
    if (idx === 0xCD68 || idx === 0xD970) { this.outEnable = []; for (let i = 0; i + 4 <= v.length; i += 4) this.outEnable.push(dv.getUint32(i, true)); }
    if (idx === 0xCD60 || idx === 0xD968) this.dataSize = dv.getUint32(0, true);
  }
  get resolution() { const z = this.dci.get(0x5450); return z ? z[0] * z[1] : 16; }
  get frequency() { const f = this.dci.get(0x5458); return Math.max(1, Math.min(60, f ? f[1] : 1)); }
  startRanging() {
    this.ranging = true; this.startTime = this.board.time; this.frameIdx = -1; this.frame = null;
    this.board.notice?.(`VL53L5CX : mesures démarrées (${Math.sqrt(this.resolution)}x${Math.sqrt(this.resolution)}, ${this.frequency} Hz)`);
  }
  // ---- flux de mesures (page 2, adresses 0x0000…)
  currentFrameIndex() {
    if (!this.ranging || this.mcuStopped) return -1;
    return Math.floor((this.board.time - this.startTime) * this.frequency);
  }
  frameByte(a) {
    const k = this.currentFrameIndex();
    if (k < 0) return a === 0 ? 255 : 0;
    // une lecture qui commence à l'adresse 0 fige la trame courante
    if (a === 0 || !this.frame) { if (k !== this.frameIdx || !this.frame) { this.frameIdx = k; this.frame = this.buildFrame(k); } }
    return a < this.frame.length ? this.frame[a] : 0;
  }
  // distances par zone (mm) à partir de la scène
  zones(t) {
    const res = this.resolution, n = Math.round(Math.sqrt(res));
    const st = this.scene.state(t);
    const R = rotMatrix(st.roll, st.pitch);
    const pitchStep = 45 / n;
    const out = [];
    for (let z = 0; z < res; z++) {
      const r = Math.floor(z / n), c = z % n;
      // zone 0 (coin bas-gauche de la matrice SPAD) voit le coin haut-droit de la scène (UM2884)
      const ax = ((n - 1) / 2 - c) * pitchStep * Math.PI / 180;
      const ay = ((n - 1) / 2 - r) * pitchStep * Math.PI / 180;
      let d = [Math.tan(ax), Math.tan(ay), 1];
      const L = Math.hypot(d[0], d[1], d[2]); d = d.map((x) => x / L);
      // direction dans le monde (z vers le bas = vers le sol)
      const w = [R[0][0] * d[0] + R[0][1] * d[1] + R[0][2] * d[2], R[1][0] * d[0] + R[1][1] * d[1] + R[1][2] * d[2], R[2][0] * d[0] + R[2][1] * d[1] + R[2][2] * d[2]];
      let ground = st.h;
      let dist = w[2] > 1e-3 ? ground / w[2] : Infinity;
      const ob = this.scene.obstacle;
      if (ob && isFinite(dist)) {
        const hitX = w[0] * dist;
        const dTop = w[2] > 1e-3 ? (st.h - ob.h) / w[2] : Infinity;
        const xTop = w[0] * dTop;
        if (dTop > 0 && xTop >= ob.x0 && xTop <= ob.x1) dist = dTop;
        else if (hitX >= ob.x0 && hitX <= ob.x1 && ob.h > 0) dist = dTop > 0 ? dTop : dist;
      }
      let mm = dist * 1000;
      if (!this.scene.radial) mm *= d[2];           // projection sur l'axe optique
      out.push(mm);
    }
    return out;
  }
  buildFrame(k) {
    const res = this.resolution, nbT = this.targetsPerZone();
    const t = this.startTime + (k + 0.5) / this.frequency;
    const truth = this.zones(t);
    const N = this.dataSize || 0;
    const L = new Uint8Array(Math.max(N, 64));
    const dv = new DataView(L.buffer);
    const sc = k % 255;
    const id = (k * 7 + 1) & 0xFFFF;
    L[0] = 0x10; L[1] = 0x05; L[2] = 0x05; L[3] = sc;      // après permutation : [sc, 5, 5, 0x10]
    L[8] = id >> 8; L[9] = id & 0xFF;
    let i = 16;
    const list = this.outList || [];
    const en = this.outEnable || [0xFFFFFFFF];
    const noise = this.scene.tofNoise;
    for (let j = 1; j < list.length; j++) {
      const bh = list[j];
      if (!bh || !((en[j >> 5] >>> (j & 31)) & 1)) continue;
      const type = bh & 0xF, size = (bh >>> 4) & 0xFFF;
      const msize = type > 1 && type < 0xD ? type * size : size;
      if (i + 4 + msize > L.length - 12) break;
      dv.setUint32(i, bh >>> 0, true);
      const p = i + 4;
      for (let z = 0; z < res; z++) {
        const d = truth[z];
        const valid = isFinite(d) && d > 15 && d < 4000;
        const sigma = (1.5 + 0.0025 * d) * noise;
        for (let tt = 0; tt < nbT; tt++) {
          const e = z * nbT + tt;
          const first = tt === 0 && valid;
          switch (j) {
            case 1: if (z === 0 && tt === 0) L[p + 8] = 28; break;                                   // métadonnées : température
            case 3: if (tt === 0 && z * 4 + 4 <= msize) dv.setUint32(p + z * 4, 2 * 2048, true); break; // ambiant
            case 4: if (tt === 0 && z * 4 + 4 <= msize) dv.setUint32(p + z * 4, 8000, true); break;     // SPAD actifs
            case 5: if (tt === 0 && z < msize) L[p + z] = valid ? 1 : 0; break;                        // nb cibles
            case 6: if (e * 4 + 4 <= msize) dv.setUint32(p + e * 4, first ? Math.round(2048 * Math.min(2000, 2e5 * this.scene.reflect / 50 / Math.max(50, d) ** 1.0)) : 0, true); break;
            case 7: if (e * 2 + 2 <= msize) dv.setUint16(p + e * 2, first ? Math.round(sigma * 128) : 0, true); break;
            case 8: if (e * 2 + 2 <= msize) dv.setInt16(p + e * 2, first ? Math.round((d + sigma * gauss()) * 4) : 0, true); break;
            case 9: if (e < msize) L[p + e] = first ? this.scene.reflect * 2 : 0; break;
            case 10: if (e < msize) L[p + e] = first ? (Math.random() < 0.02 * noise ? 6 : 5) : 255; break;
          }
        }
      }
      i = p + msize;
    }
    if (N >= 8) { L[N - 4] = id >> 8; L[N - 3] = id & 0xFF; }
    return SWAP4(L.subarray(0, N || L.length));
  }
  targetsPerZone() {
    // déduit de la taille du bloc « distance » (2 octets par cible et par zone)
    const list = this.outList; if (!list || !list[8]) return 1;
    const size = (list[8] >>> 4) & 0xFFF;
    return Math.max(1, Math.round(size / this.resolution));
  }
}

// ============================================================================ centrales inertielles
function imuReadings(scene, t, noise) {
  const st = scene.state(t);
  const R = rotMatrix3(st.roll, st.pitch, st.yaw || 0);
  // force spécifique = (accél. linéaire + gravité) exprimée dans le repère capteur = R·f_monde.
  const fWorld = [st.ax || 0, st.ay || 0, st.a + 9.81];
  const fs = [0, 1, 2].map((i) => R[i][0] * fWorld[0] + R[i][1] * fWorld[1] + R[i][2] * fWorld[2]);
  const sa = 0.03 * noise, sg = 0.2 * noise;
  const acc = [fs[0] + scene.accBias[0] + sa * gauss(), fs[1] + scene.accBias[1] + sa * gauss(), fs[2] + scene.accBias[2] + sa * gauss()];
  const gyr = [st.rollRate + sg * gauss(), st.pitchRate + sg * gauss(), (st.yawRate || 0) + sg * gauss()];
  return { acc, gyr, temp: 27 + 0.2 * gauss() * noise };
}

// LSM6DSO (ST), adresse 0x6A (SA0 = 0) ou 0x6B
export class LSM6DSO extends RegDevice {
  constructor(board, scene) {
    super(128); this.board = board; this.scene = scene; this.addr7 = 0x6A; this.powered = true;
    this.resetRegs();
  }
  present() { return this.powered; }
  resetRegs() { this.regs.fill(0); this.regs[0x0F] = 0x6C; this.regs[0x12] = 0x04; this.lastXL = -1; this.lastG = -1; this.latched = null; }
  odr(code) { return [0, 12.5, 26, 52, 104, 208, 416, 833, 1666, 3332, 6667, 1.6][code] || 0; }
  sample(kind) {
    const code = this.regs[kind === 'xl' ? 0x10 : 0x11] >> 4;
    const f = this.odr(code); if (!f) return -1;
    return Math.floor(this.board.time * f);
  }
  writeReg(r, v) {
    if (r === 0x12 && (v & 1)) { this.resetRegs(); return; }
    this.regs[r] = v;
  }
  data() {
    // une seule « photographie » par échantillon, pour que poids forts et faibles soient cohérents (BDU)
    const k = this.sample('xl') + ':' + this.sample('g');
    if (this.latched && this.latched.k === k) return this.latched;
    const m = imuReadings(this.scene, this.board.time, this.scene.imuNoise);
    const fsXL = [2, 16, 4, 8][(this.regs[0x10] >> 2) & 3];
    const c2 = this.regs[0x11];
    const fsG = (c2 & 2) ? 125 : [250, 500, 1000, 2000][(c2 >> 2) & 3];
    const sensA = { 2: 0.061, 4: 0.122, 8: 0.244, 16: 0.488 }[fsXL] * 1e-3 * 9.80665;  // m/s² par LSB
    const sensG = { 125: 4.375, 250: 8.75, 500: 17.5, 1000: 35, 2000: 70 }[fsG] * 1e-3;  // °/s par LSB
    const clamp = (x) => Math.max(-32768, Math.min(32767, Math.round(x)));
    const xlOn = this.regs[0x10] >> 4, gOn = c2 >> 4;
    this.latched = {
      k,
      a: xlOn ? m.acc.map((x) => clamp(x / sensA)) : [0, 0, 0],
      g: gOn ? m.gyr.map((x) => clamp(x / sensG)) : [0, 0, 0],
      t: clamp((m.temp - 25) * 256),
    };
    return this.latched;
  }
  readReg(r) {
    if (r === 0x1E) { // STATUS_REG
      let s = 0;
      const kx = this.sample('xl'), kg = this.sample('g');
      if (kx >= 0 && kx !== this.lastXL) s |= 1;
      if (kg >= 0 && kg !== this.lastG) s |= 2;
      if (kx >= 0 || kg >= 0) s |= 4;
      return s;
    }
    if (r >= 0x20 && r <= 0x2D) {
      const d = this.data();
      if (r >= 0x28) this.lastXL = this.sample('xl'); else if (r >= 0x22) this.lastG = this.sample('g');
      const word = r < 0x22 ? d.t : r < 0x28 ? d.g[(r - 0x22) >> 1] : d.a[(r - 0x28) >> 1];
      return (r & 1) ? (word >> 8) & 0xFF : word & 0xFF;
    }
    return this.regs[r];
  }
  // auto-incrément seulement si IF_INC (CTRL3_C bit 2)
  read() { const v = this.readReg(this.ptr); if (this.regs[0x12] & 4) this.ptr = (this.ptr + 1) & 0x7F; return v; }
}

// MPU-6050 (InvenSense), adresse 0x68 (AD0 = 0) ou 0x69 — registres en big-endian
export class MPU6050 extends RegDevice {
  constructor(board, scene) { super(128); this.board = board; this.scene = scene; this.addr7 = 0x68; this.powered = true; this.resetRegs(); }
  present() { return this.powered; }
  resetRegs() { this.regs.fill(0); this.regs[0x75] = 0x68; this.regs[0x6B] = 0x40; this.latched = null; }
  writeReg(r, v) { if (r === 0x6B && (v & 0x80)) { this.resetRegs(); return; } this.regs[r] = v; }
  data() {
    const k = Math.floor(this.board.time * 1000);
    if (this.latched && this.latched.k === k) return this.latched;
    const m = imuReadings(this.scene, this.board.time, this.scene.imuNoise);
    const fsA = [16384, 8192, 4096, 2048][(this.regs[0x1C] >> 3) & 3];
    const fsG = [131, 65.5, 32.8, 16.4][(this.regs[0x1B] >> 3) & 3];
    const clamp = (x) => Math.max(-32768, Math.min(32767, Math.round(x)));
    const sleep = this.regs[0x6B] & 0x40;
    this.latched = {
      k,
      a: sleep ? [0, 0, 0] : m.acc.map((x) => clamp(x / 9.80665 * fsA)),
      g: sleep ? [0, 0, 0] : m.gyr.map((x) => clamp(x * fsG)),
      t: sleep ? 0 : clamp((m.temp - 36.53) * 340),
    };
    return this.latched;
  }
  readReg(r) {
    if (r === 0x3A) return (this.regs[0x6B] & 0x40) ? 0 : 1; // INT_STATUS : DATA_RDY
    if (r >= 0x3B && r <= 0x48) {
      const d = this.data();
      const word = r < 0x41 ? d.a[(r - 0x3B) >> 1] : r < 0x43 ? d.t : d.g[(r - 0x43) >> 1];
      return (r & 1) ? word & 0xFF : (word >> 8) & 0xFF;
    }
    return this.regs[r];
  }
}

// Support d'orientation 3D du MinIMU-9 : l'utilisateur règle roulis/tangage/lacet ;
// les vitesses angulaires (gyro) sont la dérivée temporelle, calculées par tick() à chaque
// frame. Expose state() (pour les capteurs) et truth() (valeurs idéales pour l'affichage).
export class ImuRig {
  constructor() {
    this.roll = 0; this.pitch = 0; this.yaw = 0; this.rr = 0; this.pr = 0; this.yr = 0; this._last = null;
    this.imuNoise = 1; this.accBias = [0, 0, 0];
    this.lin = [0, 0, 0];   // accélération linéaire soutenue (monde, m/s²) réglée aux curseurs
    this.imp = [0, 0, 0];   // secousse transitoire (décroît à chaque tick)
  }
  linVec() { return [this.lin[0] + this.imp[0], this.lin[1] + this.imp[1], this.lin[2] + this.imp[2]]; }
  state() { const L = this.linVec(); return { roll: this.roll, pitch: this.pitch, yaw: this.yaw, rollRate: this.rr, pitchRate: this.pr, yawRate: this.yr, a: L[2], ax: L[0], ay: L[1], h: 1, v: 0 }; }
  shake() { this.imp = [0, 1, 2].map(() => (Math.random() * 2 - 1) * 14); }   // impulsion ~1,4 g aléatoire
  tick(dt) {
    if (this._last && dt > 1e-4) {
      const w = (a, b) => { let d = a - b; while (d > 180) d -= 360; while (d < -180) d += 360; return d; };
      this.rr = w(this.roll, this._last.r) / dt; this.pr = w(this.pitch, this._last.p) / dt; this.yr = w(this.yaw, this._last.y) / dt;
    } else { this.rr = this.pr = this.yr = 0; }
    this._last = { r: this.roll, p: this.pitch, y: this.yaw };
    for (let i = 0; i < 3; i++) if (Math.abs(this.imp[i]) > 0.01) this.imp[i] *= 0.55; else this.imp[i] = 0;  // décroissance de la secousse
  }
  // vecteur du repère capteur -> monde (sensor->world = Rᵀ), pour le dessin 3D
  toWorld(v) {
    const R = rotMatrix3(this.roll, this.pitch, this.yaw);
    return [0, 1, 2].map((i) => v[0] * R[0][i] + v[1] * R[1][i] + v[2] * R[2][i]);
  }
  // valeurs idéales (sans bruit) : accéléro (g), gyro (°/s), magnéto (gauss), cap (°)
  truth() {
    const R = rotMatrix3(this.roll, this.pitch, this.yaw);
    const toSensor = (v) => [0, 1, 2].map((i) => R[i][0] * v[0] + R[i][1] * v[1] + R[i][2] * v[2]);
    const L = this.linVec(), g0 = 9.80665;
    const acc = toSensor([L[0] / g0, L[1] / g0, L[2] / g0 + 1]);   // gravité + accél. linéaire, en g
    const B = 0.48, dip = 60 * Math.PI / 180;
    const mag = toSensor([B * Math.cos(dip), 0, -B * Math.sin(dip)]);
    const heading = ((Math.atan2(mag[1], mag[0]) * 180 / Math.PI) % 360 + 360) % 360;  // cap au repos (atan2 My,Mx)
    return { acc, gyr: [this.rr, this.pr, this.yr], mag, heading };
  }
}

// ============================================================================ Pololu MinIMU-9 v5
// LSM6DS33 (ST) — accéléro+gyro du MinIMU-9 v5, adresse 0x6B (SA0 haut sur la carte Pololu),
// WHO_AM_I 0x69. Carte de registres identique au LSM6DSO : on réutilise toute la logique,
// seuls l'adresse et l'identifiant changent.
export class LSM6DS33 extends LSM6DSO {
  constructor(board, scene) { super(board, scene); this.addr7 = 0x6B; this.regs[0x0F] = 0x69; }
  resetRegs() { super.resetRegs(); this.regs[0x0F] = 0x69; }
}

// LIS3MDL (ST) — magnétomètre 3 axes du MinIMU-9 v5, adresse 0x1E, WHO_AM_I 0x3D.
// Modélise le champ magnétique terrestre (cap nord fixe, inclinaison ~60°, ~0,48 G)
// tourné dans le repère capteur selon l'attitude de la scène : utile pour une démo de
// compensation d'inclinaison / cap. Auto-incrément des registres toléré avec ou sans MSB.
export class LIS3MDL extends RegDevice {
  constructor(board, scene) { super(128); this.board = board; this.scene = scene; this.addr7 = 0x1E; this.powered = true; this.resetRegs(); }
  present() { return this.powered; }
  resetRegs() { this.regs.fill(0); this.regs[0x0F] = 0x3D; this.regs[0x20] = 0x10; this.regs[0x22] = 0x03; this.last = -1; this.latched = null; }
  odr() { return [0.625, 1.25, 2.5, 5, 10, 20, 40, 80][(this.regs[0x20] >> 2) & 7]; }  // CTRL_REG1 DO
  sampleIdx() {
    const md = this.regs[0x22] & 3;                 // CTRL_REG3 MD : 3 = power-down
    if (md === 3) return -1;
    const f = this.odr(); return f ? Math.floor(this.board.time * f) : 0;
  }
  field() {
    const idx = this.sampleIdx();
    if (this.latched && this.latched.idx === idx) return this.latched.m;
    const st = this.scene.state(this.board.time), R = rotMatrix3(st.roll, st.pitch, st.yaw || 0);
    const B = 0.48, dip = 60 * Math.PI / 180;        // ~0,48 G, inclinaison 60° ; monde : x = nord, z = haut
    const mW = [B * Math.cos(dip), 0, -B * Math.sin(dip)];              // nord (x) + plongée (−z)
    const ms = [0, 1, 2].map((i) => R[i][0] * mW[0] + R[i][1] * mW[1] + R[i][2] * mW[2]);  // champ dans le repère capteur = R·m_w
    const fs = [4, 8, 12, 16][(this.regs[0x21] >> 5) & 3];             // CTRL_REG2 pleine échelle (gauss)
    const sens = { 4: 6842, 8: 3421, 12: 2281, 16: 1711 }[fs];         // LSB/gauss
    const sn = 0.004 * this.scene.imuNoise;
    const clamp = (x) => Math.max(-32768, Math.min(32767, Math.round(x)));
    const m = ms.map((x) => clamp((x + sn * gauss()) * sens));
    this.latched = { idx, m };
    return m;
  }
  writeReg(r, v) { r &= 0x7F; if (r === 0x21 && (v & 0x04)) { this.resetRegs(); return; } this.regs[r] = v; }  // SOFT_RST
  readReg(r) {
    r &= 0x7F;
    if (r === 0x0F) return 0x3D;
    if (r === 0x27) { const idx = this.sampleIdx(); return (idx >= 0 && idx !== this.last) ? 0x0F : 0x08; }  // STATUS : ZYXDA + xyz
    if (r >= 0x28 && r <= 0x2D) { const m = this.field(); if (r >= 0x2C) this.last = this.sampleIdx(); const w = m[(r - 0x28) >> 1]; return (r & 1) ? (w >> 8) & 0xFF : w & 0xFF; }
    if (r === 0x2E || r === 0x2F) { const t = 250; return (r & 1) ? (t >> 8) & 0xFF : t & 0xFF; }  // TEMP_OUT ~ constant
    return this.regs[r];
  }
}

// ============================================================================ hacheur + moteur à courant continu
// Modèle moyen : la tension appliquée au moteur est la valeur moyenne imposée par le hacheur
// (rapport cyclique de la PWM). Équations :  L di/dt = u − R i − k ω   et   J dω/dt = k i − f ω − Cr
//   mode 'serie' : hacheur série 1 quadrant (transistor + diode de roue libre) : u = α E, i ≥ 0
//   mode 'hdir'  : pont en H, PWM + sens (type L298N : ENA = PWM, IN1/IN2 = sens) : u = ± α E
//   mode 'h2'    : pont en H, deux PWM (IN1, IN2, type DRV8833) : u = (α1 − α2) E
export class DCMotor {
  constructor(board) {
    this.board = board;
    this.mode = 'hdir';
    this.E = 12;            // tension d'alimentation du hacheur (V)
    this.R = 2;             // résistance d'induit (Ω)
    this.L = 2e-3;          // inductance (H)
    this.k = 0.023;         // constante de couple / fcém (N·m/A = V·s/rad)
    this.J = 2e-5;          // inertie (kg·m²)
    this.f = 1e-5;          // frottement visqueux (N·m·s/rad)
    this.Cr = 0;            // couple de charge (N·m), s'oppose au mouvement
    this.ppr = 48;          // codeur : impulsions par tour (par voie)
    this.pins = {};         // { pwm, dir, in1, in2, encA, encB, tachy, cur } -> { port, bit }
    this.i = 0; this.w = 0; this.theta = 0; this.u = 0; this.alpha = 0;
    this.c4 = 0;            // position du codeur en quarts de période (fronts A et B)
  }
  get encA() { return this.pins.encA; }
  get encB() { return this.pins.encB; }
  get wmax() { return this.E / this.k; }
  level(p) {
    if (!p) return 0;
    const st = this.board.gpio[p.port].outputState(p.bit);
    return st.driven ? st.duty : 0;     // une broche non pilotée laisse l'entrée du hacheur au repos
  }
  command() {
    const E = this.E;
    if (this.mode === 'serie') { const a = this.level(this.pins.pwm); return { a, u: a * E }; }
    if (this.mode === 'h2') { const a1 = this.level(this.pins.in1), a2 = this.level(this.pins.in2); return { a: a1 - a2, u: (a1 - a2) * E }; }
    const a = this.level(this.pins.pwm), d = this.level(this.pins.dir) >= 0.5;
    return { a: d ? -a : a, u: (d ? -a : a) * E };
  }
  advance(cycles) {
    const dt = cycles / this.board.cpuHz;
    if (!(dt > 0)) return;
    const { a, u } = this.command();
    this.alpha = a;
    const n = Math.min(4000, Math.max(1, Math.ceil(dt / 2e-5))), h = dt / n;
    let { i, w, theta } = this;
    for (let s = 0; s < n; s++) {
      const e = this.k * w;
      let ui = u;
      // hacheur série : sans courant, la diode de roue libre est bloquée et l'induit voit sa fcém
      if (this.mode === 'serie' && i <= 0 && u < e) ui = e;
      i += h * (ui - this.R * i - e) / this.L;
      if (this.mode === 'serie' && i < 0) i = 0;
      const Tm = this.k * i;
      if (Math.abs(w) < 1e-3 && Math.abs(Tm) <= this.Cr) w = 0;          // arrêt : le couple ne vainc pas la charge
      else w += h * (Tm - this.f * w - this.Cr * Math.sign(w || Tm)) / this.J;
      theta += w * h;
    }
    this.i = i; this.w = w; this.theta = theta; this.u = u;
    this.c4 = Math.floor(theta / (2 * Math.PI) * this.ppr * 4);
    this.outputs();
  }
  outputs() {
    const p = this.pins, b = this.board;
    if (p.encA && p.encB) {
      const ph = ((this.c4 % 4) + 4) % 4;               // A en avance sur B dans le sens positif
      b.gpio[p.encA.port].setExternal(p.encA.bit, ph === 1 || ph === 2 ? 1 : 0);
      b.gpio[p.encB.port].setExternal(p.encB.bit, ph === 2 || ph === 3 ? 1 : 0);
    }
    const ana = (pin, v) => { if (!pin) return; v = Math.max(0, Math.min(3.3, v)); const g = b.gpio[pin.port]; g.analog[pin.bit] = v; };
    // génératrice tachymétrique : 0 à 3,3 V (hacheur série) ou 1,65 V ± 1,65 V (pont en H) pour ± ω max
    ana(p.tachy, this.mode === 'serie' ? 3.3 * this.w / this.wmax : 1.65 + 1.65 * this.w / this.wmax);
    // capteur de courant : 1,65 V + 0,33 V/A
    ana(p.cur, 1.65 + 0.33 * this.i);
  }
  // prochain front du codeur, si une interruption EXTI surveille ses voies
  nextEvent() {
    const p = this.pins;
    if (!p.encA || Math.abs(this.w) < 1e-6) return Infinity;
    const exti = this.board.exti, sys = this.board.syscfg;
    const watched = [p.encA, p.encB].some((q) => q && (exti.regs[0] & (1 << q.bit)) && sys.extiPort(q.bit) === q.port);
    if (!watched) return Infinity;
    const edgeTime = 2 * Math.PI / (this.ppr * 4 * Math.abs(this.w));
    return Math.max(1, edgeTime * this.board.cpuHz);
  }
  get rpm() { return this.w * 60 / (2 * Math.PI); }
}
