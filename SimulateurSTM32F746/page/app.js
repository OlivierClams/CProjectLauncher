// Interface du simulateur : établi, boucle d'exécution, moniteur série, traceur, scène du drone.
import { Board, DCMotor } from './src/board.js';
import { renderLCD } from './src/lcd.js';
import { symbolAt } from './src/loader.js';
import { hex, SystemReset, CpuHalt } from './src/cpu.js';
import { Scope, SCOPE_COLORS as SCOPE_COL } from './src/scope.js';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 2) => x.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });

// ---------------------------------------------------------------- broches Arduino de la carte
const PORTS = 'ABCDEFGHIJK';
const ARD = [
  ['D0', 'C', 7, 'USART6_RX · TIM3_CH2 · TIM8_CH2'], ['D1', 'C', 6, 'USART6_TX · TIM3_CH1 · TIM8_CH1'], ['D2', 'G', 6, ''], ['D3', 'B', 4, 'TIM3_CH1'],
  ['D4', 'G', 7, ''], ['D5', 'I', 0, 'TIM5_CH4'], ['D6', 'H', 6, 'TIM12_CH1'], ['D7', 'I', 3, ''],
  ['D8', 'I', 2, 'TIM8_CH4'], ['D9', 'A', 15, 'TIM2_CH1'], ['D10', 'A', 8, 'SPI2_CS (logiciel) · TIM1_CH1 · I2C3_SCL'], ['D11', 'B', 15, 'SPI2_MOSI · TIM12_CH2 · TIM1_CH3N'],
  ['D12', 'B', 14, 'SPI2_MISO · TIM12_CH1 · TIM1_CH2N'], ['D13', 'I', 1, 'SPI2_SCK · LD1'], ['D14', 'B', 9, 'I2C1_SDA · TIM4_CH4'], ['D15', 'B', 8, 'I2C1_SCL · TIM4_CH3'],
  ['A0', 'A', 0, 'ADC123_IN0 · TIM2_CH1 · TIM5_CH1'], ['A1', 'F', 10, 'ADC3_IN8'], ['A2', 'F', 9, 'ADC3_IN7 · TIM14_CH1'], ['A3', 'F', 8, 'ADC3_IN6 · TIM13_CH1'],
  ['A4', 'F', 7, 'ADC3_IN5 · TIM11_CH1'], ['A5', 'F', 6, 'ADC3_IN4 · TIM10_CH1'],
];
const PIN = Object.fromEntries(ARD.map(([n, p, b, f]) => [n, { name: n, port: PORTS.indexOf(p), bit: b, stm: `P${p}${b}`, fn: f }]));
$('pintab').innerHTML = ARD.map(([n, p, b, f]) => `<tr><td>${n}</td><td>P${p}${b}</td><td>${f}</td></tr>`).join('');

// ---------------------------------------------------------------- carte
const board = new Board();
let running = false, fwName = '', faultShown = false;
const lcdBuf = new Uint32Array(480 * 272);
const lcdCtx = $('lcd').getContext('2d');
const lcdImg = new ImageData(new Uint8ClampedArray(lcdBuf.buffer), 480, 272);

function banner(msg, info = false) {
  const b = $('banner');
  if (!msg) { b.style.display = 'none'; return; }
  b.textContent = msg; b.className = info ? 'info' : ''; b.style.display = 'block';
}
const warnList = [];
function addWarn(m) { warnList.push(m); if (warnList.length > 40) warnList.shift(); $('warns').innerHTML = warnList.map((w) => `<div class="card s">${esc(w)}</div>`).join(''); }
board.onWarn = addWarn;
board.onNotice = (m) => addWarn(m);
board.cpu.onFault = (f) => {
  if (faultShown) return; faultShown = true;
  const fn = symbolAt(board.symbols, f.pc);
  banner(`Faute processeur : ${f.reason} — PC ${hex(f.pc)}${fn ? ' (' + fn + ')' : ''}. Le programme continue dans son gestionnaire de faute.`);
};

// ---------------------------------------------------------------- moniteur série et traceur
// Deux ports : USART1 = port virtuel du ST-LINK (console de debug, hors connecteur),
// USART6 = UART du connecteur Arduino (D1 = PC6 = TX, D0 = PC7 = RX).
const MON_MAX = 60000;
function newSer(usart, label) {
  return { usart, label, text: '', raw: '', line: '', rows: [''], cx: 0, cy: 0, esc: null, sc: null, dec: new TextDecoder('utf-8', { fatal: false }) };
}
const SER = { u1: newSer(board.usart1, 'USART1 · ST-LINK'), u6: newSer(board.usart6, 'USART6 · D0/D1') };
let monPort = 'u1';
const SCREEN_H = 24;     // hauteur de l'« écran » adressable par ESC[r;cH (lignes 1..24)
const MON_ROWS = 600;    // lignes de défilement conservées

// Le moniteur est un petit terminal VT100 : \n = ligne suivante, \r = retour colonne 0,
// et les séquences ANSI ESC[… permettent de choisir la ligne/colonne par programmation :
//   ESC[r;cH place le curseur ligne r, colonne c (1-based)   → printf("\x1b[3;1H")
//   ESC[2J efface l'écran · ESC[K efface la fin de ligne · ESC[nA/B/C/D déplace le curseur
// Sans séquence, le comportement « journal qui défile » d'avant est conservé.
function screenTop(P) { return Math.max(0, P.rows.length - SCREEN_H); }
function ensureRow(P, y) { while (P.rows.length <= y) P.rows.push(''); }
function putChar(P, ch) {
  ensureRow(P, P.cy);
  const r = P.cx > P.rows[P.cy].length ? P.rows[P.cy].padEnd(P.cx, ' ') : P.rows[P.cy];
  P.rows[P.cy] = r.slice(0, P.cx) + ch + r.slice(P.cx + 1);
  P.cx++;
}
function applyCSI(P, seq) {            // seq = paramètres + octet final (sans le « [ »)
  const final = seq[seq.length - 1];
  const prm = seq.slice(0, -1).split(';').map((x) => parseInt(x, 10));
  const p = (i, d) => (Number.isFinite(prm[i]) ? prm[i] : d);
  const top = screenTop(P);
  switch (final) {
    case 'H': case 'f': P.cy = top + Math.max(1, p(0, 1)) - 1; P.cx = Math.max(1, p(1, 1)) - 1; ensureRow(P, P.cy); break;
    case 'A': P.cy = Math.max(top, P.cy - p(0, 1)); break;
    case 'B': P.cy += p(0, 1); ensureRow(P, P.cy); break;
    case 'C': P.cx += p(0, 1); break;
    case 'D': P.cx = Math.max(0, P.cx - p(0, 1)); break;
    case 'G': P.cx = Math.max(1, p(0, 1)) - 1; break;                 // colonne absolue
    case 'J': {
      const n = p(0, 0);
      if (n >= 2) { ensureRow(P, top + SCREEN_H - 1); for (let y = top; y < P.rows.length; y++) P.rows[y] = ''; P.cy = top; P.cx = 0; }
      else if (n === 0) { ensureRow(P, P.cy); P.rows[P.cy] = P.rows[P.cy].slice(0, P.cx); for (let y = P.cy + 1; y < P.rows.length; y++) P.rows[y] = ''; }
      else { for (let y = top; y < P.cy; y++) P.rows[y] = ''; ensureRow(P, P.cy); P.rows[P.cy] = ' '.repeat(P.cx) + P.rows[P.cy].slice(P.cx); }
      break;
    }
    case 'K': {
      const n = p(0, 0); ensureRow(P, P.cy); const r = P.rows[P.cy];
      P.rows[P.cy] = n === 1 ? ' '.repeat(P.cx) + r.slice(P.cx) : n >= 2 ? '' : r.slice(0, P.cx);
      break;
    }
    case 's': P.sc = { cx: P.cx, cy: P.cy - top }; break;             // sauvegarde (relative à l'écran)
    case 'u': if (P.sc) { P.cy = screenTop(P) + P.sc.cy; P.cx = P.sc.cx; ensureRow(P, P.cy); } break;
    default: break;                                                   // SGR (couleurs) et autres : ignorés
  }
}
function feed(P, s) {
  for (const ch of s) {
    if (P.esc !== null) {                         // séquence d'échappement en cours
      P.esc += ch;
      if (P.esc[0] !== '[') P.esc = null;                             // non-CSI : ignorée
      else if (P.esc.length > 1 && ch >= '@' && ch <= '~') { applyCSI(P, P.esc.slice(1)); P.esc = null; }
      else if (P.esc.length > 40) P.esc = null;                      // garde-fou
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code === 27) { P.esc = ''; }              // ESC : début de séquence
    else if (ch === '\n') { P.cy++; P.cx = 0; ensureRow(P, P.cy); }
    else if (ch === '\r') { P.cx = 0; }
    else if (code === 8) { if (P.cx > 0) P.cx--; }                    // retour arrière
    else if (code >= 32) putChar(P, ch);
  }
  if (P.rows.length > MON_ROWS) { const cut = P.rows.length - MON_ROWS; P.rows.splice(0, cut); P.cy = Math.max(0, P.cy - cut); }
  P.text = P.rows.join('\n');
}
function serialChar(port, c) {
  const P = SER[port];
  if (c === 10 || c === 13) {             // \n ou \r : octets de contrôle ASCII (standalone en UTF-8)
    if (port === monPort && P.line) plotLine(P.line.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ''));  // traceur : hors séquences ANSI
    P.line = '';
    P.raw += String.fromCharCode(c);      // \r conservé, géré à l'affichage
    return;
  }
  const s = P.dec.decode(new Uint8Array([c]), { stream: true });  // décodage UTF-8 incrémental
  if (s) { P.line = (P.line + s).slice(-4096); P.raw += s; }      // rien tant qu'une séquence multi-octets est incomplète
}
board.usart1.out = (c) => serialChar('u1', c);
board.usart6.out = (c) => {
  serialChar('u6', c);
  if (board._uart6Echo) board.usart6.receive([c]);     // cavalier D1<->D0 : TX reboucle sur RX
  for (const d of comps) if (d.type === 'serial6') serial6OnTx(d, c);
};
// Octet émis par le MCU reçu par un module série : alimente la ligne affichée + voyant.
function serial6OnTx(d, c) {
  d._rxline = (c === 10 || c === 13) ? '' : (d._rxline || '') + String.fromCharCode(c);
  d._rxAt = board.time;
}
function flushMonitor() {
  for (const k in SER) { const Q = SER[k]; if (Q.raw) { feed(Q, Q.raw); Q.raw = ''; } }
  const mon = $('mon'), P = SER[monPort];
  if (mon.textContent === P.text) return;
  const atBottom = mon.scrollTop + mon.clientHeight >= mon.scrollHeight - 30;
  mon.textContent = P.text;
  if (atBottom) mon.scrollTop = mon.scrollHeight;
}
function monNote(s) { const P = SER[monPort]; feed(P, s); $('mon').textContent = P.text; $('mon').scrollTop = $('mon').scrollHeight; }
$('clear').onclick = () => { const P = SER[monPort]; P.text = ''; P.raw = ''; P.line = ''; P.rows = ['']; P.cx = 0; P.cy = 0; P.esc = null; $('mon').textContent = ''; series.clear(); drawPlot(); };
function sendLine() {
  const v = $('monin').value + $('eol').value.replace('\\r', '\r').replace('\\n', '\n');
  SER[monPort].usart.receive([...new TextEncoder().encode(v)]);
  $('monin').value = '';
}
$('send').onclick = sendLine;
$('monin').onkeydown = (e) => { if (e.key === 'Enter') sendLine(); };
if ($('port')) {
  $('port').innerHTML = Object.entries(SER).map(([k, P]) => `<option value="${k}">${P.label}</option>`).join('');
  $('port').value = monPort;
  $('port').onchange = (e) => { monPort = e.target.value; $('mon').textContent = SER[monPort].text; $('mon').scrollTop = $('mon').scrollHeight; };
}

const series = new Map(); const NPLOT = 600; let plotX = 0;
const PCOL = ['#ff6a3d', '#4cc38a', '#e0a458', '#7aa7ff', '#d87ad8', '#5fd4d4', '#f2e46b'];

// ---------------------------------------------------------------- oscilloscope
const scope = new Scope();
// Tension (V) présente sur une broche Arduino : sortie logique/PWM, source analogique, ou niveau d'entrée.
// Broches de bus (en fonction alternative) dont l'oscilloscope affiche le rejeu :
// [périphérique, signal]. SCL/SDA = I2C1 (PB8/PB9) ; SCK/MISO/MOSI = SPI2 (PI1/PB14/PB15).
const BUSPIN = {
  D15: ['i2c1', 'scl'], D14: ['i2c1', 'sda'],
  D13: ['spi2', 'sck'], D12: ['spi2', 'miso'], D11: ['spi2', 'mosi'],
};
function pinVoltage(name) {
  const p = PIN[name]; if (!p) return 0;
  const g = board.gpio[p.port], b = p.bit;
  const o = g.outputState(b);
  if (o.driven) return o.duty * 3.3;      // sortie : niveau logique (0/1) ou rapport cyclique PWM
  const bus = BUSPIN[name];               // broche de bus en AF : rejeu horloge/données
  if (bus && g.mode(b) === 2) { const per = board[bus[0]]; if (per && per.scopeLevel) return per.scopeLevel(bus[1], board.time) * 3.3; }
  if (g.analog[b]) return g.analog[b];    // source analogique (potentiomètre, tachy, courant)
  return g.pinLevel(b) * 3.3;             // entrée pilotée de l'extérieur (bouton, codeur) ou pull
}
// Sources virtuelles de l'oscilloscope : sorties analogiques de composants qui ne sont
// pas sur le connecteur Arduino (ex. VOUTA/VOUTB du MCP4822). Renvoie [[valeur, libellé]…].
function scopeSources() {
  const dacs = comps.filter((c) => c.type === 'mcp4822'), mDac = dacs.length > 1;
  const regs = comps.filter((c) => c.type === 'spi595'), mReg = regs.length > 1, out = [];
  for (const c of dacs) { const t = mDac ? ` #${c.id}` : ''; out.push([`dacA:${c.id}`, `MCP4822${t} VOUTA`], [`dacB:${c.id}`, `MCP4822${t} VOUTB`]); }
  for (const c of regs) { const t = mReg ? ` #${c.id}` : ''; for (let n = 0; n < 8; n++) out.push([`q595:${c.id}:${n}`, `74HC595${t} Q${n}`]); }
  return out;
}
// Tension (V) d'une source virtuelle, ou null si le nom n'en est pas une.
function sourceVoltage(name) {
  let m = /^dac([AB]):(\d+)$/.exec(name);
  if (m) { const c = comps.find((x) => x.id === +m[2] && x.type === 'mcp4822'); return c ? (m[1] === 'A' ? c._va : c._vb) || 0 : 0; }
  m = /^q595:(\d+):(\d+)$/.exec(name);
  if (m) { const c = comps.find((x) => x.id === +m[1] && x.type === 'spi595'); return c ? (((c._byte || 0) >> +m[2]) & 1) * 3.3 : 0; }   // sortie Qn : niveau logique
  return null;
}
const readScope = (pin) => { const v = sourceVoltage(pin); return v !== null ? v : pinVoltage(pin); };
// Reconstruit la barre du scope si l'ensemble des sources virtuelles a changé.
let _scopeSrcSig = '';
function refreshScopeSources() { const sig = scopeSources().map((s) => s[0]).join(','); if (sig !== _scopeSrcSig) { _scopeSrcSig = sig; buildScopeBar(); } }
// Fréquence PWM (Hz) qui pilote une broche, ou 0 si ce n'est pas une sortie PWM active.
function pinPWMFreq(name) {
  const p = PIN[name]; if (!p) return 0;
  const g = board.gpio[p.port];
  if (g.mode(p.bit) !== 2) return 0;              // pas en fonction alternative
  return board.pwmFreq(p.port, p.bit, g.af(p.bit));
}
function updateScopePWM() { for (let k = 0; k < 4; k++) { const ch = scope.channels[k]; ch.pwmFreq = (ch.on && ch.pin) ? pinPWMFreq(ch.pin) : 0; } }
function drawScope() { updateScopePWM(); scope.draw($('scope')); }
const SCOPE_TB = [0.00002, 0.00005, 0.0001, 0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2];   // s / division
const tbLabel = (t) => t >= 1 ? t + ' s' : t >= 1e-3 ? Math.round(t * 1e3) + ' ms' : Math.round(t * 1e6) + ' µs';
function buildScopeBar() {
  const bar = $('scopebar');
  const pins = ['', ...ARD.map(([n]) => n)];
  const srcs = scopeSources();            // sorties de composants (MCP4822…), hors connecteur
  const pinOpts = (sel) => pins.map((n) => `<option value="${n}" ${n === sel ? 'selected' : ''}>${n || '—'}</option>`).join('')
    + (srcs.length ? `<optgroup label="Composants">${srcs.map(([v, l]) => `<option value="${v}" ${v === sel ? 'selected' : ''}>${l}</option>`).join('')}</optgroup>` : '');
  bar.innerHTML =
    scope.channels.map((ch, i) => `<label class="stat" style="gap:5px;display:flex;align-items:center"><span style="width:12px;height:12px;border-radius:3px;background:${SCOPE_COL[i]};display:inline-block"></span>V${i + 1}<select data-scch="${i}" style="min-height:32px">${pinOpts(ch.pin)}</select></label>`).join('')
    + `<label class="stat" style="gap:5px;display:flex;align-items:center">Base<select id="sc-tb" style="min-height:32px">${SCOPE_TB.map((t) => `<option value="${t}" ${t === scope.timebase ? 'selected' : ''}>${tbLabel(t)}/div</option>`).join('')}</select></label>`
    + `<label class="stat" style="gap:5px;display:flex;align-items:center">Déclench.<select id="sc-trch" style="min-height:32px"><option value="-1">Aucun</option>${scope.channels.map((c, i) => `<option value="${i}">V${i + 1}</option>`).join('')}</select><select id="sc-tred" style="min-height:32px"><option value="rise">↑</option><option value="fall">↓</option></select><input id="sc-trlv" type="number" step="0.1" min="0" max="3.3" value="${scope.trigger.level}" style="width:4.6em;min-height:32px">V</label>`
    + `<span class="grow"></span>`
    + `<button id="sc-cur" style="min-height:32px">Curseurs</button>`
    + `<button id="sc-run" style="min-height:32px">${scope.running ? '⏸ Figer' : '▶ Défiler'}</button>`
    + `<button id="sc-clr" style="min-height:32px">Effacer</button>`;
  bar.querySelectorAll('[data-scch]').forEach((s) => s.onchange = () => { scope.setChannel(+s.dataset.scch, s.value); drawScope(); });
  $('sc-tb').onchange = (e) => { scope.timebase = +e.target.value; drawScope(); };
  $('sc-trch').onchange = (e) => { scope.trigger.ch = +e.target.value; drawScope(); };
  $('sc-tred').onchange = (e) => { scope.trigger.edge = e.target.value; };
  $('sc-trlv').onchange = (e) => { scope.trigger.level = +e.target.value; drawScope(); };
  $('sc-cur').onclick = () => { scope.cursors.on = !scope.cursors.on; $('sc-cur').style.borderColor = scope.cursors.on ? 'var(--acc2)' : ''; $('scope').style.cursor = scope.cursors.on ? 'crosshair' : 'default'; drawScope(); };
  $('sc-run').onclick = () => { scope.running = !scope.running; $('sc-run').textContent = scope.running ? '⏸ Figer' : '▶ Défiler'; };
  $('sc-clr').onclick = () => { scope.reset(); drawScope(); };
}
// (buildScopeBar() est appelé depuis boot(), une fois `comps` initialisé —
//  scopeSources() le lit, donc pas d'appel au chargement du module.)

// glisser des curseurs de mesure sur l'écran de l'oscilloscope
let scGrab = null;
$('scope').addEventListener('pointerdown', (e) => {
  if (!scope.cursors.on || !scope._view) return;
  const v = scope._view, r = $('scope').getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  let best = null, bd = 12;
  scope.cursors.x.forEach((fx, i) => { const cx = v.gx0 + fx * (v.gx1 - v.gx0); if (Math.abs(x - cx) < bd && y >= v.gy0 - 18 && y <= v.gy1 + 18) { bd = Math.abs(x - cx); best = { t: 'x', i }; } });
  scope.cursors.y.forEach((fy, i) => { const cy = v.gy0 + fy * (v.gy1 - v.gy0); if (Math.abs(y - cy) < bd && x >= v.gx0 - 18 && x <= v.gx1 + 6) { bd = Math.abs(y - cy); best = { t: 'y', i }; } });
  if (best) { scGrab = best; $('scope').setPointerCapture(e.pointerId); e.preventDefault(); }
});
$('scope').addEventListener('pointermove', (e) => {
  if (!scGrab || !scope._view) return;
  const v = scope._view, r = $('scope').getBoundingClientRect();
  if (scGrab.t === 'x') scope.cursors.x[scGrab.i] = Math.max(0, Math.min(1, (e.clientX - r.left - v.gx0) / (v.gx1 - v.gx0)));
  else scope.cursors.y[scGrab.i] = Math.max(0, Math.min(1, (e.clientY - r.top - v.gy0) / (v.gy1 - v.gy0)));
  drawScope();
});
const scEnd = () => { scGrab = null; };
$('scope').addEventListener('pointerup', scEnd);
$('scope').addEventListener('pointercancel', scEnd);
function plotLine(line) {
  if (!line || line[0] === '#') return;
  const vals = [];
  const parts = line.trim().split(/[\s,;\t]+/);
  // nombres seuls acceptés uniquement si la ligne ne contient que des nombres
  const bare = parts.every((p) => /^-?[\d.]+(?:e-?\d+)?$/.test(p));
  let k = 0;
  for (const p of parts) {
    const m = p.match(/^([A-Za-z_][\w.\-]*)[:=](-?[\d.]+(?:e-?\d+)?)$/);
    if (m) vals.push([m[1], parseFloat(m[2])]);
    else if (bare) vals.push(['v' + (++k), parseFloat(p)]);
  }
  if (!vals.length) return;
  if ($('plottruth').checked && sensorsPresent()) vals.push(['h_reel', board.scene.vertical(board.time).h * 1000]);
  if ($('plottruth').checked) { const m = firstMotor(); if (m) vals.push(['w_reel', m.rpm]); }
  plotX++;
  for (const [n, v] of vals) {
    if (!isFinite(v)) continue;
    if (!series.has(n)) series.set(n, []);
    const a = series.get(n); a.push([plotX, v]); if (a.length > NPLOT) a.shift();
  }
  plotDirty = true;
}
let plotDirty = false;
function drawPlot() {
  const c = $('plot'); if (c.style.display === 'none') return;
  const w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1;
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#141619'; g.fillRect(0, 0, w, h);
  let lo = Infinity, hi = -Infinity;
  for (const a of series.values()) for (const [, v] of a) { if (v < lo) lo = v; if (v > hi) hi = v; }
  g.font = '12px "IBM Plex Mono", monospace';
  if (!isFinite(lo)) { g.fillStyle = '#a9a59c'; g.fillText('Le traceur affiche les nombres reçus, par exemple « h:812.5 az:9.79 » ou « 12, 34 ».', 16, 30); return; }
  if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const L = 64, R = 12, T = 26, B = 18;
  const x0 = Math.max(0, plotX - NPLOT);
  const X = (x) => L + (x - x0) / NPLOT * (w - L - R), Y = (v) => T + (hi - v) / (hi - lo) * (h - T - B);
  g.strokeStyle = '#2b2f36'; g.fillStyle = '#a9a59c'; g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) { const v = lo + (hi - lo) * i / 4, y = Y(v); g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.fillText(v.toPrecision(4), 4, y + 4); }
  let lx = L;
  [...series.keys()].forEach((n, i) => {
    const a = series.get(n), col = PCOL[i % PCOL.length];
    g.strokeStyle = col; g.lineWidth = n.endsWith('_reel') ? 1 : 1.6; g.setLineDash(n.endsWith('_reel') ? [5, 4] : []);
    g.beginPath(); a.forEach(([x, v], j) => (j ? g.lineTo(X(x), Y(v)) : g.moveTo(X(x), Y(v)))); g.stroke();
    g.setLineDash([]); g.fillStyle = col; g.fillText(n, lx, 16); lx += g.measureText(n).width + 18;
  });
}
document.querySelectorAll('#bottom [data-b]').forEach((b) => b.onclick = () => {
  document.querySelectorAll('#bottom [data-b]').forEach((x) => x.setAttribute('aria-selected', x === b));
  const which = b.dataset.b;                       // 'mon' | 'plot' | 'scope'
  $('mon').style.display = which === 'mon' ? 'block' : 'none';
  $('plot').style.display = which === 'plot' ? 'block' : 'none';
  $('scope').style.display = which === 'scope' ? 'block' : 'none';
  $('monbar').style.display = which === 'scope' ? 'none' : 'flex';
  $('scopebar').style.display = which === 'scope' ? 'flex' : 'none';
  if (which === 'plot') drawPlot();
  if (which === 'scope') drawScope();
});

// ---------------------------------------------------------------- onglets latéraux
document.querySelectorAll('aside [data-p]').forEach((b) => b.onclick = () => {
  document.querySelectorAll('aside [data-p]').forEach((x) => x.setAttribute('aria-selected', x === b));
  document.querySelectorAll('aside .pane').forEach((p) => p.classList.toggle('show', p.id === 'p-' + b.dataset.p));
});

// ---------------------------------------------------------------- dessin de l'établi
const svg = $('svg');
const HDR = { x: 40, y: 486 };
function pinPos(name) {
  const d = ['D15', 'D14', 'D13', 'D12', 'D11', 'D10', 'D9', 'D8', 'D7', 'D6', 'D5', 'D4', 'D3', 'D2', 'D1', 'D0'];
  const a = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
  let i = d.indexOf(name);
  if (i >= 0) return { x: HDR.x + 34 + i * 36 + (i >= 8 ? 14 : 0), y: HDR.y + 46 };
  i = a.indexOf(name);
  if (i >= 0) return { x: HDR.x + 34 + i * 36, y: HDR.y + 132 };
  i = ['3V3', '5V', 'GND', 'GND2'].indexOf(name);
  return { x: HDR.x + 34 + (6 + i) * 36 + 14, y: HDR.y + 132 };
}
function staticBoard() {
  const d = ['D15', 'D14', 'D13', 'D12', 'D11', 'D10', 'D9', 'D8', 'D7', 'D6', 'D5', 'D4', 'D3', 'D2', 'D1', 'D0'];
  const pins = [...d, 'A0', 'A1', 'A2', 'A3', 'A4', 'A5'].map((n) => {
    const p = pinPos(n), top = n[0] === 'D';
    return `<g class="pin" data-pin="${n}"><rect x="${p.x - 11}" y="${p.y - 11}" width="22" height="22" rx="3" fill="#0c0d0f" stroke="#3a3e46"/><rect x="${p.x - 4}" y="${p.y - 4}" width="8" height="8" fill="#c9a15b"/>
      <text x="${p.x}" y="${top ? p.y - 18 : p.y + 27}" text-anchor="middle" font-size="12" fill="#e9e5dc">${n}</text>
      <text x="${p.x}" y="${top ? p.y - 31 : p.y + 40}" text-anchor="middle" font-size="9.5" fill="#8f8b83">${PIN[n].stm}</text></g>`;
  }).join('');
  const pw = [['3V3', '3V3'], ['5V', '5V'], ['GND', 'GND'], ['GND2', 'GND']].map(([n, lbl]) => { const p = pinPos(n); return `<g class="pin" data-pin="${n}"><rect x="${p.x - 11}" y="${p.y - 11}" width="22" height="22" rx="3" fill="#0c0d0f" stroke="#3a3e46"/><rect x="${p.x - 4}" y="${p.y - 4}" width="8" height="8" fill="#9a8a6a"/><text x="${p.x}" y="${p.y + 27}" text-anchor="middle" font-size="11" fill="#8f8b83">${lbl}</text></g>`; }).join('');
  return `
  <defs>
    <linearGradient id="pcb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d2024"/><stop offset="1" stop-color="#121416"/></linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset=".35" stop-color="currentColor" stop-opacity=".75"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></radialGradient>
    <linearGradient id="metal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d7d9dc"/><stop offset="1" stop-color="#8a8e94"/></linearGradient>
  </defs>
  <rect x="34" y="38" width="630" height="430" rx="14" fill="#000" opacity=".45"/>
  <rect x="26" y="28" width="630" height="430" rx="14" fill="url(#pcb)" stroke="#3a3f47" stroke-width="2"/>
  <circle cx="44" cy="46" r="7" fill="#0b0c0e" stroke="#555a62"/><circle cx="638" cy="46" r="7" fill="#0b0c0e" stroke="#555a62"/>
  <circle cx="44" cy="440" r="7" fill="#0b0c0e" stroke="#555a62"/><circle cx="638" cy="440" r="7" fill="#0b0c0e" stroke="#555a62"/>
  <rect x="62" y="20" width="44" height="22" rx="3" fill="url(#metal)"/><text x="84" y="58" text-anchor="middle" font-size="10" fill="#8f8b83">ST-LINK USB</text>
  <rect x="128" y="18" width="62" height="26" rx="3" fill="url(#metal)"/><text x="159" y="58" text-anchor="middle" font-size="10" fill="#8f8b83">Ethernet</text>
  <rect x="58" y="68" width="524" height="314" rx="6" fill="#060708" stroke="#2c3036"/>
  <rect x="70" y="80" width="500" height="290" rx="2" fill="#0a0b0c"/>
  <text x="66" y="410" font-size="15" font-weight="700" fill="#e9e5dc" letter-spacing=".5">STM32F746G-DISCO</text>
  <text x="66" y="428" font-size="11" fill="#8f8b83">Cortex-M7 · 216 MHz · 1 Mo flash · 340 Ko RAM · SDRAM 8 Mo</text>
  <g id="btn-user" style="cursor:pointer"><rect x="590" y="96" width="44" height="44" rx="6" fill="#2a2d33" stroke="#4a4f58"/><circle cx="612" cy="118" r="13" fill="#2f6fe0" stroke="#173f8a" stroke-width="2"/><text x="612" y="156" text-anchor="middle" font-size="10.5" fill="#e9e5dc">USER</text></g>
  <g id="btn-reset" style="cursor:pointer"><rect x="590" y="172" width="44" height="44" rx="6" fill="#2a2d33" stroke="#4a4f58"/><circle cx="612" cy="194" r="13" fill="#111" stroke="#3a3a3a" stroke-width="2"/><text x="612" y="232" text-anchor="middle" font-size="10.5" fill="#e9e5dc">RESET</text></g>
  <rect x="603" y="262" width="18" height="10" rx="2" fill="#1c3b25"/><circle id="ld1glow" cx="612" cy="267" r="22" fill="url(#glow)" color="#3dff7a" opacity="0"/><text x="612" y="292" text-anchor="middle" font-size="10.5" fill="#e9e5dc">LD1</text>
  <rect x="603" y="318" width="18" height="10" rx="2" fill="#3b1c1c"/><circle cx="612" cy="323" r="16" fill="url(#glow)" color="#ff3b30" opacity=".6"/><text x="612" y="348" text-anchor="middle" font-size="10.5" fill="#e9e5dc">alim.</text>
  <rect x="${HDR.x}" y="${HDR.y}" width="${36 * 16 + 14 + 28}" height="186" rx="10" fill="#1b1d21" stroke="#30343b"/>
  <text x="${HDR.x + 36 * 16 + 28}" y="${HDR.y + 176}" text-anchor="end" font-size="12" fill="#8f8b83">Connecteur Arduino (face arrière de la carte)</text>
  ${pins}${pw}
  <g id="jumpers"></g><g id="wires"></g><g id="comps"></g>`;
}
svg.innerHTML = staticBoard();
function placeLCD() {
  const r = $('bench').getBoundingClientRect(), k = r.width / 1100;
  Object.assign($('lcd').style, { left: 80 * k + 'px', top: 89 * k + 'px', width: 480 * k + 'px', height: 272 * k + 'px' });
  Object.assign($('lcdmsg').style, { left: 80 * k + 'px', top: (89 + 120) * k + 'px', width: 480 * k + 'px' });
}
const ro = new ResizeObserver(() => { placeLCD(); drawPlot(); drawScope(); }); ro.observe($('bench')); ro.observe($('plot')); ro.observe($('scope'));

// ---------------------------------------------------------------- composants
const TYPES = {
  led: { label: 'LED', icon: '💡', size: [44, 70] },
  button: { label: 'Bouton poussoir', icon: '🔘', size: [54, 70] },
  pot: { label: 'Potentiomètre', icon: '🎚️', size: [70, 86] },
  vl53: { label: 'VL53L5CX', desc: 'télémètre laser multizone (ToF)', icon: '📡', size: [130, 78], i2c: 0x29 },
  lsm: { label: 'LSM6DSO', desc: 'centrale inertielle 6 axes (accéléro + gyro)', icon: '🧭', size: [110, 70], i2c: 0x6A },
  mpu: { label: 'MPU-6050', desc: 'centrale inertielle 6 axes (accéléro + gyro)', icon: '🌀', size: [110, 70], i2c: 0x68 },
  motor: { label: 'Hacheur + moteur', icon: '⚙️', size: [230, 118] },
  rgb: { label: 'Bandeau 3 LED RGB', icon: '🌈', size: [232, 66] },
  serial6: { label: 'Module série (USART6)', icon: '📨', size: [156, 78] },
  spi595: { label: 'Afficheur 8 LED (SPI2 · 74HC595)', icon: '🔆', size: [196, 82] },
  mcp4822: { label: 'DAC MCP4822 (SPI2)', icon: '〰️', size: [196, 86] },
};
// Composants branchés sur le bus SPI2 (un seul à la fois : un seul CS modélisé).
const SPIDEV = ['spi595', 'mcp4822'];
const SPI_CS = { spi595: 'D10', mcp4822: 'D8' };   // CS (logiciel, actif bas) par défaut de chaque périphérique SPI2
const MODES = { serie: 'Hacheur série (1 quadrant)', hdir: 'Pont en H : PWM + sens', h2: 'Pont en H : 2 PWM (IN1, IN2)' };
const RGBK = ['r1', 'g1', 'b1', 'r2', 'g2', 'b2', 'r3', 'g3', 'b3'];
const motors = new Map();   // id du composant -> modèle DCMotor
const firstMotor = () => { const c = comps.find((x) => x.type === 'motor'); return c ? motors.get(c.id) : null; };
const MPINK = { serie: ['pwm'], hdir: ['pwm', 'dir'], h2: ['in1', 'in2'] };
const MLAB = { pwm: 'PWM', dir: 'SENS', in1: 'IN1', in2: 'IN2', encA: 'A', encB: 'B', tachy: 'TACHY', cur: 'I' };
const pinOf = (n) => (n && PIN[n] ? { port: PIN[n].port, bit: PIN[n].bit } : null);
const LEDCOL = { rouge: '#ff3b30', vert: '#3dff7a', jaune: '#ffd60a', bleu: '#3a8bff', blanc: '#ffffff' };
let comps = [], selId = null, nextId = 1;

// ---- cavaliers broche-à-broche sur le connecteur Arduino ----
let jumpers = [];                 // [{a,b}] : noms de broches (D0..D15, A0..A5)
let pendingPin = null;            // première broche cliquée d'un cavalier en cours
const SPI_MISO = 'D12', SPI_MOSI = 'D11';   // PB14 / PB15
const U6_RX = 'D0', U6_TX = 'D1';           // PC7 / PC6
const RAIL = { '3V3': 1, '5V': 1, GND: 0, GND2: 0 };   // broches d'alimentation : niveau logique fixe
function isPinName(n) { return !!(PIN[n] || RAIL[n] !== undefined); }
function hasJumper(a, b) { return jumpers.some((j) => (j.a === a && j.b === b) || (j.a === b && j.b === a)); }
function togglePinJumper(name) {
  if (pendingPin === null) { pendingPin = name; renderJumpers(); return; }
  if (pendingPin === name) { pendingPin = null; renderJumpers(); return; }   // re-clic : annule
  if (!hasJumper(pendingPin, name)) jumpers.push({ a: pendingPin, b: name });
  pendingPin = null;
  applyAll(); renderJumpers(); save();
}
function removeJumper(i) { jumpers.splice(i, 1); applyAll(); renderJumpers(); save(); }

function newComp(type, opts = {}) {
  const c = { id: nextId++, type, x: 720, y: 60 + (comps.length % 7) * 88, ...opts };
  if (type === 'led') { c.pin ??= 'D9'; c.color ??= 'rouge'; }
  if (type === 'button') { c.pin ??= 'D2'; c.wire ??= 'gnd'; }
  if (type === 'pot') { c.pin ??= 'A0'; c.volts ??= 1.65; }
  if (type === 'motor') Object.assign(c, { mode: 'hdir', pwm: 'D10', dir: 'D7', in1: 'D10', in2: 'D11', encA: 'D1', encB: 'D0', tachy: 'A1', cur: '', E: 12, Cr: 0, ppr: 48, ...opts });
  if (type === 'rgb') Object.assign(c, { r1: 'D5', g1: 'D6', b1: 'D9', r2: 'D11', g2: 'D8', b2: 'A3', r3: 'A2', g3: 'A4', b3: 'A5', common: 'cathode', ...opts });
  if (type === 'serial6') { c.period ??= 1000; c.msg ??= 'CAPTEUR=123'; c.send ??= true; }
  if (type === 'spi595') { c._byte ??= 0; c.cs ??= SPI_CS.spi595; }
  if (type === 'mcp4822') { c._va ??= 0; c._vb ??= 0; c._phase = 0; c.cs ??= SPI_CS.mcp4822; }
  return c;
}
function addComp(type, opts) {
  if (TYPES[type].i2c && comps.some((c) => c.type === type)) return;
  // Plusieurs périphériques SPI2 sont possibles : chacun a son propre CS. Si le nouveau
  // reprend le CS d'un périphérique existant, on lui en attribue un libre pour éviter le conflit.
  if (SPIDEV.includes(type) && !opts?.cs) {
    const used = new Set(comps.filter((c) => SPIDEV.includes(c.type)).map((c) => c.cs));
    if (used.has(SPI_CS[type])) { const free = ['D10', 'D8', 'D9', 'D7', 'D6', 'D5', 'D4', 'D3', 'D2'].find((p) => !used.has(p)); if (free) opts = { ...opts, cs: free }; }
  }
  const c = newComp(type, opts); comps.push(c); selId = c.id; applyAll(); renderComps(); renderList(); save();
}
function removeComp(id) {
  const c = comps.find((x) => x.id === id);
  comps = comps.filter((x) => x.id !== id);
  if (c) releaseComp(c);
  applyAll(); renderComps(); renderList(); save();
}
function releasePin(n) { const p = PIN[n]; if (p) { board.gpio[p.port].setExternal(p.bit, -1); board.gpio[p.port].analog[p.bit] = 0; } }
function releaseComp(c) {
  if (c.type === 'button' || c.type === 'pot') releasePin(c.pin);
  if (c.type === 'motor') ['encA', 'encB', 'tachy', 'cur'].forEach((k) => releasePin(c[k]));
}
function applyAll() {
  // capteurs I2C
  for (const t of ['vl53', 'lsm', 'mpu']) {
    const dev = board.sensors[t];
    if (comps.some((c) => c.type === t)) board.i2c1.attach(TYPES[t].i2c, dev); else board.i2c1.detach(TYPES[t].i2c);
  }
  // Périphériques SPI2 : chacun a son propre CS (logiciel, actif bas). Le transfert est
  // routé vers celui dont le CS est bas (dispatchSPI, lu en direct → un changement de CS
  // prend effet sans reconstruire). La boucle MISO↔MOSI par cavalier reste prioritaire.
  const hasSpi = comps.some((c) => SPIDEV.includes(c.type));
  board.spi2.dev = (hasSpi || hasJumper(SPI_MISO, SPI_MOSI)) ? { xfer: dispatchSPI } : null;
  // Avertit si deux périphériques SPI2 partagent le même CS (sélection ambiguë).
  const csList = comps.filter((c) => SPIDEV.includes(c.type)).map((c) => c.cs);
  if (new Set(csList).size < csList.length) addWarn('Deux périphériques SPI2 partagent le même CS : donne-leur des CS différents dans l’onglet Composants.');
  board._uart6Echo = hasJumper(U6_TX, U6_RX);           // cavalier D1<->D0 : écho matériel TX->RX
  for (const c of comps) applyComp(c);
  refreshScopeSources();                  // voies MCP4822 (VOUTA/VOUTB) dans le scope
  for (const id of [...motors.keys()]) if (!comps.some((c) => c.id === id)) motors.delete(id);
  board.extras = comps.filter((c) => c.type === 'motor').map((c) => motors.get(c.id));
}
// DAC MCP4822 : mot de 16 bits (MSB d'abord) sur 2 octets SPI.
// bit15 = canal (0 = A, 1 = B), bit13 = GA (1 = ×1, 0 = ×2), bit12 = SHDN (1 = actif),
// bits11:0 = donnée 12 bits. Vref interne = 2,048 V. Écriture seule (MISO = 0).
function mcp4822Xfer(c, b) {
  if (c._phase) {
    const word = ((c._b0 & 0xFF) << 8) | (b & 0xFF);
    const chan = (word >> 15) & 1, gain1x = (word >> 13) & 1, active = (word >> 12) & 1, data = word & 0x0FFF;
    const v = active ? (2.048 * data / 4096) * (gain1x ? 1 : 2) : 0;
    if (chan) c._vb = v; else c._va = v;
    c._xAt = board.time; c._phase = 0;
  } else { c._b0 = b & 0xFF; c._phase = 1; }
}
// CS actif (bas) : la broche est pilotée en sortie à l'état 0.
function csLow(name) { const p = PIN[name]; if (!p) return false; const o = board.gpio[p.port].outputState(p.bit); return o.driven && !o.on; }
// Route un octet SPI2 vers le périphérique sélectionné. Un seul périphérique : CS ignoré
// (compatibilité). Plusieurs : celui dont le CS est bas ; aucun sélectionné → rien.
function dispatchSPI(b) {
  if (hasJumper(SPI_MISO, SPI_MOSI)) return b & 0xFF;                 // boucle MISO<->MOSI (prioritaire)
  const devs = comps.filter((c) => SPIDEV.includes(c.type));
  if (!devs.length) return 0;
  const t = devs.length === 1 ? devs[0] : devs.find((c) => csLow(c.cs));
  if (!t) return 0;
  if (t.type === 'spi595') { t._byte = b & 0xFF; t._xAt = board.time; return 0; }
  mcp4822Xfer(t, b); return 0;
}
function applyComp(c) {
  if (c.type === 'motor') {
    let m = motors.get(c.id);
    if (!m) { m = new DCMotor(board); motors.set(c.id, m); }
    Object.assign(m, { mode: c.mode, E: +c.E, Cr: +c.Cr, ppr: +c.ppr });
    m.pins = {};
    for (const k of [...MPINK[c.mode], 'encA', 'encB', 'tachy', 'cur']) m.pins[k] = pinOf(c[k]);
    if (!m.pins.encA || !m.pins.encB) { m.pins.encA = m.pins.encB = null; }
    if (!board.extras.includes(m)) board.extras.push(m);
    return;
  }
  const p = PIN[c.pin]; if (!p) return;
  const g = board.gpio[p.port];
  if (c.type === 'button') g.setExternal(p.bit, c.pressed ? (c.wire === 'gnd' ? 0 : 1) : -1);
  if (c.type === 'pot') { g.analog[p.bit] = c.volts; g.setExternal(p.bit, c.volts > 1.65 ? 1 : 0); }
}
function compTerminals(c) {
  const [W, H] = TYPES[c.type].size;
  if (c.type === 'motor') {
    const ks = [...MPINK[c.mode], 'encA', 'encB', 'tachy', 'cur'].filter((k) => c[k]);
    const col = { pwm: '#ff6a3d', in1: '#ff6a3d', in2: '#e0a458', dir: '#e0a458', encA: '#7aa7ff', encB: '#5fd4d4', tachy: '#4cc38a', cur: '#d87ad8' };
    return ks.map((k, i) => ({ x: c.x + 18 + i * ((W - 36) / Math.max(1, ks.length - 1)), y: c.y + H, to: c[k], col: col[k], l: MLAB[k] }));
  }
  if (c.type === 'rgb') return RGBK.filter((k) => c[k]).map((k) => ({ x: c.x + 16 + RGBK.indexOf(k) * 25, y: c.y + H, to: c[k], col: { r: '#ff4d4d', g: '#3ddc6a', b: '#4d8dff' }[k[0]], l: k.toUpperCase() }));
  if (TYPES[c.type].i2c) return [{ x: c.x + 40, y: c.y + TYPES[c.type].size[1], to: 'D14', col: '#3a8bff', l: 'SDA' }, { x: c.x + 64, y: c.y + TYPES[c.type].size[1], to: 'D15', col: '#e0a458', l: 'SCL' }];
  if (c.type === 'serial6') return [{ x: c.x + 50, y: c.y + H, to: 'D1', col: '#e0a458', l: 'RXD←TX' }, { x: c.x + 106, y: c.y + H, to: 'D0', col: '#3a8bff', l: 'TXD→RX' }];
  if (c.type === 'spi595' || c.type === 'mcp4822') return [{ x: c.x + 40, y: c.y + H, to: 'D13', col: '#e0a458', l: 'SCK' }, { x: c.x + 98, y: c.y + H, to: 'D11', col: '#3a8bff', l: 'SDI' }, { x: c.x + 156, y: c.y + H, to: c.cs || 'D10', col: '#d87ad8', l: 'CS' }];
  const [w, h] = TYPES[c.type].size;
  return [{ x: c.x + w / 2, y: c.y + h, to: c.pin, col: c.type === 'led' ? '#ff6a3d' : c.type === 'pot' ? '#4cc38a' : '#d87ad8' }];
}
function compSVG(c) {
  const [w, h] = TYPES[c.type].size, sel = c.id === selId;
  let body = '';
  const frame = `<rect x="-6" y="-6" width="${w + 12}" height="${h + 12}" rx="8" fill="none" stroke="${sel ? '#e0a458' : 'transparent'}" stroke-dasharray="4 3"/>`;
  if (c.type === 'led') {
    const col = LEDCOL[c.color] || '#ff3b30';
    body = `<line x1="${w / 2 - 5}" y1="38" x2="${w / 2 - 5}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><line x1="${w / 2 + 5}" y1="38" x2="${w / 2 + 5}" y2="${h - 8}" stroke="#b9bcc2" stroke-width="2"/>
      <circle class="glow" cx="${w / 2}" cy="20" r="30" fill="url(#glow)" color="${col}" opacity="0"/>
      <path d="M${w / 2 - 12} 38 V18 a12 12 0 0 1 24 0 V38 Z" fill="${col}" opacity=".55" stroke="${col}"/>
      <rect x="${w / 2 - 15}" y="36" width="30" height="5" rx="2" fill="${col}" opacity=".7"/>
      <text x="${w / 2 + 20}" y="${h - 4}" font-size="9" fill="#8f8b83">GND</text>`;
  } else if (c.type === 'button') {
    body = `<rect x="4" y="6" width="${w - 8}" height="${w - 8}" rx="5" fill="#2b2e34" stroke="#4a4f58"/>
      <circle data-role="press" cx="${w / 2}" cy="${w / 2 + 2}" r="15" fill="${c.pressed ? '#9b1c1c' : '#d33'}" stroke="#7a1515" stroke-width="2" style="cursor:pointer"/>
      <line x1="${w / 2}" y1="${w - 2}" x2="${w / 2}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>
      <text x="${w / 2 + 6}" y="${h - 2}" font-size="9" fill="#8f8b83">${c.wire === 'gnd' ? '→ GND' : '→ 3V3'}</text>`;
  } else if (c.type === 'pot') {
    const ang = -135 + c.volts / 3.3 * 270;
    body = `<rect x="5" y="2" width="${w - 10}" height="${w - 10}" rx="8" fill="#2257a8" stroke="#163d78"/>
      <g data-role="knob" style="cursor:ns-resize" transform="rotate(${ang} ${w / 2} ${w / 2 - 3})"><circle cx="${w / 2}" cy="${w / 2 - 3}" r="20" fill="#d8dadf" stroke="#7c8089"/><rect x="${w / 2 - 2}" y="${w / 2 - 21}" width="4" height="14" rx="2" fill="#333"/></g>
      <line x1="${w / 2}" y1="${w - 8}" x2="${w / 2}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>
      <text x="${w / 2 + 6}" y="${h - 2}" font-size="10" fill="#e9e5dc">${fmt(c.volts, 2)} V</text>`;
  } else if (c.type === 'motor') {
    const t = compTerminals(c);
    body = `<rect x="0" y="0" width="108" height="78" rx="6" fill="#1f5c3a" stroke="#0d0d10"/>
      ${[0, 1, 2, 3, 4, 5].map((i) => `<rect x="${10 + i * 8}" y="8" width="5" height="34" fill="#2a2d33"/>`).join('')}<rect x="8" y="40" width="52" height="8" fill="#3a3e46"/>
      <rect x="66" y="12" width="32" height="22" rx="2" fill="#111"/><text x="82" y="27" text-anchor="middle" font-size="8" fill="#bbb">L298</text>
      <text x="54" y="64" text-anchor="middle" font-size="11" font-weight="600" fill="#fff">Hacheur ${c.mode === 'serie' ? 'série' : 'pont H'}</text>
      <text x="54" y="75" text-anchor="middle" font-size="9" fill="#cfe9d8">E = ${fmt(+c.E, 1)} V</text>
      <path d="M108 30 H126" stroke="#c33" stroke-width="2"/><path d="M108 44 H126" stroke="#222" stroke-width="2"/>
      <rect x="126" y="14" width="76" height="50" rx="8" fill="#9aa0a8" stroke="#555"/><rect x="126" y="14" width="10" height="50" rx="3" fill="#7d838b"/>
      <rect x="202" y="35" width="10" height="8" fill="#c9ccd1"/>
      <g class="rotor" transform="rotate(0 220 39)"><circle cx="220" cy="39" r="13" fill="#e8e3d6" stroke="#666"/><rect x="218" y="26" width="4" height="13" fill="#c33"/></g>
      <text class="minfo" x="126" y="82" font-size="10.5" fill="#e9e5dc">0 tr/min</text><text class="minfo2" x="126" y="96" font-size="9.5" fill="#a9a59c"></text>
      ${t.map((q) => `<line x1="${q.x - c.x}" y1="${h - 12}" x2="${q.x - c.x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><text x="${q.x - c.x}" y="${h + 12}" text-anchor="middle" font-size="9" fill="#8f8b83">${q.l}</text>`).join('')}`;
  } else if (c.type === 'rgb') {
    body = `<rect x="0" y="6" width="${w}" height="40" rx="5" fill="#15171a" stroke="#3a3e46"/>
      ${[0, 1, 2].map((i) => `<circle class="rgbglow" data-i="${i}" cx="${42 + i * 75}" cy="26" r="34" fill="url(#glow)" color="#fff" opacity="0"/>
        <rect x="${28 + i * 75}" y="12" width="28" height="28" rx="3" fill="#f2f0ea"/><circle class="rgbled" data-i="${i}" cx="${42 + i * 75}" cy="26" r="9" fill="#333"/>`).join('')}
      <text x="${w - 4}" y="60" text-anchor="end" font-size="9" fill="#8f8b83">${c.common === 'anode' ? 'anode commune (3V3)' : 'cathode commune (GND)'}</text>
      ${RGBK.map((k, i) => `<line x1="${16 + i * 25}" y1="46" x2="${16 + i * 25}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><text x="${16 + i * 25}" y="${h + 12}" text-anchor="middle" font-size="9" fill="#8f8b83">${k.toUpperCase()}</text>`).join('')}`;
  } else if (c.type === 'serial6') {
    const rx = esc((c._rxline || '').slice(-18));
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="#143a52" stroke="#0d0d10"/>
      <text x="8" y="18" font-size="11" font-weight="600" fill="#fff">Module série</text>
      <circle class="s6tx" cx="${w - 42}" cy="14" r="5" fill="#333"/><text x="${w - 34}" y="18" font-size="8" fill="#9fb4c4">émis</text>
      <circle class="s6rx" cx="${w - 42}" cy="30" r="5" fill="#333"/><text x="${w - 34}" y="34" font-size="8" fill="#9fb4c4">reçu MCU</text>
      <text x="8" y="36" font-size="9" fill="#bcd3e4">→ ${esc(c.send ? (c.period + ' ms') : 'arrêté')}</text>
      <text class="s6rxt" x="8" y="52" font-size="9" fill="#e9e5dc" font-family="monospace">${rx}</text>
      <line x1="50" y1="${h - 14}" x2="50" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><line x1="106" y1="${h - 14}" x2="106" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>
      <text x="50" y="${h + 12}" text-anchor="middle" font-size="9" fill="#8f8b83">D1</text><text x="106" y="${h + 12}" text-anchor="middle" font-size="9" fill="#8f8b83">D0</text>`;
  } else if (c.type === 'spi595') {
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="#3a2f12" stroke="#0d0d10"/>
      <text x="8" y="16" font-size="10" font-weight="600" fill="#fff">74HC595 · 8 LED</text>
      ${[7, 6, 5, 4, 3, 2, 1, 0].map((b, k) => `<circle class="s595" data-b="${b}" cx="${20 + k * 22}" cy="40" r="7" fill="#333" stroke="#111"/><text x="${20 + k * 22}" y="58" text-anchor="middle" font-size="7" fill="#8f8b83">${b}</text>`).join('')}
      ${[['40', 'SCK'], ['98', 'MOSI'], ['156', 'CS·' + (c.cs || 'D10')]].map(([x, l]) => `<line x1="${x}" y1="${h - 14}" x2="${x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><text x="${x}" y="${h + 12}" text-anchor="middle" font-size="9" fill="#8f8b83">${l}</text>`).join('')}`;
  } else if (c.type === 'mcp4822') {
    const bar = (v) => Math.round(Math.max(0, Math.min(1, v / 4.096)) * 120);
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="#143a2e" stroke="#0d0d10"/>
      <text x="8" y="16" font-size="10" font-weight="600" fill="#fff">MCP4822 · DAC 12 bits</text>
      <text x="8" y="37" font-size="9" fill="#bcd3e4">VOUTA</text>
      <rect x="46" y="28" width="120" height="10" rx="3" fill="#0d241c" stroke="#2a6b4e"/><rect class="mcpba" x="46" y="28" width="${bar(c._va)}" height="10" rx="3" fill="#3dff7a"/>
      <text class="mcpva" x="${w - 6}" y="37" text-anchor="end" font-size="9" fill="#e9e5dc">${fmt(c._va, 3)} V</text>
      <text x="8" y="57" font-size="9" fill="#bcd3e4">VOUTB</text>
      <rect x="46" y="48" width="120" height="10" rx="3" fill="#0d241c" stroke="#2a6b4e"/><rect class="mcpbb" x="46" y="48" width="${bar(c._vb)}" height="10" rx="3" fill="#3dff7a"/>
      <text class="mcpvb" x="${w - 6}" y="57" text-anchor="end" font-size="9" fill="#e9e5dc">${fmt(c._vb, 3)} V</text>
      ${[['33', 'A'], ['53', 'B']].map(([y, l]) => `<line x1="${w}" y1="${y}" x2="${w + 12}" y2="${y}" stroke="#b9bcc2" stroke-width="2"/><circle cx="${w + 12}" cy="${y}" r="4" fill="#3dff7a" stroke="#0d0d10"/><text x="${w + 12}" y="${+y - 7}" text-anchor="middle" font-size="8" fill="#8f8b83">${l}</text>`).join('')}
      ${[['40', 'SCK'], ['98', 'SDI'], ['156', 'CS·' + (c.cs || 'D8')]].map(([x, l]) => `<line x1="${x}" y1="${h - 14}" x2="${x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><text x="${x}" y="${h + 12}" text-anchor="middle" font-size="9" fill="#8f8b83">${l}</text>`).join('')}`;
  } else {
    const col = c.type === 'vl53' ? '#5b2b82' : c.type === 'lsm' ? '#1b4f8f' : '#1b5e4a';
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="${col}" stroke="#0d0d10"/>
      ${c.type === 'vl53' ? `<rect x="${w / 2 - 14}" y="14" width="28" height="18" rx="3" fill="#111"/><circle cx="${w / 2 - 6}" cy="23" r="4" fill="#3a2a55"/><circle cx="${w / 2 + 6}" cy="23" r="4" fill="#552a2a"/>` : `<rect x="${w / 2 - 11}" y="14" width="22" height="22" rx="2" fill="#111"/>`}
      <text x="${w / 2}" y="${h - 22}" text-anchor="middle" font-size="12" font-weight="600" fill="#fff">${TYPES[c.type].label}</text>
      <circle cx="40" cy="${h - 14}" r="3" fill="#c9a15b"/><circle cx="64" cy="${h - 14}" r="3" fill="#c9a15b"/>
      <line x1="40" y1="${h - 14}" x2="40" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><line x1="64" y1="${h - 14}" x2="64" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>
      <text x="34" y="${h + 12}" font-size="9" fill="#8f8b83">SDA</text><text x="58" y="${h + 12}" font-size="9" fill="#8f8b83">SCL</text>`;
  }
  const lab = TYPES[c.type].i2c ? `0x${TYPES[c.type].i2c.toString(16)}` : c.type === 'motor' ? MODES[c.mode] : c.type === 'rgb' ? TYPES.rgb.label : c.type === 'serial6' ? 'USART6 · D0/D1' : (c.type === 'spi595' || c.type === 'mcp4822') ? 'SPI2 · D11/D13' : c.pin;
  return `<g class="comp" data-id="${c.id}" transform="translate(${c.x} ${c.y})" style="cursor:grab">${frame}${body}<text x="${w / 2}" y="-10" text-anchor="middle" font-size="11" fill="#cfcac0">${esc(lab)}</text></g>`;
}
function renderWires() {
  // fils orthogonaux arrondis : par la travée entre la carte et le connecteur (rangée D)
  // ou par le bas du connecteur (rangée A)
  let k = 0;
  $('wires').innerHTML = comps.flatMap((c) => compTerminals(c).map((t) => {
    const p = pinPos(t.to), top = t.to[0] === 'D', i = k++ % 6;
    const lane = top ? 466 + i * 3.5 : 684 + i * 2.5;
    const r = 10, sx = Math.sign(p.x - t.x) || 1, sy1 = Math.sign(lane - t.y) || 1, sy2 = Math.sign(p.y - lane) || 1;
    const d = Math.abs(p.x - t.x) < 2 * r
      ? `M${t.x} ${t.y} V${p.y}`
      : `M${t.x} ${t.y} V${lane - sy1 * r} Q${t.x} ${lane} ${t.x + sx * r} ${lane} H${p.x - sx * r} Q${p.x} ${lane} ${p.x} ${lane + sy2 * r} V${p.y}`;
    return `<path d="${d}" fill="none" stroke="#0b0c0e" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity=".6"/><path d="${d}" fill="none" stroke="${t.col}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${p.x}" cy="${p.y}" r="4" fill="${t.col}"/>`;
  })).join('');
}
function renderComps() { $('comps').innerHTML = comps.map(compSVG).join(''); renderWires(); }
// Cavaliers broche-à-broche : fil courbe cliquable (clic = retirer). La broche en
// attente est surlignée. Les fils descendent dans une travée basse pour rester lisibles.
function renderJumpers() {
  const g = $('jumpers'); if (!g) return;
  // Courbe de Bézier qui bombe vers la bande centrale du connecteur (entre les deux
  // rangées, y ≈ 575). L'enveloppe convexe garde le tracé dans la fenêtre du connecteur.
  const paths = jumpers.map((j, i) => {
    const a = pinPos(j.a), b = pinPos(j.b);
    const my = HDR.y + 83 + (i % 5) * 7;        // ~569..597, entre la rangée D (532) et A (618)
    const d = `M${a.x} ${a.y} C ${a.x} ${my} ${b.x} ${my} ${b.x} ${b.y}`;
    return `<g class="jumper" data-jumper="${i}" style="cursor:pointer">
      <path d="${d}" fill="none" stroke="#0b0c0e" stroke-width="7" stroke-linecap="round" opacity=".55"/>
      <path d="${d}" fill="none" stroke="#c678dd" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="1 7"/>
      <circle cx="${a.x}" cy="${a.y}" r="5" fill="#c678dd"/><circle cx="${b.x}" cy="${b.y}" r="5" fill="#c678dd"/></g>`;
  }).join('');
  const pend = pendingPin ? (() => { const p = pinPos(pendingPin); return `<circle cx="${p.x}" cy="${p.y}" r="13" fill="none" stroke="#c678dd" stroke-width="2.5"/>`; })() : '';
  g.innerHTML = paths + pend;
}

// déplacement, appui, bouton rotatif
let drag = null;
function svgPoint(e) { const r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left) * 1100 / r.width, y: (e.clientY - r.top) * 700 / r.height }; }
svg.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('.comp');
  if (e.target.closest('#btn-user')) { board.gpio[8].setExternal(11, 1); svg.setPointerCapture(e.pointerId); drag = { user: true }; return; }
  if (e.target.closest('#btn-reset')) { resetBoard(); return; }
  const jEl = e.target.closest('.jumper'); if (jEl) { removeJumper(+jEl.dataset.jumper); return; }
  const pinEl = e.target.closest('.pin'); if (pinEl) { togglePinJumper(pinEl.dataset.pin); return; }
  if (!g) return;
  const c = comps.find((x) => x.id === +g.dataset.id); if (!c) return;
  const role = e.target.dataset.role, pt = svgPoint(e);
  svg.setPointerCapture(e.pointerId);
  if (role === 'press') { c.pressed = true; applyComp(c); renderComps(); drag = { press: c }; return; }
  if (role === 'knob') { drag = { knob: c, y: pt.y, v: c.volts }; return; }
  if (selId !== c.id) { selId = c.id; renderComps(); renderList(); }
  drag = { c, dx: pt.x - c.x, dy: pt.y - c.y };
});
svg.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const pt = svgPoint(e);
  if (drag.knob) { drag.knob.volts = Math.max(0, Math.min(3.3, drag.v + (drag.y - pt.y) / 80)); applyComp(drag.knob); renderComps(); syncList(drag.knob); return; }
  if (drag.c) { drag.c.x = Math.max(0, Math.min(1100 - 60, pt.x - drag.dx)); drag.c.y = Math.max(10, Math.min(700 - 80, pt.y - drag.dy)); renderComps(); }
});
function endDrag() {
  if (!drag) return;
  if (drag.user) board.gpio[8].setExternal(11, 0);
  if (drag.press) { drag.press.pressed = false; applyComp(drag.press); renderComps(); }
  if (drag.c || drag.knob) save();
  drag = null;
}
svg.addEventListener('pointerup', endDrag); svg.addEventListener('pointercancel', endDrag);

// liste et réglages
const PINOPT = (sel, list) => list.map((n) => `<option ${n === sel ? 'selected' : ''} value="${n}">${n} · ${PIN[n].stm}${PIN[n].fn ? ' · ' + PIN[n].fn : ''}</option>`).join('');
const DIG = ARD.map((a) => a[0]);
$('addbar').innerHTML = Object.entries(TYPES).map(([k, t]) => { const h = t.desc ? `${t.label} — ${t.desc}` : t.label; return `<button class="addbtn" data-add="${k}" title="${h}" aria-label="Ajouter : ${h}">${t.icon || '▪'}</button>`; }).join('');
$('addbar').onclick = (e) => { const b = e.target.closest('[data-add]'); if (b) addComp(b.dataset.add); };
function renderList() {
  if (!comps.length) { $('complist').innerHTML = '<p class="hint">Aucun composant. Ajoutez une LED, un bouton, un potentiomètre ou les capteurs du drone.</p>'; return; }
  $('complist').innerHTML = comps.map((c) => {
    let ctl = '';
    if (c.type === 'led') ctl = `<div class="ctl"><label>Broche (anode)</label><select data-k="pin">${PINOPT(c.pin, DIG)}</select><span></span></div>
      <div class="ctl"><label>Couleur</label><select data-k="color">${Object.keys(LEDCOL).map((k) => `<option ${k === c.color ? 'selected' : ''}>${k}</option>`).join('')}</select><span></span></div>`;
    if (c.type === 'button') ctl = `<div class="ctl"><label>Broche</label><select data-k="pin">${PINOPT(c.pin, DIG)}</select><span></span></div>
      <div class="ctl"><label>Autre borne</label><select data-k="wire"><option value="gnd" ${c.wire === 'gnd' ? 'selected' : ''}>GND (rappel au + interne)</option><option value="3v3" ${c.wire === '3v3' ? 'selected' : ''}>3V3 (rappel au 0 V interne)</option></select><span></span></div>`;
    if (c.type === 'pot') ctl = `<div class="ctl"><label>Curseur sur</label><select data-k="pin">${PINOPT(c.pin, ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'])}</select><span></span></div>
      <div class="ctl"><label>Tension</label><input type="range" min="0" max="3.3" step="0.01" value="${c.volts}" data-k="volts"><output>${fmt(c.volts)} V</output></div>`;
    if (c.type === 'motor') {
      const any = (k, list, none = true) => `<select data-k="${k}">${none ? `<option value="" ${c[k] ? '' : 'selected'}>aucune</option>` : ''}${PINOPT(c[k], list)}</select>`;
      const AN = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
      ctl = `<div class="ctl"><label>Type</label><select data-k="mode">${Object.entries(MODES).map(([k, l]) => `<option value="${k}" ${k === c.mode ? 'selected' : ''}>${l}</option>`).join('')}</select><span></span></div>
        ${MPINK[c.mode].map((k) => `<div class="ctl"><label>${{ pwm: 'PWM (commande)', dir: 'Sens', in1: 'IN1 (PWM)', in2: 'IN2 (PWM)' }[k]}</label>${any(k, DIG, false)}<span></span></div>`).join('')}
        <div class="ctl"><label>Codeur voie A</label>${any('encA', DIG)}<span></span></div>
        <div class="ctl"><label>Codeur voie B</label>${any('encB', DIG)}<span></span></div>
        <div class="ctl"><label>Impulsions/tour</label><select data-k="ppr">${[12, 48, 100, 360, 500].map((n) => `<option ${n === +c.ppr ? 'selected' : ''}>${n}</option>`).join('')}</select><span></span></div>
        <div class="ctl"><label>Tachymètre</label>${any('tachy', AN)}<span></span></div>
        <div class="ctl"><label>Mesure de courant</label>${any('cur', AN)}<span></span></div>
        <div class="ctl"><label>Alimentation E</label><input type="range" min="5" max="24" step="0.5" value="${c.E}" data-k="E"><output>${fmt(+c.E, 1)} V</output></div>
        <div class="ctl"><label>Couple de charge</label><input type="range" min="0" max="0.1" step="0.001" value="${c.Cr}" data-k="Cr"><output>${fmt(c.Cr * 1000, 0)} mN·m</output></div>
        <div class="s" data-live="${c.id}"></div>`;
    }
    if (c.type === 'rgb') ctl = `${[0, 1, 2].map((i) => `<div class="ctl"><label>LED ${i + 1}</label><div class="row" style="gap:4px;flex-wrap:nowrap">${['r', 'g', 'b'].map((k) => `<select data-k="${k}${i + 1}" aria-label="${k.toUpperCase()}${i + 1}" style="min-width:0;flex:1">${DIG.map((n) => `<option ${n === c[k + (i + 1)] ? 'selected' : ''} value="${n}">${k.toUpperCase()} ${n}</option>`).join('')}</select>`).join('')}</div><span></span></div>`).join('')}
      <div class="ctl"><label>Montage</label><select data-k="common"><option value="cathode" ${c.common === 'cathode' ? 'selected' : ''}>cathode commune : allumée à 1</option><option value="anode" ${c.common === 'anode' ? 'selected' : ''}>anode commune : allumée à 0</option></select><span></span></div>
      <div class="s">Chaque composante suit le rapport cyclique de sa broche (PWM d'un timer ou sortie logique). Broches PWM conseillées : D5, D6, D8, D9, D10, D11, A2 à A5.</div>`;
    if (c.type === 'serial6') ctl = `<div class="ctl"><label>Émission périodique</label><input type="checkbox" data-k="send" ${c.send ? 'checked' : ''}><span></span></div>
      <div class="ctl"><label>Période (ms)</label><input type="number" min="50" step="50" value="${c.period}" data-k="period"><span></span></div>
      <div class="ctl"><label>Trame émise</label><input type="text" data-k="msg" value="${esc(c.msg)}"><span></span></div>
      <div class="s">Capteur série sur USART6 (D1 = PC6 = TX, D0 = PC7 = RX, 115200 bauds). Envoie « trame + CRLF » vers le MCU à la période indiquée ; le voyant « reçu MCU » s'allume quand le firmware émet. Les octets transitent aussi par le moniteur série (onglet USART6).</div>`;
    if (c.type === 'spi595') ctl = `<div class="ctl"><label>CS (actif bas)</label><select data-k="cs">${PINOPT(c.cs, DIG)}</select><span></span></div>
      <div class="s">Registre à décalage 74HC595 sur SPI2 (maître) : SCK = D13 (PI1), MOSI = D11 (PB15), CS piloté par logiciel sur la broche choisie. Chaque octet envoyé (CS bas) s'affiche sur les 8 LED (bit 7 à gauche). La ligne MISO renvoie 0. Les sorties <b>Q0 à Q7</b> sont sélectionnables comme voies de l'oscilloscope (groupe « Composants ») — niveau logique 0/3,3 V, QH′ série ≈ Q7.</div>`;
    if (c.type === 'mcp4822') ctl = `<div class="ctl"><label>CS (actif bas)</label><select data-k="cs">${PINOPT(c.cs, DIG)}</select><span></span></div>
      <div class="s">DAC MCP4822 (double 12 bits) sur SPI2 : SCK = D13, SDI = D11 (MOSI), CS piloté par logiciel sur la broche choisie. Trame 16 bits par voie — bit 15 = canal (0 = A, 1 = B), bit 13 = gain (1 = ×1, 0 = ×2), bit 12 = SHDN, bits 11:0 = valeur. Vref interne = 2,048 V → pleine échelle 2,048 V (×1) ou 4,096 V (×2). Écriture seule (MISO = 0). Les sorties <b>VOUTA</b> et <b>VOUTB</b> sont sélectionnables comme voies de l'oscilloscope (groupe « Composants »).</div>`;
    if (TYPES[c.type].i2c) ctl = `<div class="s">I2C1 : SDA = D14 (PB9), SCL = D15 (PB8), adresse 0x${TYPES[c.type].i2c.toString(16)} (8 bits : 0x${(TYPES[c.type].i2c * 2).toString(16)}).</div>`;
    return `<div class="card ${c.id === selId ? 'sel' : ''}" data-id="${c.id}"><div class="row"><span class="t">${TYPES[c.type].label}</span><button class="x" data-del="${c.id}" aria-label="Retirer">Retirer</button></div>${ctl}</div>`;
  }).join('');
}
function syncList(c) {
  const card = document.querySelector(`#complist .card[data-id="${c.id}"]`); if (!card) return;
  const r = card.querySelector('[data-k=volts]'); if (r) { r.value = c.volts; r.nextElementSibling.textContent = fmt(c.volts) + ' V'; }
}
$('complist').addEventListener('input', (e) => {
  const card = e.target.closest('.card'), k = e.target.dataset.k; if (!card || !k) return;
  const c = comps.find((x) => x.id === +card.dataset.id); if (!c) return;
  if (k === 'pin' || (c.type === 'motor' && MLAB[k])) releaseComp(c);
  if (e.target.type === 'checkbox') c[k] = e.target.checked;
  else c[k] = ['volts', 'E', 'Cr', 'ppr', 'period'].includes(k) ? parseFloat(e.target.value) : e.target.value;
  if (k === 'volts') e.target.nextElementSibling.textContent = fmt(c.volts) + ' V';
  if (k === 'E') e.target.nextElementSibling.textContent = fmt(c.E, 1) + ' V';
  if (k === 'Cr') e.target.nextElementSibling.textContent = fmt(c.Cr * 1000, 0) + ' mN·m';
  if (k === 'cs') applyAll();              // le routage SPI2 par CS doit être réévalué
  applyComp(c); renderComps(); save();
  if (k === 'mode') renderList();
});
$('complist').addEventListener('click', (e) => {
  const d = e.target.dataset.del; if (d) { removeComp(+d); return; }
  const card = e.target.closest('.card'); if (card && selId !== +card.dataset.id) { selId = +card.dataset.id; renderComps(); document.querySelectorAll('#complist .card').forEach((x) => x.classList.toggle('sel', x === card)); }
});

// ---------------------------------------------------------------- écran tactile
let touching = false;
function touchAt(e) { const r = $('lcd').getBoundingClientRect(); board.touch.setTouch((e.clientX - r.left) * 480 / r.width, (e.clientY - r.top) * 272 / r.height); }
$('lcd').addEventListener('pointerdown', (e) => { touching = true; $('lcd').setPointerCapture(e.pointerId); touchAt(e); });
$('lcd').addEventListener('pointermove', (e) => { if (touching) touchAt(e); });
const untouch = () => { if (touching) { touching = false; board.touch.setTouch(null); } };
$('lcd').addEventListener('pointerup', untouch); $('lcd').addEventListener('pointercancel', untouch);

// ---------------------------------------------------------------- scène du drone
const sc = board.scene;
const SCTL = [
  ['h0', 'Hauteur (départ)', 0.05, 4, 0.01, 'm'], ['vDesc', 'Vitesse de descente', 0.05, 2, 0.01, 'm/s'],
  ['amp', 'Amplitude', 0, 1, 0.01, 'm'], ['freq', 'Fréquence', 0.05, 3, 0.05, 'Hz'],
  ['roll', 'Roulis', -30, 30, 0.5, '°'], ['pitch', 'Tangage', -30, 30, 0.5, '°'], ['wobble', 'Balancement', 0, 10, 0.5, '°'],
  ['tofNoise', 'Bruit ToF (×)', 0, 5, 0.1, ''], ['imuNoise', 'Bruit IMU (×)', 0, 5, 0.1, ''], ['biasZ', 'Biais acc. z', -1, 1, 0.01, 'm/s²'],
];
$('scctl').innerHTML = SCTL.map(([k, l, mi, ma, st]) => `<div class="ctl"><label for="sc-${k}">${l}</label><input type="range" id="sc-${k}" min="${mi}" max="${ma}" step="${st}"><output id="sco-${k}"></output></div>`).join('');
function sceneGet(k) { return k === 'biasZ' ? sc.accBias[2] : sc[k]; }
function sceneSync() {
  for (const [k, , , , , u] of SCTL) { $('sc-' + k).value = sceneGet(k); $('sco-' + k).textContent = (+sceneGet(k)).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + (u ? ' ' + u : ''); }
  $('sc-mode').value = sc.mode; $('sc-radial').checked = sc.radial; $('sc-obst').checked = !!sc.obstacle;
}
$('scctl').addEventListener('input', (e) => {
  const k = e.target.id.slice(3), v = parseFloat(e.target.value);
  if (k === 'biasZ') sc.accBias[2] = v; else sc[k] = v;
  sceneSync(); save();
});
$('sc-mode').onchange = (e) => { sc.mode = e.target.value; sc.restart(board.time); save(); };
$('sc-restart').onclick = () => sc.restart(board.time);
$('sc-radial').onchange = (e) => { sc.radial = e.target.checked; save(); };
$('sc-obst').onchange = (e) => { sc.obstacle = e.target.checked ? { h: 0.25, x0: 0.05, x1: 0.6 } : null; save(); };
function sensorsPresent() { return comps.some((c) => c.type === 'vl53' || c.type === 'lsm' || c.type === 'mpu'); }
function drawScene() {
  const cv = $('scv'), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  const t = board.time, st = sc.state(t);
  g.fillStyle = '#121417'; g.fillRect(0, 0, W, H);
  // vue de côté
  const vw = 300, ground = H - 30, ppm = (ground - 40) / 4.2;
  g.fillStyle = '#2a241c'; g.fillRect(0, ground, vw, 30);
  g.strokeStyle = '#6b5a43'; g.beginPath(); g.moveTo(0, ground); g.lineTo(vw, ground); g.stroke();
  if (sc.obstacle) { g.fillStyle = '#5a4b37'; g.fillRect(vw / 2 + sc.obstacle.x0 * ppm, ground - sc.obstacle.h * ppm, (sc.obstacle.x1 - sc.obstacle.x0) * ppm, sc.obstacle.h * ppm); }
  const cx = vw / 2, cy = ground - st.h * ppm;
  const a = st.roll * Math.PI / 180;
  // rayons des colonnes de zones (±5,6° et ±16,9°)
  g.strokeStyle = 'rgba(255,106,61,.5)';
  for (const z of [-16.875, -5.625, 5.625, 16.875]) {
    const th = z * Math.PI / 180 + a, L = st.h * ppm / Math.max(0.2, Math.cos(th));
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.sin(th) * L, cy + Math.cos(th) * L); g.stroke();
  }
  g.save(); g.translate(cx, cy); g.rotate(-a);
  g.fillStyle = '#d8dadf'; g.fillRect(-46, -10, 92, 10); g.fillStyle = '#5b2b82'; g.fillRect(-9, 0, 18, 6);
  g.fillStyle = '#8f949c'; g.fillRect(-70, -16, 32, 4); g.fillRect(38, -16, 32, 4);
  g.restore();
  g.fillStyle = '#ece8df'; g.font = '13px "IBM Plex Mono", monospace';
  g.fillText(`h = ${fmt(st.h, 3)} m`, 10, 20); g.fillText(`v = ${fmt(st.v, 2)} m/s`, 10, 38); g.fillText(`a = ${fmt(st.a, 2)} m/s²`, 10, 56);
  // matrice vraie
  const vl = board.sensors.vl53, n = Math.round(Math.sqrt(vl.resolution)), d = vl.zones(t);
  const x0 = vw + 20, s = Math.min((W - x0 - 10) / n, (H - 40) / n), y0 = 26;
  g.fillStyle = '#a9a59c'; g.fillText(`zones ${n}×${n} (mm, vraies)`, x0, 16);
  for (let z = 0; z < n * n; z++) {
    const r = Math.floor(z / n), c = z % n;
    // affichage comme la scène vue du dessus : zone 0 en haut à droite
    const px = x0 + (n - 1 - c) * s, py = y0 + r * s;
    const v = d[z], k = isFinite(v) ? Math.max(0, Math.min(1, v / 4000)) : 1;
    g.fillStyle = `hsl(${20 + k * 190} 70% ${55 - k * 25}%)`; g.fillRect(px + 1, py + 1, s - 2, s - 2);
    g.fillStyle = '#111'; g.font = `${Math.max(9, s / 5)}px "IBM Plex Mono", monospace`;
    g.fillText(isFinite(v) && v < 4000 ? Math.round(v) : '—', px + 4, py + s / 2 + 4);
    g.fillStyle = 'rgba(0,0,0,.55)'; g.font = '9px "IBM Plex Mono", monospace'; g.fillText(z, px + 3, py + 10);
  }
  $('sctext').textContent = sensorsPresent() ? `Capteurs branchés : ${comps.filter((c) => TYPES[c.type].i2c).map((c) => TYPES[c.type].label).join(', ')}.` : 'Aucun capteur branché : ajoutez le VL53L5CX et une centrale inertielle (onglet Composants).';
}

// ---------------------------------------------------------------- firmware
let examples = [];
async function gunzip(b64) {
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const ds = new Blob([bin]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(ds).arrayBuffer());
}
const RECO = { '03_adc_pwm': ['pot', 'led'], '06_drone_capteurs': ['vl53', 'lsm'], '07_hacheur_moteur': ['pot', 'motor'], '08_bandeau_rgb': ['rgb'], '12_cmd_moteur_usart6': ['motor'], '13_moteur_duplex_usart6': ['motor'] };
function loadFirmware(bytes, name) {
  try {
    board.load(bytes, name);
  } catch (e) { banner('Impossible de charger ' + name + ' : ' + e.message); return false; }
  fwName = name; faultShown = false; banner(null);
  monNote(`\n— ${name} chargé (${board.firmware.format.toUpperCase()}, ${Math.round(board.firmware.size / 1024)} Ko en flash) —\n`);
  sc.restart(0);
  series.clear(); plotX = 0; plotDirty = true; scope.reset();
  applyAll();
  lastWall = performance.now();
  return true;
}
async function selectExample(id) {
  const ex = examples.find((x) => x.id === id); if (!ex) return;
  const bytes = await gunzip(ex.gz);
  for (const t of RECO[id] || []) {
    if (t === 'pot' && !comps.some((c) => c.type === 'pot' && c.pin === 'A0')) addComp('pot', { pin: 'A0', x: 990, y: 480 });
    else if (t === 'led' && !comps.some((c) => c.type === 'led' && c.pin === 'D9')) addComp('led', { pin: 'D9', x: 800, y: 170 });
    else if (t === 'motor' && !comps.some((c) => c.type === 'motor')) addComp('motor', { x: 700, y: 300 });
    else if (t === 'rgb' && !comps.some((c) => c.type === 'rgb')) addComp('rgb', { x: 700, y: 520 });
    else if (TYPES[t].i2c) addComp(t);
  }
  if (/_usart6$/.test(id) && SER.u6 && $('port')) { monPort = 'u6'; $('port').value = 'u6'; $('mon').textContent = SER.u6.text; }
  if (loadFirmware(bytes, ex.title)) { setRun(true); save(); }
}
$('fwsel').onchange = (e) => { if (e.target.value === '__file') $('file').click(); else selectExample(e.target.value); };
$('open').onclick = () => $('file').click();
async function openFile(f) {
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (loadFirmware(bytes, f.name)) { addOpt(f.name); setRun(true); }
}
function addOpt(name) {
  let o = [...$('fwsel').options].find((x) => x.value === '__user');
  if (!o) { o = new Option('', '__user'); $('fwsel').add(o, 0); }
  o.textContent = 'Fichier : ' + name; $('fwsel').value = '__user';
}
$('file').onchange = (e) => { const f = e.target.files[0]; if (f) openFile(f); e.target.value = ''; };
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) openFile(f); });

// ---------------------------------------------------------------- exécution
let lastWall = performance.now(), statWall = lastWall, statSim = 0, statInstr = 0, instrTotal = 0;
function setRun(on) {
  running = on && !!board.firmware;
  $('run').textContent = running ? '⏸ Pause' : '▶ Démarrer';
  $('run').classList.toggle('on', running);
  lastWall = performance.now();
}
$('run').onclick = () => { if (!board.firmware) { banner('Choisissez d\'abord un firmware.', true); return; } if (board.cpu.halted && !board.resetRequested) { resetBoard(); } setRun(!running); };
$('restart').onclick = () => { resetBoard(); setRun(true); };
$('clock').onchange = (e) => { board.cyclesPerInstr = 1; save(); };
function resetBoard() {
  if (!board.firmware) return;
  board.reset(); faultShown = false; banner(null);
  applyAll(); sc.restart(0); scope.reset();
  monNote('\n— reset —\n');
}
function step(now) {
  const wall = Math.min(100, now - lastWall); lastWall = now;
  if (running) {
    const rt = $('clock').value === 'rt';
    const target = board.time + wall / 1000;
    const t0 = performance.now(), budget = 11;
    try {
      while (board.time < target && performance.now() - t0 < budget) {
        instrTotal += board.runUntil(Math.min(target, board.time + 0.002), 4e6);
        scope.sample(board.time, readScope);
        if (board.cpu.halted || board.resetRequested) break;
      }
      if (rt) {
        if (board.time < target - 0.001) board.cyclesPerInstr = Math.min(64, board.cyclesPerInstr * 1.06);
        else if (performance.now() - t0 < budget * 0.5) board.cyclesPerInstr = Math.max(1, board.cyclesPerInstr * 0.97);
      } else board.cyclesPerInstr = 1;
      if (board.resetRequested) { const why = board.resetRequested; resetBoard(); addWarn('Reset : ' + why); }
      else if (board.cpu.halted) { setRun(false); const f = board.cpu.lastFault; banner(`Processeur arrêté : ${f ? f.reason : ''} — PC ${hex(board.cpu.pc)} ${symbolAt(board.symbols, board.cpu.pc) || ''}`); }
    } catch (e) {
      if (e instanceof SystemReset) { resetBoard(); addWarn('Reset logiciel (NVIC_SystemReset)'); }
      else if (e instanceof CpuHalt) { setRun(false); banner('Processeur arrêté : ' + e.message); }
      else { setRun(false); banner('Erreur du simulateur : ' + e.message + ' (PC ' + hex(board.cpu.pc) + ')'); console.error(e); }
    }
  }
  frameUI(now);
  requestAnimationFrame(step);
}
let lastLcd = 0, lastSlow = 0;
// Cavaliers : un rail (3V3/5V = 1, GND = 0) ou une sortie GPIO force l'entrée reliée.
// Les broches en AF (SPI/UART) ne sont pas « driven » comme GPIO → gérées à part
// (spi2.dev / écho UART). On relâche une broche dès qu'aucun cavalier ne la force.
let _jForced = new Set();
function applyJumperGPIO() {
  const forced = new Set();
  const force = (p, lvl) => { board.gpio[p.port].setExternal(p.bit, lvl); forced.add(p.name); };
  for (const j of jumpers) {
    const ra = RAIL[j.a], rb = RAIL[j.b], pa = PIN[j.a], pb = PIN[j.b];
    if (ra !== undefined && pb) force(pb, ra);              // rail -> broche
    else if (rb !== undefined && pa) force(pa, rb);         // broche -> rail
    else if (pa && pb) {                                    // broche <-> broche : sortie pilote entrée
      const oa = board.gpio[pa.port].outputState(pa.bit), ob = board.gpio[pb.port].outputState(pb.bit);
      if (oa.driven && !ob.driven) force(pb, oa.on);
      else if (ob.driven && !oa.driven) force(pa, ob.on);
    }
  }
  for (const name of _jForced) if (!forced.has(name)) { const p = PIN[name]; if (p) board.gpio[p.port].setExternal(p.bit, -1); }
  _jForced = forced;
}
function frameUI(now) {
  flushMonitor();
  if (jumpers.length || _jForced.size) applyJumperGPIO();
  if (board.fbDirty || now - lastLcd > 500 || touching) {
    board.fbDirty = false; lastLcd = now;
    const s = renderLCD(board, lcdBuf);
    lcdCtx.putImageData(lcdImg, 0, 0);
    $('lcdmsg').textContent = board.firmware ? (s.reason || '') : 'Aucun firmware chargé';
  }
  // LED de la carte et composants
  const ld = board.gpio[8].outputState(1).duty;
  $('ld1glow').setAttribute('opacity', ld.toFixed(2));
  for (const c of comps) if (c.type === 'led') {
    const p = PIN[c.pin], el = svg.querySelector(`.comp[data-id="${c.id}"] .glow`);
    if (p && el) { const o = board.gpio[p.port].outputState(p.bit); el.setAttribute('opacity', (o.driven ? o.duty : 0).toFixed(2)); }
  }
  const dtw = Math.min(0.1, (now - (frameUI.lw || now)) / 1000); frameUI.lw = now;
  for (const c of comps) {
    const g = svg.querySelector(`.comp[data-id="${c.id}"]`); if (!g) continue;
    if (c.type === 'rgb') {
      for (let i = 0; i < 3; i++) {
        const v = ['r', 'g', 'b'].map((k) => { const p = PIN[c[k + (i + 1)]]; if (!p) return 0; const o = board.gpio[p.port].outputState(p.bit); if (!o.driven) return 0; return c.common === 'anode' ? 1 - o.duty : o.duty; });
        const m = Math.max(...v), col = `rgb(${v.map((x) => Math.round(Math.sqrt(x) * 255)).join(',')})`;
        g.querySelector(`.rgbled[data-i="${i}"]`)?.setAttribute('fill', m > 0.004 ? col : '#333');
        const gl = g.querySelector(`.rgbglow[data-i="${i}"]`); if (gl) { gl.setAttribute('color', col); gl.setAttribute('opacity', Math.min(1, Math.sqrt(m) * 1.1).toFixed(2)); }
      }
    }
    if (c.type === 'motor') {
      const m = motors.get(c.id); if (!m) continue;
      // affichage ralenti (1 tour/s à 3000 tr/min) pour éviter l'effet stroboscopique
      c._ang = ((c._ang || 0) + (running ? m.rpm / 3000 * 360 * dtw : 0)) % 360;
      g.querySelector('.rotor')?.setAttribute('transform', `rotate(${c._ang.toFixed(1)} 220 39)`);
      const i1 = g.querySelector('.minfo'); if (i1) i1.textContent = `${Math.round(m.rpm)} tr/min`;
      const i2 = g.querySelector('.minfo2'); if (i2) i2.textContent = `U = ${fmt(m.u, 1)} V · I = ${fmt(m.i, 2)} A`;
    }
    if (c.type === 'serial6') {
      if (running && c.send && board.usart6.enabled && board.usart6.rxQueue.length < 64 &&
          board.time - (c._last || 0) >= Math.max(0.05, c.period / 1000)) {
        c._last = board.time; c._txAt = board.time;
        board.usart6.receive([...new TextEncoder().encode(String(c.msg) + '\r\n')]);
      }
      const lit = (t) => (t != null && board.time - t < 0.2) ? 1 : 0.15;
      g.querySelector('.s6tx')?.setAttribute('fill', lit(c._txAt) > 0.5 ? '#3dff7a' : '#333');
      g.querySelector('.s6rx')?.setAttribute('fill', lit(c._rxAt) > 0.5 ? '#ffd60a' : '#333');
      const rt = g.querySelector('.s6rxt'); if (rt) rt.textContent = (c._rxline || '').slice(-18);
    }
    if (c.type === 'spi595') {
      const byte = c._byte || 0;
      for (let i = 0; i < 8; i++) g.querySelector(`.s595[data-b="${i}"]`)?.setAttribute('fill', (byte >> i) & 1 ? '#ffd60a' : '#333');
    }
    if (c.type === 'mcp4822') {
      const bw = (v) => Math.round(Math.max(0, Math.min(1, v / 4.096)) * 120);
      g.querySelector('.mcpba')?.setAttribute('width', bw(c._va || 0));
      g.querySelector('.mcpbb')?.setAttribute('width', bw(c._vb || 0));
      const ta = g.querySelector('.mcpva'); if (ta) ta.textContent = fmt(c._va || 0, 3) + ' V';
      const tb = g.querySelector('.mcpvb'); if (tb) tb.textContent = fmt(c._vb || 0, 3) + ' V';
    }
  }
  if (plotDirty && now - (frameUI.lp || 0) > 60) { plotDirty = false; frameUI.lp = now; drawPlot(); }
  if ($('scope').style.display !== 'none' && now - (frameUI.lsc || 0) > 50) { frameUI.lsc = now; drawScope(); }
  if (now - lastSlow > 250) {
    lastSlow = now;
    $('st-time').innerHTML = `t = <b>${fmt(board.time, 3)} s</b>`;
    const dw = (now - statWall) / 1000;
    if (dw > 0.9) {
      const sp = (board.time - statSim) / dw, mips = (instrTotal - statInstr) / dw / 1e6;
      $('st-speed').innerHTML = running ? `vitesse <b>${Math.round(sp * 100)} %</b> · ${Math.round(board.cpuHz / 1e6)} MHz · ${fmt(mips, 0)} M instr/s` : 'en pause';
      statWall = now; statSim = board.time; statInstr = instrTotal;
    }
    if (document.querySelector('#p-scene.show')) drawScene();
    for (const c of comps) if (c.type === 'motor') {
      const el = document.querySelector(`[data-live="${c.id}"]`), m = motors.get(c.id);
      if (el && m) el.textContent = `Rapport cyclique ${fmt(m.alpha * 100, 0)} % · U moyenne ${fmt(m.u, 2)} V · I ${fmt(m.i, 3)} A · ${Math.round(m.rpm)} tr/min · couple ${fmt(m.k * m.i * 1000, 1)} mN·m`;
    }
    if (document.querySelector('#p-cpu.show')) showRegs();
  }
}
function showRegs() {
  const c = board.cpu, r = c.r;
  const fn = symbolAt(board.symbols, c.pc) || '?';
  const reg = [...Array(13).keys()].map((i) => `r${i}`.padEnd(4) + hex(r[i])).reduce((a, s, i) => a + s + (i % 2 ? '\n' : '   '), '');
  const act = []; for (let e = 16; e < c.active.length; e++) if (c.active[e]) act.push(e - 16);
  $('regs').textContent = `Firmware   ${fwName || '—'}
PC         ${hex(c.pc)}  ${fn}
SP (${c.currentStackIsPSP() ? 'PSP' : 'MSP'})   ${hex(r[13])}   LR ${hex(r[14])}
xPSR       ${hex(c.xpsr)}   mode ${c.ipsr ? 'handler (exception ' + c.ipsr + ')' : 'thread'}
PRIMASK ${c.primask}  BASEPRI 0x${c.basepri.toString(16)}  CONTROL ${c.control}
${reg}
SYSCLK     ${fmt(board.cpuHz / 1e6, 0)} MHz   cycles/instr. ${fmt(board.cyclesPerInstr, 1)}
IRQ actives ${act.length ? act.join(', ') : 'aucune'}
Instructions exécutées ${instrTotal.toLocaleString('fr-FR')}`;
}

// ---------------------------------------------------------------- état mémorisé
function snapshot() {
  return { comps: comps.map(({ pressed, ...c }) => c), jumpers: jumpers.map((j) => ({ ...j })), scene: { mode: sc.mode, h0: sc.h0, vDesc: sc.vDesc, amp: sc.amp, freq: sc.freq, roll: sc.roll, pitch: sc.pitch, wobble: sc.wobble, tofNoise: sc.tofNoise, imuNoise: sc.imuNoise, biasZ: sc.accBias[2], radial: sc.radial, obstacle: sc.obstacle }, clock: $('clock').value, ex: $('fwsel').value };
}
function save() { try { localStorage.setItem('stm32f746-sim', JSON.stringify(snapshot())); } catch {} }
window.claude?.hot?.snapshot?.(snapshot);
function restore(s) {
  if (!s) return false;
  if (Array.isArray(s.comps)) { comps = s.comps.filter((c) => TYPES[c.type]); nextId = Math.max(1, ...comps.map((c) => c.id + 1)); for (const c of comps) if (SPIDEV.includes(c.type)) c.cs ??= SPI_CS[c.type]; }
  if (Array.isArray(s.jumpers)) jumpers = s.jumpers.filter((j) => isPinName(j.a) && isPinName(j.b));
  if (s.scene) { const { biasZ, ...rest } = s.scene; Object.assign(sc, rest); sc.accBias[2] = biasZ || 0; }
  if (s.clock) $('clock').value = s.clock;
  return true;
}

async function boot(hot) {
  let st = hot && hot.comps ? hot : null;
  if (!st) try { st = JSON.parse(localStorage.getItem('stm32f746-sim')); } catch {}
  if (!restore(st)) {
    comps = [newComp('vl53', { x: 700, y: 40 }), newComp('lsm', { x: 870, y: 40 }), newComp('button', { pin: 'D2', x: 700, y: 170 }), newComp('led', { pin: 'D9', x: 800, y: 170 }), newComp('pot', { pin: 'A0', x: 990, y: 480 })];
    sc.mode = 'oscillation'; sc.h0 = 1.0;
  }
  applyAll(); buildScopeBar(); renderComps(); renderJumpers(); renderList(); sceneSync(); placeLCD();
  $('lcdmsg').textContent = 'Chargement des exemples…';
  requestAnimationFrame(step);
  try {
    const res = await fetch('examples.json');
    const total = +res.headers.get('content-length') || 0;
    const reader = res.body.getReader(); const chunks = []; let got = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; $('lcdmsg').textContent = `Chargement des exemples… ${Math.round(got / 1024)} Ko${total ? ' / ' + Math.round(total / 1024) + ' Ko' : ''}`; }
    examples = JSON.parse(new TextDecoder().decode(await new Blob(chunks).arrayBuffer()));
  } catch (e) { banner('Exemples indisponibles : ' + e.message + '. Ouvrez votre propre firmware.'); }
  $('fwsel').innerHTML = examples.map((x, i) => `<option value="${x.id}">Exemple ${i + 1} · ${esc(x.title)}</option>`).join('') + '<option value="__file">Ouvrir un fichier…</option>';
  const first = (st && examples.some((x) => x.id === st.ex)) ? st.ex : '05_lvgl';
  $('fwsel').value = first;
  await selectExample(first);
}
window.claude?.hot?.ready ? window.claude.hot.ready(boot) : boot(window.claude?.hot?.data);
