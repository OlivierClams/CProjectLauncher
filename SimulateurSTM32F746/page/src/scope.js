// Oscilloscope multi-voies. Échantillonne des signaux de la carte pendant la
// simulation et les trace comme un oscilloscope (base de temps, déclenchement,
// vrai créneau PWM reconstruit, curseurs Δt/ΔV). Indépendant du DOM : on lui
// passe une fonction read(pin) -> tension (V), et app.js renseigne, pour chaque
// voie, la fréquence PWM éventuelle (channel.pwmFreq, en Hz, 0 sinon).

export const SCOPE_COLORS = ['#ff6a3d', '#4cc38a', '#7aa7ff', '#e0a458'];
const VMAX = 3.3;

export class Scope {
  constructor() {
    this.channels = [
      { pin: 'D13', on: true, pwmFreq: 0 },   // LD1 par défaut
      { pin: '', on: false, pwmFreq: 0 },
      { pin: '', on: false, pwmFreq: 0 },
      { pin: '', on: false, pwmFreq: 0 },
    ];
    this.cap = 16000;             // échantillons conservés par voie (~30 s à 500 Sa/s)
    this.t = new Float64Array(this.cap);
    this.v = [0, 1, 2, 3].map(() => new Float32Array(this.cap));
    this.n = 0; this.head = 0;    // tampon circulaire
    this.timebase = 0.1;          // s / division (10 divisions => fenêtre = 1 s)
    this.running = true;          // false => figé (ne défile plus)
    this.trigger = { ch: -1, edge: 'rise', level: 1.65 };
    this.cursors = { on: false, x: [0.35, 0.65], y: [0.35, 0.65] }; // fractions de la zone utile
    this._view = null;            // géométrie du dernier rendu (pour les curseurs)
    this._lastT = -1;
  }

  reset() { this.n = 0; this.head = 0; this._lastT = -1; }
  setChannel(i, pin) { this.channels[i].pin = pin; this.channels[i].on = !!pin; }

  sample(t, read) {
    if (!this.running || t <= this._lastT) return;
    this._lastT = t;
    const i = this.head;
    this.t[i] = t;
    for (let k = 0; k < 4; k++) {
      const ch = this.channels[k];
      this.v[k][i] = (ch.on && ch.pin) ? read(ch.pin) : NaN;
    }
    this.head = (this.head + 1) % this.cap;
    if (this.n < this.cap) this.n++;
  }

  _idx(j) { return (this.head - this.n + j + this.cap) % this.cap; }
  latestTime() { return this.n ? this.t[this._idx(this.n - 1)] : 0; }

  _findTrigger(win) {
    const { ch, level, edge } = this.trigger;
    if (ch < 0 || this.n < 2) return null;
    const rise = edge === 'rise';
    const tNew = this.latestTime(), post = 0.15 * win, minT = tNew - 3 * win;
    for (let j = this.n - 1; j >= 1; j--) {
      const t = this.t[this._idx(j)];
      if (t < minT) break;
      if (tNew - t < post) continue;
      const v = this.v[ch][this._idx(j)], vp = this.v[ch][this._idx(j - 1)];
      if (Number.isNaN(v) || Number.isNaN(vp)) continue;
      if (rise ? (vp < level && v >= level) : (vp > level && v <= level)) return t;
    }
    return null;
  }

  // rapport cyclique mémorisé (0..1) de la voie k à l'instant t (recherche dichotomique)
  _dutyAt(k, t) {
    let lo = 0, hi = this.n - 1, best = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (this.t[this._idx(mid)] <= t) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    const v = this.v[k][this._idx(best)];
    return Number.isNaN(v) ? 0 : Math.max(0, Math.min(1, v / VMAX));
  }

  draw(canvas) {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio || 1;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0c1012'; g.fillRect(0, 0, w, h);

    const L = 52, R = 12, T = 30, B = 20;
    const gx0 = L, gx1 = w - R, gy0 = T, gy1 = h - B;
    const win = this.timebase * 10;

    let tRight = this.latestTime();
    const tt = this._findTrigger(win);
    if (tt != null) tRight = tt + 0.15 * win;
    const tLeft = tRight - win;
    this._view = { gx0, gx1, gy0, gy1, win, tLeft };
    const X = (t) => gx0 + (t - tLeft) / win * (gx1 - gx0);
    const Y = (v) => gy1 - (v / VMAX) * (gy1 - gy0);

    // grille
    g.lineWidth = 1; g.font = '11px "IBM Plex Mono", monospace';
    g.strokeStyle = '#1b2227';
    for (let i = 0; i <= 10; i++) { const x = gx0 + i / 10 * (gx1 - gx0); g.beginPath(); g.moveTo(x, gy0); g.lineTo(x, gy1); g.stroke(); }
    g.fillStyle = '#6b7178';
    for (let v = 0; v <= VMAX + 1e-6; v += 0.55) { const y = Y(v); g.beginPath(); g.moveTo(gx0, y); g.lineTo(gx1, y); g.stroke(); g.fillText(v.toFixed(1), 6, y + 4); }

    // niveau de déclenchement
    if (this.trigger.ch >= 0) {
      const y = Y(Math.max(0, Math.min(VMAX, this.trigger.level)));
      g.strokeStyle = SCOPE_COLORS[this.trigger.ch]; g.setLineDash([4, 4]); g.globalAlpha = 0.55;
      g.beginPath(); g.moveTo(gx0, y); g.lineTo(gx1, y); g.stroke();
      g.globalAlpha = 1; g.setLineDash([]);
    }

    const td = this.timebase;
    const divLabel = td >= 1 ? td + ' s/div' : td >= 1e-3 ? Math.round(td * 1e3) + ' ms/div' : Math.round(td * 1e6) + ' µs/div';
    g.fillStyle = '#6b7178'; g.textAlign = 'right';
    g.fillText(divLabel, gx1, gy1 + 15);
    g.textAlign = 'left';

    if (this.n < 2) { g.fillStyle = '#6b7178'; g.fillText('En attente de signal — lancez la simulation.', L + 4, T + 18); this._drawCursors(g); return; }

    // tracés + mesures
    const meas = [];
    let pwmZoomHint = false;
    for (let k = 0; k < 4; k++) {
      const ch = this.channels[k]; if (!ch.on || !ch.pin) continue;
      g.strokeStyle = SCOPE_COLORS[k]; g.lineWidth = 1.6;

      // --- voie PWM : créneau reconstruit à partir du rapport cyclique et de la fréquence
      if (ch.pwmFreq > 0) {
        const f = ch.pwmFreq, per = 1 / f, periods = f * win;
        let sum = 0, cnt = 0;
        for (let j = 0; j < this.n; j++) { const t = this.t[this._idx(j)]; if (t < tLeft || t > tRight) continue; const v = this.v[k][this._idx(j)]; if (Number.isNaN(v)) continue; sum += v; cnt++; }
        const avg = cnt ? sum / cnt : this._dutyAt(k, tRight) * VMAX;
        if (periods <= (gx1 - gx0) / 3) {
          // assez espacé : vrai créneau (phase ancrée sur la fenêtre -> affichage stable)
          g.beginPath(); let first = true;
          for (let m = 0; ; m++) {
            const tS = tLeft + m * per; if (tS > tRight) break;
            const d = this._dutyAt(k, Math.min(tRight, tS));
            const tF = tS + d * per;
            for (const [tp, vp] of [[tS, 0], [tS, VMAX], [tF, VMAX], [tF, 0]]) {
              const tc = Math.max(tLeft, Math.min(tRight, tp)), x = X(tc), y = Y(vp);
              if (first) { g.moveTo(x, y); first = false; } else g.lineTo(x, y);
            }
          }
          g.stroke();
        } else {
          // trop de périodes pour l'affichage : bande de commutation + niveau moyen
          pwmZoomHint = true;
          g.fillStyle = SCOPE_COLORS[k]; g.globalAlpha = 0.09; g.fillRect(gx0, Y(VMAX), gx1 - gx0, Y(0) - Y(VMAX)); g.globalAlpha = 1;
          g.beginPath(); let st = false;
          for (let j = 0; j < this.n; j++) { const idx = this._idx(j), t = this.t[idx]; if (t < tLeft || t > tRight) { st = false; continue; } const v = this.v[k][idx]; if (Number.isNaN(v)) { st = false; continue; } const x = X(t), y = Y(v); if (!st) { g.moveTo(x, y); st = true; } else g.lineTo(x, y); }
          g.stroke();
        }
        meas.push({ k, pin: ch.pin, avg, vpp: VMAX, freq: f });
        continue;
      }

      // --- voie normale : logique lente / analogique
      g.beginPath();
      let started = false, mn = Infinity, mx = -Infinity, sum = 0, cnt = 0;
      let cross = 0, firstT = null, lastT = null, prevAbove = null;
      const mid = VMAX / 2;
      for (let j = 0; j < this.n; j++) {
        const idx = this._idx(j), t = this.t[idx], v = this.v[k][idx];
        if (Number.isNaN(v)) { started = false; prevAbove = null; continue; }
        if (t < tLeft || t > tRight) { prevAbove = null; continue; }
        const x = X(t), y = Y(Math.max(0, Math.min(VMAX, v)));
        if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
        if (v < mn) mn = v; if (v > mx) mx = v; sum += v; cnt++;
        const above = v > mid;
        if (prevAbove !== null && above !== prevAbove && above) { cross++; if (firstT == null) firstT = t; lastT = t; }
        prevAbove = above;
      }
      g.stroke();
      const freq = (cross >= 2 && lastT > firstT) ? (cross - 1) / (lastT - firstT) : null;
      meas.push({ k, pin: ch.pin, avg: cnt ? sum / cnt : NaN, vpp: cnt ? mx - mn : NaN, freq });
    }

    // légende + mesures (en haut à gauche)
    g.font = '11px "IBM Plex Mono", monospace';
    let lx = L + 2;
    for (const m of meas) {
      g.fillStyle = SCOPE_COLORS[m.k];
      const f = m.freq ? (m.freq >= 1000 ? (m.freq / 1000).toFixed(1) + 'k' : Math.round(m.freq)) + 'Hz · ' : '';
      const txt = `${m.pin} ${isFinite(m.avg) ? m.avg.toFixed(2) : '—'}V ${isFinite(m.vpp) ? m.vpp.toFixed(2) : '—'}Vpp · ${f}`.replace(/ · $/, '');
      g.fillText(txt, lx, 18);
      lx += g.measureText(txt).width + 18;
    }

    if (pwmZoomHint) { g.fillStyle = '#9aa0a8'; g.textAlign = 'center'; g.fillText('PWM trop rapide pour cette base de temps — réduisez-la pour afficher les créneaux', (gx0 + gx1) / 2, gy1 - 6); g.textAlign = 'left'; }

    this._drawCursors(g);
  }

  _drawCursors(g) {
    const v = this._view; if (!v || !this.cursors.on) return;
    const { gx0, gx1, gy0, gy1, win, tLeft } = v;
    const fmtT = (t) => t >= 1 ? t.toFixed(3) + ' s' : t >= 1e-3 ? (t * 1e3).toFixed(2) + ' ms' : (t * 1e6).toFixed(0) + ' µs';
    g.font = '11px "IBM Plex Mono", monospace';

    // curseurs de TEMPS (verticaux, avec poignée numérotée en haut et temps en bas)
    const colT = '#e0a458';
    this.cursors.x.forEach((fx, i) => {
      const x = gx0 + fx * (gx1 - gx0);
      g.strokeStyle = colT; g.lineWidth = 1; g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(x, gy0); g.lineTo(x, gy1); g.stroke(); g.setLineDash([]);
      g.fillStyle = colT; g.beginPath(); g.moveTo(x - 7, gy0 - 14); g.lineTo(x + 7, gy0 - 14); g.lineTo(x, gy0 - 2); g.closePath(); g.fill();
      g.fillStyle = '#1b1205'; g.textAlign = 'center'; g.fillText('T' + (i + 1), x, gy0 - 5);
      g.fillStyle = colT; g.fillText(fmtT(Math.max(0, tLeft + fx * win)), x, gy1 + 15); g.textAlign = 'left';
    });

    // curseurs de TENSION (horizontaux, poignée à gauche)
    const colV = '#7aa7ff';
    this.cursors.y.forEach((fy, i) => {
      const y = gy0 + fy * (gy1 - gy0);
      g.strokeStyle = colV; g.lineWidth = 1; g.setLineDash([4, 3]);
      g.beginPath(); g.moveTo(gx0, y); g.lineTo(gx1, y); g.stroke(); g.setLineDash([]);
      g.fillStyle = colV; g.beginPath(); g.moveTo(gx0 - 14, y - 7); g.lineTo(gx0 - 14, y + 7); g.lineTo(gx0 - 2, y); g.closePath(); g.fill();
    });

    const dt = Math.abs(this.cursors.x[1] - this.cursors.x[0]) * win;
    const dv = Math.abs(this.cursors.y[1] - this.cursors.y[0]) * VMAX;
    const ft = dt > 0 ? (1 / dt >= 1000 ? (1 / dt / 1000).toFixed(2) + ' kHz' : (1 / dt).toFixed(1) + ' Hz') : '—';
    const txt = `Δt ${fmtT(dt)} (${ft})   ΔV ${dv.toFixed(2)} V`;
    const tw = g.measureText(txt).width + 12;
    g.fillStyle = 'rgba(12,16,18,.9)'; g.fillRect(gx1 - tw, gy0 + 2, tw, 16);
    g.fillStyle = '#ece8df'; g.fillText(txt, gx1 - tw + 6, gy0 + 14);
  }
}
