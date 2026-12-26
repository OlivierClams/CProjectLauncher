// Interface du simulateur : établi, boucle d'exécution, moniteur série, traceur, scène du drone.
import { Board, DCMotor } from './src/board.js';
import { renderLCD } from './src/lcd.js';
import { symbolAt } from './src/loader.js';
import { hex, SystemReset, CpuHalt } from './src/cpu.js';
import { networkUI } from './src/netui.js';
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
  for (const d of comps) { if (d.type === 'serial6') serial6OnTx(d, c); else if (d.type === 'dfplayer') dfplayerOnTx(d, c); }
};
// Octet émis par le MCU reçu par un module série : alimente la ligne affichée + voyant.
function serial6OnTx(d, c) {
  d._rxline = (c === 10 || c === 13) ? '' : (d._rxline || '') + String.fromCharCode(c);
  d._rxAt = board.time;
}
// DFPlayer Mini : décodage des trames série 10 octets 0x7E 0xFF 0x06 CMD FB PH PL CKH CKL 0xEF.
function dfplayerOnTx(d, c) {
  const b = d._df || (d._df = []);
  if (c === 0x7E) b.length = 0;                // début de trame
  b.push(c & 0xFF);
  if (b.length === 10 && b[0] === 0x7E && b[9] === 0xEF) { dfApply(d, b[3], (b[5] << 8) | b[6]); d._df = []; }
  else if (b.length > 10) d._df = [];
  d._dfAt = board.time;
}
// Audio réel : les MP3 chargés (carte SD virtuelle) sont joués sur les HP de l'ordinateur.
function dfAudio(d) {
  if (typeof Audio === 'undefined') return null;
  if (!d._audio) { d._audio = new Audio(); d._audio.addEventListener('ended', () => { if (!d._audio.loop && d.state === 'play') d.state = 'stop'; }); }
  return d._audio;
}
function dfVol(d) { const a = d._audio; if (a) a.volume = Math.max(0, Math.min(1, (d.vol || 0) / 30)); }
function dfPlayTrack(d, n) {
  const f = d._files && d._files[n - 1]; const a = dfAudio(d); if (!a) return;
  if (!f) { a.pause(); return; }                 // piste absente : rien à jouer (l'état reste « play »)
  a.src = f.url; a.loop = !!d.loop; a.currentTime = 0; dfVol(d); a.play().catch(() => {});
}
function dfApply(d, cmd, param) {
  switch (cmd) {
    case 0x03: case 0x12: case 0x13: case 0x14: case 0x0F: d.track = param || 1; d.state = 'play'; d.loop = false; dfPlayTrack(d, d.track); break;  // lire piste
    case 0x08: d.track = param || d.track || 1; d.state = 'play'; d.loop = true; dfPlayTrack(d, d.track); break;                                   // boucle
    case 0x06: d.vol = Math.max(0, Math.min(30, param)); dfVol(d); break;                                     // volume absolu
    case 0x04: d.vol = Math.min(30, (d.vol || 0) + 1); dfVol(d); break;                                       // volume +
    case 0x05: d.vol = Math.max(0, (d.vol || 0) - 1); dfVol(d); break;                                        // volume -
    case 0x0D: d.state = 'play'; { const a = dfAudio(d); if (a) (a.src ? a.play().catch(() => {}) : dfPlayTrack(d, d.track || 1)); } break;        // lecture/reprise
    case 0x0E: d.state = 'pause'; d._audio && d._audio.pause(); break;                                        // pause
    case 0x16: d.state = 'stop'; d.track = 0; if (d._audio) { d._audio.pause(); d._audio.currentTime = 0; } break;  // stop
    case 0x01: d.track = (d.track || 0) + 1; d.state = 'play'; dfPlayTrack(d, d.track); break;                // suivant
    case 0x02: d.track = Math.max(1, (d.track || 1) - 1); d.state = 'play'; dfPlayTrack(d, d.track); break;   // précédent
  }
  d._cmdAt = board.time; d._lastCmd = cmd;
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
  const dacs = comps.filter((c) => c.type === 'mcp4822'), mDac = dacs.length > 1, out = [];
  for (const c of dacs) { const t = mDac ? ` #${c.id}` : ''; out.push([`dacA:${c.id}`, `MCP4822${t} VOUTA`], [`dacB:${c.id}`, `MCP4822${t} VOUTB`]); }
  return out;
}
// Tension (V) d'une source virtuelle, ou null si le nom n'en est pas une.
function sourceVoltage(name) {
  const m = /^dac([AB]):(\d+)$/.exec(name);
  if (m) { const c = comps.find((x) => x.id === +m[2] && x.type === 'mcp4822'); return c ? (m[1] === 'A' ? c._va : c._vb) || 0 : 0; }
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
  if (b.dataset.p === 'imu') imuRefresh();
});

// ---------------------------------------------------------------- dessin de l'établi
const svg = $('svg');
// Connecteur Arduino à droite de la carte (carte pleine taille à gauche).
// On respecte la disposition réelle de la STM32F746G-DISCO : regroupement par connecteur
// (CN6/CN5 = alim + analogiques, CN7/CN4 = numériques), nombre de broches et espacement
// relatif des connecteurs. Notation simple : nom Arduino + port STM32 (sans les fonctions).
const XA = 690, XD = 1045;       // colonnes des plots : alim/analogiques (CN6/CN5) et numériques (CN7/CN4) — écart ×2,5
const RROW = { D15: 50, D14: 72, D13: 138, D12: 160, D11: 182, D10: 204, D9: 226, D8: 248, D7: 292, D6: 314, D5: 336, D4: 358, D3: 380, D2: 402, D1: 424, D0: 446 };
// La colonne alim/analogique (CN6/CN5) est décalée vers le bas : sur la vraie carte la colonne
// numérique (CN7/CN4) est plus haute et les deux colonnes s'alignent par le bas.
// Le bas du connecteur (rail CN4, y≈458) est aligné sur le bas de la carte (y=458).
const LROW = { '3V3': 202, '5V': 224, GND: 246, GND2: 268, A0: 334, A1: 356, A2: 378, A3: 400, A4: 422, A5: 444 };
function pinPos(name) {
  if (RROW[name] != null) return { x: XD, y: RROW[name] };
  if (LROW[name] != null) return { x: XA, y: LROW[name] };
  return { x: XD, y: 96 };
}
// Une broche : plot + nom Arduino et port STM32 empilés à droite (notation simple).
function pinRow(n, x, y, label, port, clickable, pwr) {
  const plot = `<rect x="${x - 10}" y="${y - 10}" width="20" height="20" rx="2.5" fill="#0c0d0f" stroke="#3a3e46"/><rect x="${x - 3.5}" y="${y - 3.5}" width="7" height="7" fill="${pwr ? '#9a8a6a' : '#c9a15b'}"/>`;
  const t1 = `<text x="${x + 15}" y="${y - (port ? 1 : -4)}" font-size="11" fill="${clickable ? '#e9e5dc' : '#6f655c'}">${label}</text>`;
  const t2 = port ? `<text x="${x + 15}" y="${y + 11}" font-size="9" fill="#8f8b83">${port}</text>` : '';
  const inner = `${plot}${t1}${t2}`;
  return clickable ? `<g class="pin" data-pin="${n}" style="cursor:pointer">${inner}</g>` : `<g>${inner}</g>`;
}
function staticBoard() {
  // Numériques (CN7 D15..D8 puis CN4 D7..D0), nom + port à droite du plot.
  const rPins = Object.keys(RROW).map((n) => pinRow(n, XD, RROW[n], n, PIN[n].stm, true, false)).join('');
  const rDec = [['AVDD', 94], ['GND', 116]].map(([t, y]) => pinRow(t, XD, y, t, '', false, false)).join('');
  // Analogiques (CN5) + alimentation (CN6) sur la colonne de gauche du bloc connecteur.
  const lAna = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'].map((n) => pinRow(n, XA, LROW[n], n, PIN[n].stm, true, false)).join('');
  const lPwr = [['3V3', 202], ['5V', 224], ['GND', 246], ['GND2', 268]].map(([n, y]) => pinRow(n, XA, y, n === 'GND2' ? 'GND' : n, '', true, true)).join('');
  const lDec = [['IOREF', 158], ['NRST', 180], ['VIN', 290]].map(([t, y]) => pinRow(t, XA, y, t, '', false, true)).join('');
  // Rails noirs des connecteurs + repères CNx (espacement relatif conforme à la carte réelle :
  // colonne numérique plus haute, colonnes alignées par le bas ; bas du connecteur aligné sur le bas de la carte).
  const rail = (x, y1, y2, lab) => `<rect x="${x - 13}" y="${y1}" width="26" height="${y2 - y1}" rx="4" fill="#0c0d10" stroke="#30343b"/><text x="${x}" y="${y1 - 6}" text-anchor="middle" font-size="11" font-weight="700" fill="#8f8b83">${lab}</text>`;
  const rails = rail(XD, 40, 260, 'CN7') + rail(XD, 282, 458, 'CN4') + rail(XA, 148, 302, 'CN6') + rail(XA, 324, 456, 'CN5');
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
  <g id="btn-stlink" style="cursor:pointer"><title>Analyseurs : afficher / masquer le moniteur série, le traceur et l'oscilloscope (plus de place pour l'établi)</title><rect x="54" y="0" width="66" height="62" rx="4" fill="transparent"/><text x="87" y="13" text-anchor="middle" font-size="14" font-weight="700" fill="#e0a458">Analyseurs</text><rect x="56" y="18" width="62" height="26" rx="3" fill="url(#metal)"/><text x="87" y="58" text-anchor="middle" font-size="10" fill="#8f8b83">ST-LINK USB</text></g>
  <g id="btn-eth" style="cursor:pointer"><title>Ethernet : ouvrir l'onglet Réseau (PC virtuel, sockets UDP/TCP, trames)</title><rect x="122" y="14" width="74" height="48" rx="4" fill="transparent"/><rect x="128" y="18" width="62" height="26" rx="3" fill="url(#metal)"/><rect id="ethlink" x="132" y="37" width="8" height="4" rx="1" fill="#1c3b25"/><rect id="ethact" x="178" y="37" width="8" height="4" rx="1" fill="#3b2e12"/><text x="159" y="58" text-anchor="middle" font-size="10" fill="#8f8b83">Ethernet</text></g>
  <rect x="58" y="68" width="524" height="314" rx="6" fill="#060708" stroke="#2c3036"/>
  <rect x="70" y="80" width="500" height="290" rx="2" fill="#0a0b0c"/>
  <text x="66" y="410" font-size="15" font-weight="700" fill="#e9e5dc" letter-spacing=".5">STM32F746G-DISCO</text>
  <text x="66" y="428" font-size="11" fill="#8f8b83">Cortex-M7 · 216 MHz · 1 Mo flash · 340 Ko RAM · SDRAM 8 Mo</text>
  <g id="btn-user" style="cursor:pointer"><rect x="590" y="96" width="44" height="44" rx="6" fill="#2a2d33" stroke="#4a4f58"/><circle cx="612" cy="118" r="13" fill="#2f6fe0" stroke="#173f8a" stroke-width="2"/><text x="612" y="156" text-anchor="middle" font-size="10.5" fill="#e9e5dc">USER</text></g>
  <g id="btn-reset" style="cursor:pointer"><rect x="590" y="172" width="44" height="44" rx="6" fill="#2a2d33" stroke="#4a4f58"/><circle cx="612" cy="194" r="13" fill="#111" stroke="#3a3a3a" stroke-width="2"/><text x="612" y="232" text-anchor="middle" font-size="10.5" fill="#e9e5dc">RESET</text></g>
  <rect x="603" y="262" width="18" height="10" rx="2" fill="#1c3b25"/><circle id="ld1glow" cx="612" cy="267" r="22" fill="url(#glow)" color="#3dff7a" opacity="0"/><text x="612" y="292" text-anchor="middle" font-size="10.5" fill="#e9e5dc">LD1</text>
  <rect x="603" y="318" width="18" height="10" rx="2" fill="#3b1c1c"/><circle cx="612" cy="323" r="16" fill="url(#glow)" color="#ff3b30" opacity=".6"/><text x="612" y="348" text-anchor="middle" font-size="10.5" fill="#e9e5dc">alim.</text>
  ${rails}${rPins}${rDec}${lAna}${lPwr}${lDec}
  <g id="jumpers"></g><g id="wires"></g><g id="comps"></g>`;
}
svg.innerHTML = staticBoard();
function placeLCD() {
  const r = $('bench').getBoundingClientRect(), k = r.width / 1100;
  Object.assign($('lcd').style, { left: 80 * k + 'px', top: 89 * k + 'px', width: 480 * k + 'px', height: 272 * k + 'px' });
  Object.assign($('lcdmsg').style, { left: 80 * k + 'px', top: (89 + 120) * k + 'px', width: 480 * k + 'px' });
}
// Hauteur du viewBox de l'établi. Quand #bottom est masqué, l'établi s'allonge VERS LE BAS
// pour occuper la hauteur libérée : le haut (carte, connecteurs) reste à la même place et à
// la même taille (échelle largeur/1100 inchangée), seule la zone basse — celle des composants —
// s'agrandit. Quand #bottom est affiché, on revient au 1100×700 d'origine.
let benchH = 700;
function fitBench() {
  const bench = $('bench'), bw = $('benchwrap');
  let newH = 700;
  if (bw.classList.contains('monhidden')) {
    const W = bench.clientWidth;
    if (W) {
      const avail = window.innerHeight - bench.getBoundingClientRect().top - 16;
      newH = Math.max(700, Math.round(avail * 1100 / W));
    } else { newH = benchH; }
  }
  if (newH === benchH && svg.getAttribute('viewBox') === `0 0 1100 ${benchH}`) return;
  benchH = newH;
  bench.style.aspectRatio = `1100 / ${benchH}`;
  svg.setAttribute('viewBox', `0 0 1100 ${benchH}`);
}
const ro = new ResizeObserver(() => { fitBench(); placeLCD(); drawPlot(); drawScope(); });
ro.observe($('bench')); ro.observe($('plot')); ro.observe($('scope'));
window.addEventListener('resize', () => { fitBench(); placeLCD(); });

// ---------------------------------------------------------------- composants
// Icônes SVG des composants (rendu identique sur toutes les plateformes).
// Carte capteur (breakout) : couleur du PCB + puce + rangée de pastilles + repère XYZ.
const imuIcon = (c) => `<svg viewBox="0 0 30 24" width="36" height="29" fill="none"><rect x="2" y="2.5" width="26" height="19" rx="2.5" fill="${c}"/><rect x="11.5" y="8.5" width="7" height="7" rx="1" fill="#1b1b1b"/><g fill="#00000066">${[6, 10, 14, 18, 22].map((x) => `<circle cx="${x}" cy="19" r="1.1"/>`).join('')}</g><g stroke="#ffffffdd" stroke-width="1" stroke-linecap="round"><path d="M24 15v-4M24 15l-3 1.8M24 15l2.2-2.2"/></g></svg>`;
const ledIcon = `<svg viewBox="0 0 24 24" width="28" height="28"><path d="M7 11a5 5 0 0 1 10 0v3.2H7z" fill="#e05a4d"/><path d="M8.3 7.4a3.2 3.2 0 0 1 2-1.6" stroke="#ffffff88" stroke-width="1.1" fill="none" stroke-linecap="round"/><rect x="6.2" y="13.8" width="11.6" height="2.4" rx="1" fill="#e8a33d"/><rect x="9" y="16" width="1.6" height="6" rx=".7" fill="#e8c23d"/><rect x="13.4" y="16" width="1.6" height="6" rx=".7" fill="#e8c23d"/></svg>`;
const dacIcon = `<svg viewBox="0 0 28 24" width="36" height="30" fill="none" stroke="#e9e5dc" stroke-width="1.6" stroke-linecap="round"><rect x="3.5" y="6" width="13" height="12" rx="1.5"/><path d="M6.5 6V3.6M10 6V3.6M6.5 18v2.4M10 18v2.4"/>${[9, 12, 15].map((y) => `<path d="M3.5 ${y}h-1.6M16.5 ${y}h2.4"/>`).join('')}<text x="10" y="14" text-anchor="middle" font-size="5.6" font-weight="700" fill="#e9e5dc" stroke="none">DAC</text><path d="M19.5 12h5.5M22 9l3 3-3 3" stroke-linejoin="round"/></svg>`;
// VL53L5CX : télémètre laser ToF — cône IR émis (vert) + cône réfléchi (orange) vers une cible.
const vl53Icon = `<svg viewBox="0 0 32 24" width="40" height="30" fill="none"><rect x="28.5" y="2" width="2.6" height="20" rx="1" fill="#cfcac0"/><path d="M6 16 L29.5 9 L29.5 15 Z" fill="#2ecc71" opacity=".4"/><path d="M29.5 12 L6 5 L6 11 Z" fill="#e67e22" opacity=".4"/><path d="M6 16 L29.5 12" stroke="#27ae60" stroke-width="1"/><path d="M29.5 12 L6 8" stroke="#d35400" stroke-width="1"/><rect x="1.5" y="3" width="6" height="18" rx="1.5" fill="#2b2e34" stroke="#5a5f68"/><circle cx="4.5" cy="8" r="1.8" fill="#0b0c0e" stroke="#8a8e94" stroke-width=".7"/><circle cx="4.5" cy="16" r="1.8" fill="#0b0c0e" stroke="#8a8e94" stroke-width=".7"/></svg>`;
// Moteur à courant continu : symbole « M » dans un cercle, avec bout d'arbre.
const motorIcon = `<svg viewBox="0 0 28 24" width="34" height="29" fill="none"><circle cx="12.5" cy="12" r="9.5" fill="#3a3f47" stroke="#9a9ea6" stroke-width="1.4"/><rect x="21" y="10.3" width="6" height="3.4" rx="1" fill="#9a9ea6"/><text x="12.5" y="16.4" text-anchor="middle" font-size="12.5" font-weight="700" fill="#e9e5dc">M</text></svg>`;
// LED RGB traversante (4 pattes : R, commun +, G, B) — dôme translucide + collerette orange.
const rgbLedIcon = `<svg viewBox="0 0 24 32" width="30" height="40" fill="none"><path d="M5 14 V8 a7 7 0 0 1 14 0 V14 Z" fill="#e4e6e8" stroke="#c4c7cb" stroke-width=".6"/><ellipse cx="9.8" cy="7" rx="2.4" ry="3.4" fill="#f4f5f6" opacity=".7"/><ellipse cx="12" cy="14.3" rx="9" ry="2.6" fill="#e08a3c" stroke="#c6742a" stroke-width=".5"/><rect x="6.3" y="16" width="1.7" height="8.5" rx=".6" fill="#e03b2e"/><rect x="9.9" y="16" width="1.9" height="12" rx=".6" fill="#8a8e94"/><rect x="13.5" y="16" width="1.7" height="9.6" rx=".6" fill="#35c94a"/><rect x="17" y="16" width="1.7" height="8.5" rx=".6" fill="#2e6fe0"/></svg>`;
const uartIcon = `<svg viewBox="0 0 28 24" width="36" height="29" fill="none" stroke="#5aa9e6" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h9l9 8h3M24 16l-2.6-.5M24 16l-.5-2.6"/><path d="M3 16h9l9-8h3M24 8l-2.6.5M24 8l-.5 2.6"/></svg>`;
// DFPlayer Mini : module MP3 (PCB bleu + carte microSD + haut-parleur + note).
const dfplayerIcon = `<svg viewBox="0 0 30 24" width="36" height="29" fill="none"><rect x="2" y="3" width="26" height="18" rx="2" fill="#1f5c8a" stroke="#123a5c"/><rect x="4.5" y="6.5" width="8" height="11" rx="1" fill="#0c0c0e" stroke="#2a4a66"/><circle cx="21.5" cy="12" r="5.5" fill="#2a2d33" stroke="#7a8794" stroke-width="1"/><circle cx="21.5" cy="12" r="2" fill="#15171a"/><path d="M14.4 15 V8.4 l2.6 -0.6 V14" stroke="#e0a458" stroke-width="1.1" fill="none" stroke-linecap="round"/><circle cx="14" cy="15.2" r="1.1" fill="#e0a458"/><circle cx="17" cy="14.4" r="1.1" fill="#e0a458"/></svg>`;
// Joystick numérique : socle carré, manche rond, 4 flèches directionnelles.
const joystickIcon = `<svg viewBox="0 0 28 28" width="32" height="32" fill="none"><rect x="3" y="3" width="22" height="22" rx="5" fill="#2b2e34" stroke="#4a4f58"/><g fill="#8f8b83"><path d="M14 4.6 l2.3 3.1 h-4.6 z"/><path d="M14 23.4 l2.3 -3.1 h-4.6 z"/><path d="M4.6 14 l3.1 2.3 v-4.6 z"/><path d="M23.4 14 l-3.1 2.3 v-4.6 z"/></g><circle cx="14" cy="14" r="6" fill="#3a3f47" stroke="#8a8e94"/><circle cx="14" cy="14" r="2.6" fill="#d8dadf"/></svg>`;
// Ruban 5 LED RGB adressables (type WS2815)
const ws2815Icon = `<svg viewBox="0 0 40 16" width="38" height="15"><rect x="1" y="4" width="38" height="8" rx="2.5" fill="#15181c" stroke="#333"/>${[['#ff4d4d', 6], ['#4dff6a', 13], ['#4da6ff', 20], ['#ffd24d', 27], ['#ff4dd2', 34]].map(([c, x]) => `<circle cx="${x}" cy="8" r="2.7" fill="${c}"/>`).join('')}</svg>`;
// Interrupteur (switch) à bascule : état verrouillé on/off.
const switchIcon = `<svg viewBox="0 0 28 24" width="30" height="26" fill="none"><rect x="3" y="7" width="22" height="10" rx="5" fill="#2a6e3a" stroke="#1d4d28"/><circle cx="19" cy="12" r="6.5" fill="#d7d9dc" stroke="#8a8e94"/></svg>`;
const TYPES = {
  led: { label: 'LED', fam: 'tor', icon: ledIcon, size: [44, 70] },
  button: { label: 'Bouton poussoir', fam: 'tor', icon: '🔘', size: [54, 70] },
  switch: { label: 'Interrupteur', fam: 'tor', icon: switchIcon, size: [60, 72] },
  joystick: { label: 'Joystick numérique', fam: 'tor', desc: '4 directions = 4 entrées TOR (actives à 0, rappel interne ↑) ; manche déplaçable à la souris', icon: joystickIcon, size: [120, 128] },
  pot: { label: 'Potentiomètre', fam: 'adc', icon: '🎚️', size: [70, 86] },
  vl53: { label: 'VL53L5CX', fam: 'i2c', desc: 'télémètre laser multizone (ToF)', icon: vl53Icon, size: [130, 78], i2c: 0x29 },
  lsm: { label: 'LSM6DSO', fam: 'i2c', desc: 'centrale inertielle 6 axes (accéléro + gyro)', icon: imuIcon('#c0392b'), size: [110, 70], i2c: 0x6A },
  minimu9: { label: 'Pololu MinIMU-9 v5', fam: 'i2c', desc: 'centrale 9 axes : LSM6DS33 (accéléro+gyro, 0x6B) + LIS3MDL (magnéto, 0x1E)', icon: imuIcon('#2e8b57'), size: [132, 74], i2c: 0x6B, i2c2: 0x1E },
  motor: { label: 'Hacheur + moteur', fam: 'pwm', icon: motorIcon, size: [230, 118] },
  rgb: { label: 'Bandeau 3 LED RGB', fam: 'pwm', icon: rgbLedIcon, size: [232, 66] },
  serial6: { label: 'Module série (USART6)', fam: 'uart', icon: uartIcon, size: [156, 78] },
  dfplayer: { label: 'DFPlayer Mini (USART6)', fam: 'uart', desc: 'lecteur MP3 microSD piloté en série (trames 10 octets 0x7E…0xEF)', icon: dfplayerIcon, size: [176, 92] },
  ws2815: { label: 'Ruban 5 LED RGB (SPI2 · WS2815)', fam: 'spi', desc: 'LED RGB adressables pilotées en SPI (encodage WS2812)', icon: ws2815Icon, size: [210, 72] },
  mcp4822: { label: 'DAC MCP4822 (SPI2)', fam: 'spi', icon: dacIcon, size: [130, 86] },
};
// Composants branchés sur le bus SPI2 (un seul à la fois : un seul CS modélisé).
const SPIDEV = ['ws2815', 'mcp4822'];
const SPI_CS = { ws2815: 'D10', mcp4822: 'D8' };   // CS (logiciel, actif bas) par défaut de chaque périphérique SPI2
const MODES = { serie: 'Hacheur série (1 quadrant)', hdir: 'Pont en H : PWM + sens', h2: 'Pont en H : 2 PWM (IN1, IN2)' };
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
  const c = { id: nextId++, type, x: 40 + (comps.length % 3) * 210, y: 495 + (Math.floor(comps.length / 3) % 2) * 100, ...opts };
  if (type === 'led') { c.pin ??= 'D9'; c.color ??= 'rouge'; }
  if (type === 'button') { c.pin ??= 'D2'; c.wire ??= 'gnd'; }
  if (type === 'switch') { c.pin ??= 'D4'; c.wire ??= 'gnd'; c.on ??= false; }
  if (type === 'pot') { c.pin ??= 'A0'; c.volts ??= 1.65; }
  if (type === 'motor') Object.assign(c, { mode: 'hdir', pwm: 'D10', dir: 'D7', in1: 'D10', in2: 'D11', encA: 'D1', encB: 'D0', tachy: 'A1', cur: '', E: 12, Cr: 0, ppr: 48, ...opts });
  if (type === 'rgb') Object.assign(c, { pinR: 'D5', pinG: 'D6', pinB: 'D9', common: 'anode', ...opts });
  if (type === 'serial6') { c.period ??= 1000; c.msg ??= 'CAPTEUR=123'; c.send ??= true; }
  if (type === 'dfplayer') { c.vol ??= 20; c.track ??= 0; c.state ??= 'stop'; }
  if (type === 'joystick') { c.pinUp ??= 'D2'; c.pinDown ??= 'D3'; c.pinLeft ??= 'D4'; c.pinRight ??= 'D5'; c.wire ??= 'gnd'; }
  if (type === 'ws2815') { c._pix ??= [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]; c.cs ??= SPI_CS.ws2815; ws2815Reset(c); }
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
  if (c) { releaseComp(c); if (c._audio) c._audio.pause(); (c._files || []).forEach((f) => URL.revokeObjectURL(f.url)); }
  applyAll(); renderComps(); renderList(); save();
}
function releasePin(n) { const p = PIN[n]; if (p) { board.gpio[p.port].setExternal(p.bit, -1); board.gpio[p.port].analog[p.bit] = 0; } }
function releaseComp(c) {
  if (c.type === 'button' || c.type === 'switch' || c.type === 'pot') releasePin(c.pin);
  if (c.type === 'joystick') ['pinUp', 'pinDown', 'pinLeft', 'pinRight'].forEach((k) => releasePin(c[k]));
  if (c.type === 'motor') ['encA', 'encB', 'tachy', 'cur'].forEach((k) => releasePin(c[k]));
}
function applyAll() {
  // capteurs I2C
  for (const t of ['vl53', 'lsm']) {
    const dev = board.sensors[t];
    if (comps.some((c) => c.type === t)) board.i2c1.attach(TYPES[t].i2c, dev); else board.i2c1.detach(TYPES[t].i2c);
  }
  // Pololu MinIMU-9 v5 : deux puces sur I2C1 (LSM6DS33 @0x6B + LIS3MDL @0x1E)
  if (comps.some((c) => c.type === 'minimu9')) { board.i2c1.attach(0x6B, board.sensors.minimuImu); board.i2c1.attach(0x1E, board.sensors.minimuMag); }
  else { board.i2c1.detach(0x6B); board.i2c1.detach(0x1E); }
  // Périphériques SPI2 : chacun a son propre CS (logiciel, actif bas). Le transfert est
  // routé vers celui dont le CS est bas (dispatchSPI, lu en direct → un changement de CS
  // prend effet sans reconstruire). La boucle MISO↔MOSI par cavalier reste prioritaire.
  const hasSpi = comps.some((c) => SPIDEV.includes(c.type));
  board.spi2.dev = (hasSpi || hasJumper(SPI_MISO, SPI_MOSI)) ? { xfer: dispatchSPI } : null;
  // Avertit si deux périphériques SPI2 partagent le même CS (sélection ambiguë).
  const csList = comps.filter((c) => SPIDEV.includes(c.type)).map((c) => c.cs);
  if (new Set(csList).size < csList.length) addWarn('Deux périphériques SPI2 partagent le même CS : donne-leur des CS différents dans l’onglet Composants.');
  board._uart6Echo = hasJumper(U6_TX, U6_RX);           // cavalier D1<->D0 : écho matériel TX->RX
  for (const c of comps) { try { applyComp(c); } catch (e) { console.warn('applyComp ignoré pour', c.type, c.id, e); } }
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
// --- Ruban WS2815 piloté en SPI ---------------------------------------------
// Les LED adressables n'ont pas d'horloge : le firmware encode chaque bit WS sur 3 bits
// SPI (0b100 = 0, 0b110 = 1), 24 bits GRB par LED, envoyés sur MOSI. Le décodeur
// reconstruit les bits (milieu de chaque symbole de 3), 8 par couleur, 3 couleurs par
// LED, et verrouille l'affichage sur le « reset » (≥ 8 bits à 0). Ordre GRB.
function ws2815Reset(c) { c._bytes = []; c._acc = 0; c._accBits = 0; c._sym = 0; c._started = false; c._zero = 0; if (!c._pix) c._pix = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]; }
function ws2815Latch(c) { const px = []; for (let i = 0; i < 5; i++) { const o = i * 3; px.push([c._bytes[o + 1] || 0, c._bytes[o] || 0, c._bytes[o + 2] || 0]); } c._pix = px; }  // GRB -> RGB
function ws2815Bit(c, b) {
  if (b) c._zero = 0; else c._zero++;
  if (c._zero >= 8) { if (c._started) ws2815Latch(c); c._started = false; c._bytes = []; c._acc = 0; c._accBits = 0; c._sym = 0; return; }  // reset/latch
  if (!c._started) { if (!b) return; c._started = true; c._sym = 0; }
  if (c._sym === 1) { c._acc = ((c._acc << 1) | b) & 0xFF; if (++c._accBits === 8) { c._bytes.push(c._acc); c._acc = 0; c._accBits = 0; } }  // bit de données
  c._sym = (c._sym + 1) % 3;
}
function ws2815Xfer(c, byte) { if (c._sym === undefined) ws2815Reset(c); for (let i = 7; i >= 0; i--) ws2815Bit(c, (byte >> i) & 1); }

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
  if (t.type === 'ws2815') { ws2815Xfer(t, b); return 0; }
  mcp4822Xfer(t, b); return 0;
}
function applyComp(c) {
  if (c.type === 'motor') {
    if (!MODES[c.mode]) c.mode = 'serie';            // mode périmé d'une ancienne sauvegarde → défaut sûr
    let m = motors.get(c.id);
    if (!m) { m = new DCMotor(board); motors.set(c.id, m); }
    Object.assign(m, { mode: c.mode, E: +c.E, Cr: +c.Cr, ppr: +c.ppr });
    m.pins = {};
    for (const k of [...(MPINK[c.mode] || []), 'encA', 'encB', 'tachy', 'cur']) m.pins[k] = pinOf(c[k]);
    if (!m.pins.encA || !m.pins.encB) { m.pins.encA = m.pins.encB = null; }
    if (!board.extras.includes(m)) board.extras.push(m);
    return;
  }
  if (c.type === 'joystick') {
    const lvl = c.wire === 'gnd' ? 0 : 1;
    for (const [st, pk] of [['up', 'pinUp'], ['down', 'pinDown'], ['left', 'pinLeft'], ['right', 'pinRight']]) {
      const q = PIN[c[pk]]; if (!q) continue;
      board.gpio[q.port].setExternal(q.bit, c[st] ? lvl : -1);
    }
    return;
  }
  const p = PIN[c.pin]; if (!p) return;
  const g = board.gpio[p.port];
  if (c.type === 'button') g.setExternal(p.bit, c.pressed ? (c.wire === 'gnd' ? 0 : 1) : -1);
  if (c.type === 'switch') g.setExternal(p.bit, c.on ? (c.wire === 'gnd' ? 0 : 1) : -1);
  if (c.type === 'pot') { g.analog[p.bit] = c.volts; g.setExternal(p.bit, c.volts > 1.65 ? 1 : 0); }
}
// Rotation d'un point local (lx,ly) autour du centre d'une boîte W×H, cohérente avec le
// transform SVG rotate(rot, W/2, H/2) (angle horaire, y vers le bas).
function rotPt(lx, ly, rot, W, H) {
  const cx = W / 2, cy = H / 2, dx = lx - cx, dy = ly - cy;
  switch (((rot % 360) + 360) % 360) {
    case 90: return [cx - dy, cy + dx];
    case 180: return [cx - dx, cy - dy];
    case 270: return [cx + dy, cy - dx];
    default: return [cx + dx, cy + dy];
  }
}
// Rotation inverse d'un vecteur (delta écran → repère local du composant), pour que les
// commandes du joystick suivent la rotation du composant.
function invRotVec(vx, vy, rot) {
  switch (((rot % 360) + 360) % 360) {
    case 90: return [vy, -vx];
    case 180: return [-vx, -vy];
    case 270: return [-vy, vx];
    default: return [vx, vy];
  }
}
// Terminaux après rotation éventuelle du composant : on garde les mêmes broches cibles,
// seules les positions des départs de fils sont recalculées (les fils se réorganisent).
// Modules USART6 (série, DFPlayer) : pattes tournées avec le corps, noms en espace écran à côté
// (0°/180°) ou au-dessus (90°/270°) de la patte, hors du passage des fils.
const uartStubs = (xs, h) => xs.map((x) => `<line x1="${x}" y1="${h - 14}" x2="${x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>`).join('');
const uartNames = (xs, rot, w, h) => xs.map((x, i) => {
  const m = rotPt(x, h - 7, rot, w, h), v = rot % 180 !== 0;
  return `<text x="${m[0] + (v ? 0 : 4)}" y="${m[1] + (v ? -4 : 3)}" text-anchor="${v ? 'middle' : 'start'}" font-size="9" fill="#8f8b83">${['D0', 'D1'][i]}</text>`;
}).join('');
// Noms de broches en espace écran, hors du passage des fils : à côté de la patte (0°/180°, à gauche si side<0),
// au-dessus de la patte (90°/270°). pins : [{x, l, side}], root : ordonnée locale où la patte touche le corps.
const pinNames = (pins, rot, w, h, root = h - 14, size = 9) => pins.map((q) => {
  const m = rotPt(q.x, (root + h) / 2, rot, w, h), e = rotPt(q.x, root, rot, w, h), L = q.side < 0;
  const [x, y, a] = rot % 180 === 0 ? [m[0] + (L ? -4 : 4), m[1] + 3, L ? 'end' : 'start'] : rot === 90 ? [e[0] - 3, m[1] - 4, 'end'] : [e[0] + 3, m[1] - 4, 'start'];
  return `<text x="${x}" y="${y}" text-anchor="${a}" font-size="${size}"${q.col ? ' font-weight="700"' : ''} fill="${q.col || '#8f8b83'}">${q.l}</text>`;
}).join('');
// Range les liaisons d'un composant dans l'ordre du connecteur, pour que les fils s'emboîtent sans se croiser :
// de gauche à droite (à 0°), du plot le plus bas au plus haut, colonne alim/analogique en dernier.
const wireRank = (to) => { const q = pinPos(to); return (q.x === XA ? 0 : 1000) + q.y; };
const byWire = (list, key) => [...list].sort((a, b) => wireRank(key(b)) - wireRank(key(a)));
// Trame reçue du module série : 18 derniers caractères, sur 1 ligne (0°/180°) ou 2 lignes de 9 (90°/270°)
const s6Lines = (c) => { const t = (c._rxline || '').slice(-18); return (c.rot || 0) % 180 ? [t.slice(0, 9), t.slice(9)] : [t]; };
function compTerminals(c) {
  const t = compTerminalsRaw(c);
  if (!c.rot) return t;
  const [W, H] = TYPES[c.type].size;
  return t.map((q) => { const [rx, ry] = rotPt(q.x - c.x, q.y - c.y, c.rot, W, H); return { ...q, x: c.x + rx, y: c.y + ry }; });
}
function compTerminalsRaw(c) {
  const [W, H] = TYPES[c.type].size;
  if (c.type === 'motor') {
    const ks = byWire([...(MPINK[c.mode] || []), 'encA', 'encB', 'tachy', 'cur'].filter((k) => c[k]), (k) => c[k]);
    const col = { pwm: '#ff6a3d', in1: '#ff6a3d', in2: '#e0a458', dir: '#e0a458', encA: '#7aa7ff', encB: '#5fd4d4', tachy: '#4cc38a', cur: '#d87ad8' };
    const n = ks.length;   // broches réparties sur la LARGEUR DU BLOC VERT (x 0..108), pas sur tout le composant
    return ks.map((k, i) => ({ x: c.x + (n === 1 ? 54 : 10 + i * (88 / (n - 1))), y: c.y + H, to: c[k], col: col[k], l: MLAB[k] }));
  }
  if (c.type === 'rgb') { const ks = [['pinR', 'R', '#ff4d4d'], ['pinG', 'G', '#3ddc6a'], ['pinB', 'B', '#4d8dff']]; return ks.map(([k, l, col], i) => ({ x: c.x + 42 + i * 75, y: c.y + H, to: c[k], col, l })); }   // alignées sur le centre de chaque LED
  if (TYPES[c.type].i2c) return [{ x: c.x + 40, y: c.y + TYPES[c.type].size[1], to: 'D14', col: '#3a8bff', l: 'SDA' }, { x: c.x + 64, y: c.y + TYPES[c.type].size[1], to: 'D15', col: '#e0a458', l: 'SCL' }];
  if (c.type === 'serial6') return [{ x: c.x + 106, y: c.y + H, to: 'D1', col: '#e0a458', l: 'RXD←TX' }, { x: c.x + 50, y: c.y + H, to: 'D0', col: '#3a8bff', l: 'TXD→RX' }];
  if (c.type === 'dfplayer') return [{ x: c.x + 120, y: c.y + H, to: 'D1', col: '#e0a458', l: 'RX←TX' }, { x: c.x + 56, y: c.y + H, to: 'D0', col: '#3a8bff', l: 'TX→RX' }];
  if (c.type === 'joystick') { const ks = [['pinUp', '↑'], ['pinDown', '↓'], ['pinLeft', '←'], ['pinRight', '→']]; return byWire(ks, ([k]) => c[k]).map(([k, l], i) => ({ x: c.x + 16 + i * ((W - 32) / 3), y: c.y + H, to: c[k], col: '#d87ad8', l })); }
  if (c.type === 'ws2815' || c.type === 'mcp4822') {
    const ws = c.type === 'ws2815', xs = ws ? [40, 98, 156] : [26, 65, 104], cs = c.cs || (ws ? 'D10' : 'D8');
    return byWire([{ to: 'D13', col: '#e0a458', l: 'SCK' }, { to: 'D11', col: '#3a8bff', l: ws ? 'DIN' : 'SDI' }, { to: cs, col: '#d87ad8', l: 'CS·' + cs }], (q) => q.to)
      .map((q, i) => ({ ...q, x: c.x + xs[i], y: c.y + H }));
  }
  if (c.type === 'led') return [{ x: c.x + W / 2 - 5, y: c.y + H, to: c.pin, col: '#ff6a3d' }];   // patte la plus longue (anode)
  const [w, h] = TYPES[c.type].size;
  return [{ x: c.x + w / 2, y: c.y + h, to: c.pin, col: c.type === 'led' ? '#ff6a3d' : c.type === 'pot' ? '#4cc38a' : '#d87ad8' }];
}
function compSVG(c) {
  const [w, h] = TYPES[c.type].size, sel = c.id === selId;
  const rot = c.rot || 0;
  let body = '';
  let overlay = '';   // textes placés en espace écran (hors groupe tourné) : restent empilés et lisibles
  const frame = `<rect x="-6" y="-6" width="${w + 12}" height="${h + 12}" rx="8" fill="none" stroke="${sel ? '#e0a458' : 'transparent'}" stroke-dasharray="4 3"/>`;
  if (c.type === 'led') {
    const col = LEDCOL[c.color] || '#ff3b30';
    body = `<line x1="${w / 2 - 5}" y1="38" x2="${w / 2 - 5}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><line x1="${w / 2 + 5}" y1="38" x2="${w / 2 + 5}" y2="${h - 8}" stroke="#b9bcc2" stroke-width="2"/>
      <circle class="glow" cx="${w / 2}" cy="20" r="30" fill="url(#glow)" color="${col}" opacity="0"/>
      <path d="M${w / 2 - 12} 38 V18 a12 12 0 0 1 24 0 V38 Z" fill="${col}" opacity=".55" stroke="${col}"/>
      <rect x="${w / 2 - 15}" y="36" width="30" height="5" rx="2" fill="${col}" opacity=".7"/>
      `;
  } else if (c.type === 'button') {
    body = `<rect x="4" y="6" width="${w - 8}" height="${w - 8}" rx="5" fill="#2b2e34" stroke="#4a4f58"/>
      <circle data-role="press" cx="${w / 2}" cy="${w / 2 + 2}" r="15" fill="${c.pressed ? '#9b1c1c' : '#d33'}" stroke="#7a1515" stroke-width="2" style="cursor:pointer"/>
      <line x1="${w / 2}" y1="${w - 2}" x2="${w / 2}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>`;
  } else if (c.type === 'switch') {
    const on = !!c.on;
    body = `<rect x="4" y="4" width="${w - 8}" height="34" rx="8" fill="#2b2e34" stroke="#4a4f58"/>
      <g data-role="toggle" style="cursor:pointer"><rect x="12" y="12" width="${w - 24}" height="18" rx="9" fill="${on ? '#2e8b57' : '#555a62'}" stroke="#20242a"/>
      <circle cx="${on ? w - 21 : 21}" cy="21" r="10" fill="#e9e5dc" stroke="#8a8e94"/></g>
      <line x1="${w / 2}" y1="38" x2="${w / 2}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>`;
  } else if (c.type === 'pot') {
    const ang = -135 + c.volts / 3.3 * 270;
    body = `<rect x="5" y="2" width="${w - 10}" height="${w - 10}" rx="8" fill="#2257a8" stroke="#163d78"/>
      <g data-role="knob" style="cursor:ns-resize" transform="rotate(${ang} ${w / 2} ${w / 2 - 3})"><circle cx="${w / 2}" cy="${w / 2 - 3}" r="20" fill="#d8dadf" stroke="#7c8089"/><rect x="${w / 2 - 2}" y="${w / 2 - 21}" width="4" height="14" rx="2" fill="#333"/></g>
      <line x1="${w / 2}" y1="${w - 8}" x2="${w / 2}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>
      `;
  } else if (c.type === 'motor') {
    const t = compTerminalsRaw(c);                 // positions BRUTES : la rotation du groupe écarte les broches
    const vert = rot % 180 !== 0, far = (i) => t.length > 4 && i % 2 === 1;
    body = `<rect x="-3" y="-4" width="240" height="87" rx="12" fill="none" stroke="#8a9790" stroke-width="1.5" opacity=".75"/>
      <rect x="0" y="0" width="108" height="78" rx="6" fill="#1f5c3a" stroke="#0d0d10"/>
      ${[0, 1, 2, 3, 4].map((i) => `<rect x="${20 + i * 7}" y="27" width="4" height="22" fill="#2a2d33"/>`).join('')}<rect x="18" y="47" width="36" height="6" fill="#3a3e46"/>
      <rect x="64" y="29" width="26" height="18" rx="2" fill="#111"/>
      <path d="M108 30 H126" stroke="#c33" stroke-width="2"/><path d="M108 44 H126" stroke="#222" stroke-width="2"/>
      <rect x="126" y="14" width="76" height="50" rx="8" fill="#9aa0a8" stroke="#555"/><rect x="126" y="14" width="10" height="50" rx="3" fill="#7d838b"/>
      <rect x="202" y="35" width="10" height="8" fill="#c9ccd1"/>
      <g class="rotor" transform="rotate(0 220 39)"><circle cx="220" cy="39" r="13" fill="#e8e3d6" stroke="#666"/><rect x="218" y="26" width="4" height="13" fill="#c33"/></g>
      ${t.map((q, i) => `<line x1="${q.x - c.x}" y1="${vert ? 84 : far(i) ? 97 : 106}" x2="${q.x - c.x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>`).join('')}`;
    // Noms : au-dessus de chaque patte à 90°, en dessous à 270° ; à 0°/180° entre corps et patte, sur 2 rangées si serrés
    const names = t.map((q, i) => { const m = rotPt(q.x - c.x, vert ? 101 : 118, rot, w, h);
      return `<text x="${m[0]}" y="${rot === 90 ? m[1] - 3 : rot === 270 ? m[1] + 9 : rot === 0 ? (far(i) ? 94.5 : 104) : (far(i) ? 31 : 21.5)}" text-anchor="middle" font-size="9" fill="#8f8b83">${q.l}</text>`; }).join('');
    // Textes placés par rapport aux bords RÉELS des rectangles tournés (espace écran) : « Hacheur » en haut du vert,
    // « E » en bas dans le vert, vitesse + tension/courant dans le gris, « L298 » centré dans le rectangle noir.
    const cX = (x0, y0, x1, y1) => rotPt((x0 + x1) / 2, (y0 + y1) / 2, rot, w, h)[0];
    const edgeY = (x0, y0, x1, y1, top) => { const ys = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map((p) => rotPt(p[0], p[1], rot, w, h)[1]); return top ? Math.min(...ys) : Math.max(...ys); };
    const gX = cX(3, 3, 105, 75), gTop = edgeY(3, 3, 105, 75, true), gBot = edgeY(3, 3, 105, 75, false);
    const sX = cX(136, 16, 202, 62), sTop = edgeY(136, 16, 202, 62, true);
    const bX = rotPt(77, 38, rot, w, h);
    overlay = names + `<text x="${bX[0]}" y="${bX[1]}" text-anchor="middle" dominant-baseline="central" font-size="${vert ? 6.5 : 8}" fill="#bbb">L298</text>
      <text x="${gX}" y="${gTop + (vert ? 11 : 13)}" text-anchor="middle" font-size="10" font-weight="600" fill="#fff">Hacheur ${c.mode === 'serie' ? 'série' : 'pont H'}</text>
      <text x="${gX}" y="${gBot - (vert ? 4 : 6)}" text-anchor="middle" font-size="9" fill="#cfe9d8">E = ${fmt(+c.E, 1)} V</text>
      <text class="minfo" x="${sX}" y="${sTop + 15}" text-anchor="middle" font-size="10" font-weight="600" fill="#16181c">0 tr/min</text>
      ${vert
        ? `<text class="minfo2" x="${sX}" y="${sTop + 30}" text-anchor="middle" font-size="9" fill="#2a2d33"></text><text class="minfo3" x="${sX}" y="${sTop + 44}" text-anchor="middle" font-size="9" fill="#2a2d33"></text>`
        : `<text class="minfo2" x="${sX}" y="${sTop + 29}" text-anchor="middle" font-size="8.5" fill="#2a2d33"></text>`}`;
  } else if (c.type === 'rgb') {
    body = `<rect x="0" y="6" width="${w}" height="40" rx="5" fill="#15171a" stroke="#3a3e46"/>
      ${(() => { const lsy = 10; return [0, 1, 2].map((i) => `<circle class="rgbglow" data-i="${i}" cx="${42 + i * 75}" cy="${24 + lsy}" r="32" fill="url(#glow)" color="#fff" opacity="0"/>
        <rect x="${28 + i * 75}" y="${12 + lsy}" width="28" height="24" rx="3" fill="#f2f0ea"/><circle class="rgbled" data-i="${i}" cx="${42 + i * 75}" cy="${24 + lsy}" r="8.5" fill="#333"/><text x="${42 + i * 75}" y="${10 + lsy + (rot === 0 ? -4 : rot === 180 ? -8 : rot === 90 || rot === 270 ? -3 : 0)}" text-anchor="middle" font-size="7.5" fill="#8f8b83">L${i + 1}</text>`).join(''); })()}
      ${(() => { const [ldx, ldy] = rot === 0 ? [6, -20] : rot === 180 ? [-6, -20] : [0, 0]; return [['R', '#ff4d4d'], ['G', '#3ddc6a'], ['B', '#4d8dff']].map(([l, col], i) => { const x = 42 + i * 75; return `<line x1="${x}" y1="46" x2="${x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>${rot % 180 ? '' : `<text x="${x + ldx}" y="${h + 12 + ldy}" text-anchor="middle" font-size="10" font-weight="700" fill="${col}">${l}</text>`}`; }).join(''); })()}`;
    // « actif à 0/1 » placé par rapport au bord réel du rectangle (espace écran) : en haut à 0°, en bas sinon
    const cX = (x0, y0, x1, y1) => rotPt((x0 + x1) / 2, (y0 + y1) / 2, rot, w, h)[0];
    const edgeY = (x0, y0, x1, y1, top) => { const ys = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map((p) => rotPt(p[0], p[1], rot, w, h)[1]); return top ? Math.min(...ys) : Math.max(...ys); };
    // 0° : au-dessus du rectangle ; 180° : en-dessous ; 90°/270° : en bas À L'INTÉRIEUR du rectangle
    const ax = cX(3, 7, w - 3, 45);
    const ay = rot === 0 ? edgeY(3, 7, w - 3, 45, true) - 5 : rot === 180 ? edgeY(3, 7, w - 3, 45, false) + 12 : edgeY(3, 7, w - 3, 45, false) - 14;
    overlay = `<text x="${ax}" y="${ay}" text-anchor="middle" font-size="8.5" fill="#8f8b83">${c.common === 'anode' ? 'actif à 0' : 'actif à 1'}</text>`
      + (rot % 180 ? pinNames([['R', '#ff4d4d'], ['G', '#3ddc6a'], ['B', '#4d8dff']].map(([l, col], i) => ({ x: 42 + i * 75, l, col })), rot, w, h, 46, 10) : '');
  } else if (c.type === 'serial6') {
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="#143a52" stroke="#0d0d10"/>${uartStubs([50, 106], h)}`;
    // Textes et témoins en espace écran : même lecture à tous les angles. 0°/180° en largeur, 90°/270° empilés
    const q = [rotPt(0, 0, rot, w, h), rotPt(w, h - 14, rot, w, h)];
    const L = Math.min(q[0][0], q[1][0]), T = Math.min(q[0][1], q[1][1]), vert = rot % 180 !== 0, mx = L + (h - 14) / 2;
    const ttl = (x, y, a, t) => `<text x="${x}" y="${y}" text-anchor="${a}" font-size="11" font-weight="600" fill="#fff">${t}</text>`;
    const led = (cls, x, y, t) => `<circle class="${cls}" cx="${x}" cy="${y}" r="5" fill="#333"/><text x="${x + 8}" y="${y + 3}" font-size="8" fill="#9fb4c4">${t}</text>`;
    const per = (x, y, a) => `<text x="${x}" y="${y}" text-anchor="${a}" font-size="9" fill="#bcd3e4">→ ${esc(c.send ? (c.period + ' ms') : 'arrêté')}</text>`;
    const rxs = (x, y) => s6Lines(c).map((t, i) => `<text class="s6rxt" x="${x}" y="${y + 12 * i}" font-size="9" fill="#e9e5dc" font-family="monospace">${esc(t)}</text>`).join('');
    overlay = (vert
      ? ttl(mx, T + 13, 'middle', 'Module') + ttl(mx, T + 25, 'middle', 'série') + led('s6tx', L + 11, T + 43, 'émis') + led('s6rx', L + 11, T + 60, 'reçu MCU') + per(mx, T + 88, 'middle') + rxs(L + 7, T + 114)
      : ttl(L + 8, T + 14, 'start', 'Module série') + led('s6tx', L + w - 54, T + 11, 'émis') + led('s6rx', L + w - 54, T + 29, 'reçu MCU') + per(L + 8, T + 33, 'start') + rxs(L + 8, T + 53))
      + uartNames([50, 106], rot, w, h);
  } else if (c.type === 'dfplayer') {
    const playing = c.state === 'play';
    const icon = playing ? '▶' : c.state === 'pause' ? '⏸' : '⏹';
    const lbl = playing ? 'Lecture' : c.state === 'pause' ? 'Pause' : 'Arrêt';
    const nf = (c._files && c._files.length) || 0;
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="#123a5c" stroke="#0d0d10"/>
      ${uartStubs([56, 120], h)}`;
    // Textes et symboles en espace écran : même lecture à tous les angles. 0°/180° en largeur, 90°/270° empilés
    const q = [rotPt(0, 0, rot, w, h), rotPt(w, h - 14, rot, w, h)];
    const L = Math.min(q[0][0], q[1][0]), T = Math.min(q[0][1], q[1][1]), vert = rot % 180 !== 0, mx = L + (h - 14) / 2;
    const sd = (x, y) => `<rect x="${x}" y="${y}" width="34" height="42" rx="2" fill="#0c0c0e" stroke="#2a4a66"/><text x="${x + 17}" y="${y + 18}" text-anchor="middle" font-size="7" fill="#6a89a8">microSD</text><text x="${x + 17}" y="${y + 33}" text-anchor="middle" font-size="8" font-weight="700" fill="${nf ? '#6fdc9b' : '#5a6b78'}">${nf} ♪</text>`;
    const spk = (x, y) => `<circle class="dfspk" cx="${x}" cy="${y}" r="18" fill="#2a2d33" stroke="#7a8794" stroke-width="1.5"/><circle cx="${x}" cy="${y}" r="6" fill="#15171a"/>`;
    const info = (x, y, dy, a) => `<text x="${x}" y="${y}" text-anchor="${a}" font-size="10" fill="#cfe3f4">Piste <tspan class="dftrk" font-weight="700" fill="#fff">${c.track || '--'}</tspan></text>
      <text x="${x}" y="${y + dy}" text-anchor="${a}" font-size="10" fill="#cfe3f4">Vol <tspan class="dfvol" font-weight="700" fill="#fff">${c.vol ?? '--'}</tspan>/30</text>
      <text class="dfstate" x="${x}" y="${y + 2 * dy}" text-anchor="${a}" font-size="10" font-weight="700" fill="${playing ? '#6fdc9b' : '#e0a458'}">${icon} ${lbl}</text>`;
    const ttl = (x, y, a, t) => `<text x="${x}" y="${y}" text-anchor="${a}" font-size="11" font-weight="600" fill="#fff">${t}</text>`;
    overlay = vert
      ? ttl(mx, T + 13, 'middle', 'DFPlayer') + ttl(mx, T + 25, 'middle', 'Mini') + sd(mx - 17, T + 32) + info(mx, T + 90, 14, 'middle') + spk(mx, T + 148)
      : ttl(L + 8, T + 14, 'start', 'DFPlayer Mini') + sd(L + 8, T + 26) + info(L + 52, T + 36, 15, 'start') + spk(L + w - 32, T + 45);
    overlay += uartNames([56, 120], rot, w, h);
  } else if (c.type === 'joystick') {
    const col = (on) => on ? '#e0a458' : '#3a3f47';
    const tri = { up: '49,28 71,28 60,14', down: '49,80 71,80 60,94', left: '28,43 28,65 14,54', right: '92,43 92,65 106,54' };
    const arr = (dr) => `<polygon data-role="j-${dr}" points="${tri[dr]}" fill="${col(c[dr])}" stroke="#20242a" style="cursor:pointer"/>`;
    const kx = 60 + (c._kx || 0), ky = 54 + (c._ky || 0);
    const t = compTerminalsRaw(c);                 // positions BRUTES : la rotation du groupe écarte les broches
    body = `<rect x="6" y="6" width="${w - 12}" height="96" rx="12" fill="#2b2e34" stroke="#4a4f58"/>
      ${arr('up')}${arr('down')}${arr('left')}${arr('right')}
      <circle cx="60" cy="54" r="22" fill="none" stroke="#44474f" stroke-dasharray="3 3"/>
      <circle data-role="j-stick" cx="${kx}" cy="${ky}" r="16" fill="#4a4f58" stroke="#8a8e94" stroke-width="2" style="cursor:grab"/>
      <circle cx="${kx}" cy="${ky}" r="6.5" fill="#d8dadf" style="pointer-events:none"/>
      ${(() => { const [adx, ady] = rot === 0 ? [8, -20] : rot === 180 ? [-8, -20] : [0, 0]; return t.map((q) => `<line x1="${q.x - c.x}" y1="102" x2="${q.x - c.x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>${rot % 180 ? '' : `<text x="${q.x - c.x + adx}" y="${h + 11 + ady}" text-anchor="middle" font-size="10" fill="#8f8b83">${q.l}</text>`}`).join(''); })()}`;
    if (rot % 180) overlay = pinNames(t.map((q) => ({ x: q.x - c.x, l: q.l })), rot, w, h, 102, 10);
  } else if (c.type === 'ws2815') {
    const px = c._pix || [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="#15181c" stroke="#0d0d10"/>
      ${px.map((p, k) => { const cx = 28 + k * 38, nx = cx + (rot === 0 ? 9 : 0), ny = rot === 0 ? 54 : rot === 180 ? 10 : 14; return `<rect x="${cx - 15}" y="18" width="30" height="24" rx="4" fill="#0a0c0e" stroke="#2a2f37"/><circle class="wsled" data-i="${k}" cx="${cx}" cy="30" r="8.5" fill="rgb(${p[0]},${p[1]},${p[2]})" stroke="#000"/><text x="${nx}" y="${ny}" text-anchor="middle" font-size="7" fill="#8f8b83">${k}</text>`; }).join('')}
      ${compTerminalsRaw(c).map((q) => `<line x1="${q.x - c.x}" y1="${h - 14}" x2="${q.x - c.x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>`).join('')}`;
    // Nom « WS2815 » toujours en haut du rectangle, centré (espace écran, hors groupe tourné)
    const ys = [[2, 2], [w - 2, 2], [2, h - 16], [w - 2, h - 16]].map((p) => rotPt(p[0], p[1], rot, w, h));
    const sTop = Math.min(...ys.map((p) => p[1])), sMidX = rotPt(w / 2, (h - 14) / 2, rot, w, h)[0];
    overlay = `<text x="${sMidX}" y="${sTop + 11 + (rot === 90 ? -5 : 0)}" text-anchor="middle" font-size="10" font-weight="600" fill="#fff">WS2815</text>` + pinNames(compTerminalsRaw(c).map((q) => ({ x: q.x - c.x, l: q.l })), rot, w, h);
  } else if (c.type === 'mcp4822') {
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="#143a2e" stroke="#0d0d10"/>
      ${rot !== 0 ? '' : [['33', 'A'], ['53', 'B']].map(([y, l]) => `<line x1="${w}" y1="${y}" x2="${w + 12}" y2="${y}" stroke="#b9bcc2" stroke-width="2"/><circle cx="${w + 12}" cy="${y}" r="4" fill="#3dff7a" stroke="#0d0d10"/><text x="${w + 12}" y="${+y - 7}" text-anchor="middle" font-size="8" fill="#8f8b83">${l}</text>`).join('')}
      ${compTerminalsRaw(c).map((q) => `<line x1="${q.x - c.x}" y1="${h - 14}" x2="${q.x - c.x}" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>`).join('')}`;
    // Titre + valeurs VOUTA/VOUTB en espace écran : lisibles et sans chevauchement quelle que soit la rotation
    const cs4 = [[0, 0], [w, 0], [0, h - 14], [w, h - 14]].map((p) => rotPt(p[0], p[1], rot, w, h));
    const sTop = Math.min(...cs4.map((p) => p[1])), sBot = Math.max(...cs4.map((p) => p[1])), sRight = Math.max(...cs4.map((p) => p[0]));
    const sMid = rotPt(w / 2, (h - 14) / 2, rot, w, h), vert = rot === 90 || rot === 270;
    // Lignes VOUT : 0°/180° collées à droite ; 90° en bas à droite ; 270° deux colonnes en bas (voir plus loin)
    const vx = rot === 90 ? sRight - 6 : w - 6, vanch = 'end';
    const vyA = rot === 90 ? sBot - 22 : sMid[1] + 2, vyB = rot === 90 ? sBot - 8 : sMid[1] + 16;
    const vlbl = (ch) => `V<tspan font-size="5.5" dy="2">OUT</tspan><tspan dy="-2">${ch} </tspan>`;
    // Broches A/B en espace écran : 180° à droite (même écart qu'à 0°), 270° en bas sous leur colonne
    const sLeft = Math.min(...cs4.map((p) => p[0])), colA = sLeft + 19, colB = sRight - 19;
    const pinR = (l, yy) => `<line x1="${w}" y1="${yy}" x2="${w + 12}" y2="${yy}" stroke="#b9bcc2" stroke-width="2"/><circle cx="${w + 12}" cy="${yy}" r="4" fill="#3dff7a" stroke="#0d0d10"/><text x="${w + 12}" y="${yy - 7}" text-anchor="middle" font-size="8" fill="#8f8b83">${l}</text>`;
    const pinB = (l, xx) => `<line x1="${xx}" y1="${sBot}" x2="${xx}" y2="${sBot + 12}" stroke="#b9bcc2" stroke-width="2"/><circle cx="${xx}" cy="${sBot + 12}" r="4" fill="#3dff7a" stroke="#0d0d10"/><text x="${xx + 10}" y="${sBot + 15}" text-anchor="middle" font-size="8" fill="#8f8b83">${l}</text>`;
    // 90° : broches à droite, à hauteur exacte de chaque ligne VOUT, lettre à droite de la pastille
    const pinL = (l, yy) => `<line x1="${sRight}" y1="${yy}" x2="${sRight + 12}" y2="${yy}" stroke="#b9bcc2" stroke-width="2"/><circle cx="${sRight + 12}" cy="${yy}" r="4" fill="#3dff7a" stroke="#0d0d10"/><text x="${sRight + 22}" y="${yy + 3}" text-anchor="middle" font-size="8" fill="#8f8b83">${l}</text>`;
    const dacPins = rot === 90 ? pinL('A', vyA - 3) + pinL('B', vyB - 3) : rot === 180 ? pinR('A', sMid[1] - 3) + pinR('B', sMid[1] + 17) : rot === 270 ? pinB('A', colA) + pinB('B', colB) : '';
    let nameSvg;
    if (vert) {
      // 90°/270° : "MCP4822" puis "DAC 12bits" en haut
      nameSvg = `<text x="${sMid[0]}" y="${sTop + 10}" text-anchor="middle" font-size="10" font-weight="600" fill="#fff">MCP4822</text>
        <text x="${sMid[0]}" y="${sTop + 20}" text-anchor="middle" font-size="8" font-weight="600" fill="#fff">DAC 12bits</text>`;
    } else {
      nameSvg = `<text x="${sMid[0]}" y="${sTop + 10}" text-anchor="middle" font-size="10" font-weight="600" fill="#fff">MCP4822 · <tspan font-size="8">DAC 12 bits</tspan></text>`;
    }
    // 270° : VOUTA en bas à gauche, VOUTB en bas à droite, chacun sur 2 lignes (nom puis valeur)
    const vcol = (ch, cls, v, x) => `<text x="${x}" y="${sBot - 19}" text-anchor="middle" font-size="8" fill="#bcd3e4">${vlbl(ch).replace(' </tspan>', '</tspan>')}</text><text class="${cls}" x="${x}" y="${sBot - 7}" text-anchor="middle" font-size="8" fill="#bcd3e4">${fmt(v || 0, 3)} V</text>`;
    if (rot === 270) overlay = nameSvg + dacPins + vcol('A', 'mcpva', c._va, colA) + vcol('B', 'mcpvb', c._vb, colB);
    else overlay = `${nameSvg}${dacPins}
      <text x="${vx}" y="${vyA}" text-anchor="${vanch}" font-size="8" fill="#bcd3e4">${vlbl('A')}<tspan class="mcpva">${fmt(c._va || 0, 3)} V</tspan></text>
      <text x="${vx}" y="${vyB}" text-anchor="${vanch}" font-size="8" fill="#bcd3e4">${vlbl('B')}<tspan class="mcpvb">${fmt(c._vb || 0, 3)} V</tspan></text>`;
    overlay += pinNames(compTerminalsRaw(c).map((q) => ({ x: q.x - c.x, l: q.l })), rot, w, h);
  } else {
    const col = c.type === 'vl53' ? '#5b2b82' : c.type === 'lsm' ? '#1b4f8f' : c.type === 'minimu9' ? '#7a3b1b' : '#1b5e4a';
    body = `<rect x="0" y="0" width="${w}" height="${h - 14}" rx="6" fill="${col}" stroke="#0d0d10"/>
      ${c.type === 'vl53' ? `<rect x="${w / 2 - 14}" y="24" width="28" height="18" rx="3" fill="#111"/><circle cx="${w / 2 - 6}" cy="33" r="4" fill="#3a2a55"/><circle cx="${w / 2 + 6}" cy="33" r="4" fill="#552a2a"/>` : `<rect x="${w / 2 - 11}" y="${rot === 180 ? h - 58 : 22}" width="22" height="22" rx="2" fill="#111"/>`}
      <circle cx="40" cy="${h - 14}" r="3" fill="#c9a15b"/><circle cx="64" cy="${h - 14}" r="3" fill="#c9a15b"/>
      <line x1="40" y1="${h - 14}" x2="40" y2="${h}" stroke="#b9bcc2" stroke-width="2"/><line x1="64" y1="${h - 14}" x2="64" y2="${h}" stroke="#b9bcc2" stroke-width="2"/>`;
    // Nom du capteur toujours en haut du rectangle coloré (espace écran, hors groupe tourné)
    const ys = [[2, 2], [w - 2, 2], [2, h - 16], [w - 2, h - 16]].map((p) => rotPt(p[0], p[1], rot, w, h));
    const sTop = Math.min(...ys.map((p) => p[1])), sMidX = rotPt(w / 2, (h - 14) / 2, rot, w, h)[0];
    overlay = c.type === 'minimu9' && (rot === 90 || rot === 270)
      ? ['Pololu', 'MinIMU-9', 'v5'].map((ln, k) => `<text x="${sMidX}" y="${sTop + 11 + k * 11}" text-anchor="middle" font-size="10" font-weight="600" fill="#fff">${ln}</text>`).join('')
      : `<text x="${sMidX}" y="${sTop + 11}" text-anchor="middle" font-size="${c.type === 'lsm' && rot % 180 ? 10.5 : 12}" font-weight="600" fill="#fff">${TYPES[c.type].label}</text>`;
    overlay += pinNames([{ x: 40, l: 'SDA', side: rot === 180 ? 1 : -1 }, { x: 64, l: 'SCL', side: rot === 180 ? -1 : 1 }], rot, w, h);
  }
  // Étiquette de liaison des composants simples : placée en espace écran, centrée sous la broche,
  // pour rester lisible et ne pas chevaucher le corps quelle que soit la rotation.
  if (['led', 'button', 'switch', 'pot'].includes(c.type)) {
    const txt = c.type === 'led' ? 'GND' : c.type === 'pot' ? `${fmt(c.volts, 2)} V` : (c.wire === 'gnd' ? '→ GND' : '→ 3V3');
    if (c.type === 'led') {
      // « GND » placé par rapport au milieu de la petite patte (anode = patte longue reçoit le fil) :
      // à 270° juste au-dessus, à 90° juste en-dessous, remonté à 0°, descendu et à gauche à 180°.
      const r = rotPt(w / 2 + 5, h / 2 + 15, rot, w, h);
      const off = { 0: [3, 0, 'start'], 90: [-3, 10, 'middle'], 180: [-13, 8, 'end'], 270: [6, -6, 'middle'] }[rot] || [3, 0, 'start'];
      overlay = `<text x="${r[0] + off[0]}" y="${r[1] + off[1]}" text-anchor="${off[2]}" dominant-baseline="middle" font-size="9" fill="#8f8b83">GND</text>`;
    } else {
      // Le fil part verticalement (en écran) depuis le x du terminal : on décale l'étiquette du
      // côté opposé au corps (centre→terminal) pour qu'elle ne croise ni le fil ni le corps.
      const tp = rotPt(w / 2, h, rot, w, h);
      const sgn = Math.sign(tp[0] - w / 2) || -1;
      // → GND / → 3V3
      let gnd;
      if ((c.type === 'button' || c.type === 'switch') && (rot === 0 || rot === 180)) {
        gnd = `<text x="${tp[0] + 5}" y="${tp[1] + (rot === 0 ? -3 : 3)}" text-anchor="start" dominant-baseline="middle" font-size="9" fill="#8f8b83">${txt}</text>`;   // juste à droite de la patte
      } else if (c.type === 'switch' && rot === 270) {
        gnd = `<text x="${tp[0]}" y="${tp[1] - 11}" text-anchor="middle" dominant-baseline="middle" font-size="9" fill="#8f8b83">${txt}</text>`;   // juste au-dessus du fil
      } else {
        gnd = `<text x="${tp[0] + sgn * 15}" y="${tp[1]}" text-anchor="${sgn > 0 ? 'start' : 'end'}" dominant-baseline="middle" font-size="9" fill="${c.type === 'pot' ? '#e9e5dc' : '#8f8b83'}">${txt}</text>`;
      }
      // ON/OFF de l'interrupteur : à 0° à droite de la patte, au-dessus de → GND ; à 90/180/270 sous la patte
      let oo = '';
      if (c.type === 'switch') {
        const on = !!c.on, oc = on ? '#6fdc9b' : '#8f8b83', lbl = on ? 'ON' : 'OFF';
        oo = rot === 0
          ? `<text x="${w / 2 + 5}" y="53" text-anchor="start" font-size="9" fill="${oc}">${lbl}</text>`
          : `<text x="${tp[0] + 4}" y="${tp[1] + 13}" text-anchor="start" dominant-baseline="middle" font-size="9" fill="${oc}">${lbl}</text>`;   // sous la patte, juste à droite du fil
      }
      overlay = gnd + oo;
    }
  }
  const lab = TYPES[c.type].i2c ? (TYPES[c.type].i2c2 ? `0x${TYPES[c.type].i2c.toString(16)} · 0x${TYPES[c.type].i2c2.toString(16)}` : `0x${TYPES[c.type].i2c.toString(16)}`) : c.type === 'motor' ? 'Moteur CC + Hacheur' : c.type === 'rgb' ? `R ${c.pinR} · G ${c.pinG} · B ${c.pinB}` : c.type === 'serial6' || c.type === 'dfplayer' ? 'USART6 · D0/D1' : c.type === 'joystick' ? `${c.pinUp}/${c.pinDown}/${c.pinLeft}/${c.pinRight}` : (c.type === 'ws2815' || c.type === 'mcp4822') ? 'SPI2 · D11/D13' : c.pin;
  const rotg = rot ? ` transform="rotate(${rot} ${w / 2} ${h / 2})"` : '';
  const labY = (rot % 180 ? (h - w) / 2 : 0) - 10;   // au-dessus de la boîte après rotation
  // Garde chaque texte du composant horizontal malgré la rotation : on le contre-tourne de
  // -rot autour de son propre ancrage (x,y), de sorte que rotation parente + contre-rotation
  // s'annulent pour les glyphes tout en gardant le texte à sa place sur le composant.
  const upright = (svg) => rot ? svg.replace(/<text\b([^>]*)>/g, (m, a) => {
    const gx = /\bx="(-?[\d.]+)"/.exec(a), gy = /\by="(-?[\d.]+)"/.exec(a);
    return `<text${a} transform="rotate(${-rot} ${gx ? gx[1] : 0} ${gy ? gy[1] : 0})">`;
  }) : svg;
  return `<g class="comp" data-id="${c.id}" transform="translate(${c.x} ${c.y})" style="cursor:grab"><g${rotg}>${upright(frame)}${upright(body)}</g>${overlay}<text x="${TYPES[c.type].i2c ? (rot % 180 ? (w - h) / 2 : 0) + 2 : w / 2}" y="${labY - (rot === 180 ? 4 + LANE * (compTerminalsRaw(c).length - 1) : rot === 270 && c.type === 'motor' ? 4 : 0)}" text-anchor="${TYPES[c.type].i2c ? 'start' : 'middle'}" font-size="11" fill="#cfcac0">${esc(lab)}</text></g>`;
}
const LANE = 7;                                            // écart entre deux fils voisins d'un même composant
const WIRE_GAP = { ws2815: 24, mcp4822: 20, vl53: 8, lsm: 8, minimu9: 8 };   // 90° : recul des fils pour laisser la place aux noms de broches
function renderWires() {
  // Fils orthogonaux arrondis vers le connecteur vertical de droite : horizontale depuis le
  // composant jusqu'à un couloir vertical situé à gauche de la colonne de plots, puis montée
  // dans ce couloir, puis horizontale jusqu'au plot.
  let k = 0;
  const wirePath = (d, col, p) => `<path d="${d}" fill="none" stroke="#0b0c0e" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity=".6"/><path d="${d}" fill="none" stroke="${col}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${p.x}" cy="${p.y}" r="4" fill="${col}"/>`;
  // Composant à plusieurs broches : fils emboîtés, un couloir par fil (jamais superposés). Les broches étant rangées
  // dans l'ordre du connecteur (byWire), ils ne se croisent pas non plus.
  // Boîte occupée par le corps à l'écran, et test « le couloir vertical tombe dans le corps, plot au-dessus »
  const zone = (c) => { const [CW, CH] = TYPES[c.type].size, v = (c.rot || 0) % 180 !== 0, m = c.type === 'motor' ? 8 : 0, x = c.x + (v ? (CW - CH) / 2 : 0), y = c.y + (v ? (CH - CW) / 2 : 0);
    return { l: x - m, r: x + (v ? CH : CW) + m, t: y - m, b: y + (v ? CW : CH) + (v ? m : 0) }; };
  const blocked = (z, cx, py) => cx > z.l - 8 && cx < z.r + 16 && py < z.t - 45;
  let nk = 0;
  const nested = (c) => {
    const rr = (c.rot || 0) % 360, z = zone(c), [, CH] = TYPES[c.type].size, shift = (nk++ % 2) * 3.5;
    const raw = compTerminalsRaw(c), ord = raw.map((_, i) => i).sort((a, b) => raw[b].x - raw[a].x);   // rang 0 = broche de droite à 0° (à gauche à 180°)
    const gap = WIRE_GAP[c.type] || 0;
    const ws = compTerminals(c).map((t, i) => {
      const n = (rr === 180 ? raw.length - 1 - ord.indexOf(i) : ord.indexOf(i)) * LANE, p = pinPos(t.to);
      const ey = rr === 0 ? c.y + CH + 6 + n : rr === 180 ? c.y - 6 - n : rr === 90 ? z.b + 6 + n : t.y;
      return { t, p, ey, up: p.y < ey, ox: rr === 90 ? t.x - gap - n : t.x };
    });
    // 180°, plots alim/analogiques situés à gauche du composant : ces fils partent vers la gauche, on inverse leurs couloirs
    const left = rr === 180 ? ws.filter((q) => q.p.x === XA && q.t.x > XA - 24).sort((a, b) => a.ey - b.ey) : [];
    const le = left.map((q) => q.ey); left.forEach((q, i) => { q.y1 = le[le.length - 1 - i]; });
    return ws.map((q) => {
      const { t, p, ey: e0, ox } = q, ey = q.y1 ?? e0, same = ws.filter((o) => o !== q && o.p.x === p.x && o.up === q.up);
      const j = same.filter((o) => q.up ? o.ey > e0 : o.ey < e0).length;
      const cx = p.x - 24 - shift - LANE * j, sy = Math.sign(p.y - ey) || 1, r = Math.min(8, Math.abs(p.y - ey) / 2);
      if (rr !== 180 && blocked(z, cx, p.y)) {   // contourner le corps par la droite puis par le haut
        const m = LANE * same.filter((o) => o.ey < e0).length, rx = Math.max(z.r, t.x) + 8 + m, ty = z.t - 26 - m;   // au-dessus du titre extérieur
        return wirePath(`M${t.x} ${t.y} H${ox} V${ey} H${rx} V${ty} H${cx} V${p.y} H${p.x}`, t.col, p);
      }
      const sx = Math.sign(cx - ox) || 1;
      return wirePath(`M${t.x} ${t.y} H${ox} V${ey} ` + (Math.abs(cx - ox) < 16 ? `H${cx} V${p.y} H${p.x}`
        : `H${cx - sx * r} Q${cx} ${ey} ${cx} ${ey + sy * r} V${p.y - sy * r} Q${cx} ${p.y} ${cx + r} ${p.y} H${p.x}`), t.col, p);
    });
  };
  $('wires').innerHTML = comps.flatMap((c) => compTerminalsRaw(c).length > 1 || (() => { const t = compTerminalsRaw(c)[0]; if (!t) return false; const q = pinPos(t.to); return (c.rot || 0) % 360 !== 180 && blocked(zone(c), q.x - 24, q.y); })() ? nested(c) : compTerminals(c).map((t) => {
    const p = pinPos(t.to), i = k++ % 6, r = 8;
    // Le fil sort d'abord de la boîte englobante du composant (vers le bas, ou le haut à 180°)
    // par une amorce verticale, puis file à l'horizontale : il ne traverse jamais le corps.
    const [CW, CH] = TYPES[c.type].size, rr = (c.rot || 0) % 360;
    const box = rr % 180 === 0 ? [0, CH] : [(CH - CW) / 2, (CH + CW) / 2];
    const ey = rr === 180 ? c.y + box[0] - 6 : c.y + box[1] + 6;   // juste hors de la boîte, côté broches
    const cx = p.x - 24 - i * 3;   // couloir vertical à gauche du plot visé
    const sx1 = Math.sign(cx - t.x) || 1, sy = Math.sign(p.y - ey) || 1, sx2 = Math.sign(p.x - cx) || 1;
    const lead = `M${t.x} ${t.y} V${ey} `;
    const d = lead + ((Math.abs(cx - t.x) < 2 * r || Math.abs(p.y - ey) < 2 * r)
      ? `H${cx} V${p.y} H${p.x}`
      : `H${cx - sx1 * r} Q${cx} ${ey} ${cx} ${ey + sy * r} V${p.y - sy * r} Q${cx} ${p.y} ${cx + sx2 * r} ${p.y} H${p.x}`);
    return wirePath(d, t.col, p);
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
    const mx = Math.min(a.x, b.x) - 42 - (i % 5) * 9;   // bombe vers la gauche (côté carte)
    const d = `M${a.x} ${a.y} C ${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`;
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
function svgPoint(e) { const r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left) * 1100 / r.width, y: (e.clientY - r.top) * benchH / r.height }; }
svg.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('.comp');
  if (e.target.closest('#btn-user')) { board.gpio[8].setExternal(11, 1); svg.setPointerCapture(e.pointerId); drag = { user: true }; return; }
  if (e.target.closest('#btn-reset')) { resetBoard(); return; }
  if (e.target.closest('#btn-stlink')) { $('benchwrap').classList.toggle('monhidden'); fitBench(); placeLCD(); return; }
  if (e.target.closest('#btn-eth')) { showPane('net'); return; }
  const jEl = e.target.closest('.jumper'); if (jEl) { removeJumper(+jEl.dataset.jumper); return; }
  const pinEl = e.target.closest('.pin'); if (pinEl) { togglePinJumper(pinEl.dataset.pin); return; }
  if (!g) return;
  const c = comps.find((x) => x.id === +g.dataset.id); if (!c) return;
  const role = (e.target.closest('[data-role]') || e.target).dataset.role, pt = svgPoint(e);
  svg.setPointerCapture(e.pointerId);
  if (role === 'toggle') { c.on = !c.on; applyComp(c); renderComps(); save(); return; }
  if (role === 'press') { c.pressed = true; applyComp(c); renderComps(); drag = { press: c }; return; }
  if (role === 'knob') { drag = { knob: c, y: pt.y, v: c.volts }; return; }
  if (role === 'j-stick') { drag = { jstick: c }; return; }                                   // manche déplaçable
  if (role && role.startsWith('j-')) { const dir = role.slice(2); c[dir] = true; applyComp(c); renderComps(); drag = { jdir: c, dir }; return; }
  if (selId !== c.id) { selId = c.id; renderComps(); renderList(); }
  drag = { c, dx: pt.x - c.x, dy: pt.y - c.y };
});
svg.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const pt = svgPoint(e);
  if (drag.knob) { drag.knob.volts = Math.max(0, Math.min(3.3, drag.v + (drag.y - pt.y) / 80)); applyComp(drag.knob); renderComps(); syncList(drag.knob); return; }
  if (drag.jstick) {
    const c = drag.jstick, R = 26, T = 9;
    const [W, H] = TYPES[c.type].size;
    const [scx, scy] = rotPt(60, 54, c.rot || 0, W, H);                 // centre du manche à l'écran
    let [dx, dy] = invRotVec(pt.x - (c.x + scx), pt.y - (c.y + scy), c.rot || 0);  // delta en repère local
    const r = Math.hypot(dx, dy);
    if (r > R) { dx = dx * R / r; dy = dy * R / r; }
    c._kx = dx; c._ky = dy;
    c.up = dy < -T; c.down = dy > T; c.left = dx < -T; c.right = dx > T;
    applyComp(c); renderComps(); return;
  }
  if (drag.c) { drag.c.x = Math.max(0, Math.min(1100 - 60, pt.x - drag.dx)); drag.c.y = Math.max(10, Math.min(benchH - 80, pt.y - drag.dy)); renderComps(); }
});
function endDrag() {
  if (!drag) return;
  if (drag.user) board.gpio[8].setExternal(11, 0);
  if (drag.press) { drag.press.pressed = false; applyComp(drag.press); renderComps(); }
  if (drag.jdir) { drag.jdir[drag.dir] = false; applyComp(drag.jdir); renderComps(); }
  if (drag.jstick) { const c = drag.jstick; c._kx = 0; c._ky = 0; c.up = c.down = c.left = c.right = false; applyComp(c); renderComps(); }
  if (drag.c || drag.knob) save();
  drag = null;
}
svg.addEventListener('pointerup', endDrag); svg.addEventListener('pointercancel', endDrag);
// Touche « r » : rotation de 90° du composant sélectionné (les connexions sont conservées et
// se réorganisent automatiquement, car les fils sont retracés d'après compTerminals).
window.addEventListener('keydown', (e) => {
  if (e.key !== 'r' && e.key !== 'R') return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const c = comps.find((x) => x.id === selId);
  if (!c) return;
  e.preventDefault();
  c.rot = ((c.rot || 0) + 90) % 360;
  renderComps(); save();
});

// liste et réglages
const PINOPT = (sel, list) => list.map((n) => `<option ${n === sel ? 'selected' : ''} value="${n}">${n} · ${PIN[n].stm}${PIN[n].fn ? ' · ' + PIN[n].fn : ''}</option>`).join('');
const DIG = ARD.map((a) => a[0]);
const FAM_ROWS = [[['tor', 'E/S T.O.R.'], ['adc', 'ADC'], ['pwm', 'PWM']], [['i2c', 'I2C'], ['spi', 'SPI'], ['uart', 'UART']]];
const famGroup = ([f, lab]) => {
  const items = Object.entries(TYPES).filter(([, t]) => t.fam === f);
  if (!items.length) return '';
  const btns = items.map(([k, t]) => { const h = t.desc ? `${t.label} — ${t.desc}` : t.label; return `<button class="addbtn" data-add="${k}" title="${h}" aria-label="Ajouter : ${h}">${t.icon || '▪'}</button>`; }).join('');
  return `<div class="addgroup"><div class="addgl">${lab}</div><div class="addgb">${btns}</div></div>`;
};
$('addbar').innerHTML = FAM_ROWS.map((row) => `<div class="addrow">${row.map(famGroup).join('')}</div>`).join('');
$('addbar').onclick = (e) => { const b = e.target.closest('[data-add]'); if (b) addComp(b.dataset.add); };
function renderList() {
  if (!comps.length) { $('complist').innerHTML = '<p class="hint">Aucun composant. Ajoutez une LED, un bouton, un potentiomètre ou les capteurs du drone.</p>'; return; }
  $('complist').innerHTML = comps.map((c) => {
    let ctl = '';
    if (c.type === 'led') ctl = `<div class="ctl"><label>Broche (anode)</label><select data-k="pin">${PINOPT(c.pin, DIG)}</select><span></span></div>
      <div class="ctl"><label>Couleur</label><select data-k="color">${Object.keys(LEDCOL).map((k) => `<option ${k === c.color ? 'selected' : ''}>${k}</option>`).join('')}</select><span></span></div>`;
    if (c.type === 'button') ctl = `<div class="ctl"><label>Broche</label><select data-k="pin">${PINOPT(c.pin, DIG)}</select><span></span></div>
      <div class="ctl"><label>Autre borne</label><select data-k="wire"><option value="gnd" ${c.wire === 'gnd' ? 'selected' : ''}>GND (rappel au + interne)</option><option value="3v3" ${c.wire === '3v3' ? 'selected' : ''}>3V3 (rappel au 0 V interne)</option></select><span></span></div>`;
    if (c.type === 'switch') ctl = `<div class="ctl"><label>Broche</label><select data-k="pin">${PINOPT(c.pin, DIG)}</select><span></span></div>
      <div class="ctl"><label>Autre borne</label><select data-k="wire"><option value="gnd" ${c.wire === 'gnd' ? 'selected' : ''}>GND (rappel au + interne)</option><option value="3v3" ${c.wire === '3v3' ? 'selected' : ''}>3V3 (rappel au 0 V interne)</option></select><span></span></div>`;
    if (c.type === 'pot') ctl = `<div class="ctl"><label>Curseur sur</label><select data-k="pin">${PINOPT(c.pin, ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'])}</select><span></span></div>
      <div class="ctl"><label>Tension</label><input type="range" min="0" max="3.3" step="0.01" value="${c.volts}" data-k="volts"><output>${fmt(c.volts)} V</output></div>`;
    if (c.type === 'motor') {
      const any = (k, list, none = true) => `<select data-k="${k}">${none ? `<option value="" ${c[k] ? '' : 'selected'}>aucune</option>` : ''}${PINOPT(c[k], list)}</select>`;
      const AN = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
      ctl = `<div class="ctl"><label>Type</label><select data-k="mode">${Object.entries(MODES).map(([k, l]) => `<option value="${k}" ${k === c.mode ? 'selected' : ''}>${l}</option>`).join('')}</select><span></span></div>
        ${(MPINK[c.mode] || []).map((k) => `<div class="ctl"><label>${{ pwm: 'PWM (commande)', dir: 'Sens', in1: 'IN1 (PWM)', in2: 'IN2 (PWM)' }[k]}</label>${any(k, DIG, false)}<span></span></div>`).join('')}
        <div class="ctl"><label>Codeur voie A</label>${any('encA', DIG)}<span></span></div>
        <div class="ctl"><label>Codeur voie B</label>${any('encB', DIG)}<span></span></div>
        <div class="ctl"><label>Impulsions/tour</label><select data-k="ppr">${[12, 48, 100, 360, 500].map((n) => `<option ${n === +c.ppr ? 'selected' : ''}>${n}</option>`).join('')}</select><span></span></div>
        <div class="ctl"><label>Tachymètre</label>${any('tachy', AN)}<span></span></div>
        <div class="ctl"><label>Mesure de courant</label>${any('cur', AN)}<span></span></div>
        <div class="ctl"><label>Alimentation E</label><input type="range" min="5" max="24" step="0.5" value="${c.E}" data-k="E"><output>${fmt(+c.E, 1)} V</output></div>
        <div class="ctl"><label>Couple de charge</label><input type="range" min="0" max="0.1" step="0.001" value="${c.Cr}" data-k="Cr"><output>${fmt(c.Cr * 1000, 0)} mN·m</output></div>
        <div class="s" data-live="${c.id}"></div>`;
    }
    if (c.type === 'rgb') ctl = `${[['pinR', 'R (rouge)'], ['pinG', 'G (vert)'], ['pinB', 'B (bleu)']].map(([k, lab]) => `<div class="ctl"><label>Ligne ${lab}</label><select data-k="${k}">${PINOPT(c[k], DIG)}</select><span></span></div>`).join('')}
      <div class="ctl"><label>Commun</label><select data-k="common"><option value="anode" ${c.common === 'anode' ? 'selected' : ''}>Anode commune → 3V3 (actif à 0)</option><option value="cathode" ${c.common === 'cathode' ? 'selected' : ''}>Cathode commune → GND (actif à 1)</option></select><span></span></div>
      <div class="s">Bandeau de <b>3 lampes RGB</b> (schéma à <b>anode commune</b>) : les LEDs d'une même couleur sont câblées <b>en série</b> et partagent une ligne — G, R, B — via sa résistance (Rg/Rr/Rb). Les 3 lampes affichent donc <b>la même couleur</b>. Une couleur s'allume quand sa ligne est mise à <b>0</b> ; en PWM, le rapport cyclique règle le niveau.</div>`;
    if (c.type === 'serial6') ctl = `<div class="ctl"><label>Émission périodique</label><input type="checkbox" data-k="send" ${c.send ? 'checked' : ''}><span></span></div>
      <div class="ctl"><label>Période (ms)</label><input type="number" min="50" step="50" value="${c.period}" data-k="period"><span></span></div>
      <div class="ctl"><label>Trame émise</label><input type="text" data-k="msg" value="${esc(c.msg)}"><span></span></div>
      <div class="s">Capteur série sur USART6 (D1 = PC6 = TX, D0 = PC7 = RX, 115200 bauds). Envoie « trame + CRLF » vers le MCU à la période indiquée ; le voyant « reçu MCU » s'allume quand le firmware émet. Les octets transitent aussi par le moniteur série (onglet USART6).</div>`;
    if (c.type === 'dfplayer') ctl = `<div class="ctl"><label>Carte SD : MP3</label><input type="file" class="dffile" accept="audio/*,.mp3" multiple aria-label="Ajouter des fichiers MP3"><span></span></div>
      ${(c._files && c._files.length) ? `<div class="s">🎵 <b>${c._files.length} piste(s)</b> chargée(s) — jouées sur les HP de l'ordinateur :<br>${c._files.map((f, i) => `${i + 1}. ${esc(f.name)}`).join('<br>')}<br><button data-dfclear="${c.id}" style="margin-top:6px">Vider la carte SD</button></div>` : `<div class="s">Aucun fichier. Ajoute des <b>MP3</b> : ils font office de carte SD et <b>sortent sur les haut-parleurs de l'ordinateur</b> quand le firmware envoie « lire piste N » (0x03). <i>(Conservés le temps de la session, non sauvegardés au rechargement.)</i></div>`}
      <div class="s">Lecteur <b>DFPlayer Mini</b> sur <b>USART6</b> : la broche <b>D1</b> (PC6 = TX du MCU) va vers RX du module (9600 bauds en vrai). Décode les <b>trames de 10 octets</b> <code>7E FF 06 CMD FB PH PL CKH CKL EF</code> :<br>• <code>0x03</code> lire piste n° · <code>0x06</code> volume (0–30) · <code>0x0D</code>/<code>0x0E</code> lecture/pause · <code>0x16</code> stop · <code>0x01</code>/<code>0x02</code> suivant/préc · <code>0x08</code> boucle · <code>0x04</code>/<code>0x05</code> volume ±.</div>`;
    if (c.type === 'joystick') ctl = ['Haut ↑', 'Bas ↓', 'Gauche ←', 'Droite →'].map((lab, i) => { const k = ['pinUp', 'pinDown', 'pinLeft', 'pinRight'][i]; return `<div class="ctl"><label>${lab}</label><select data-k="${k}">${PINOPT(c[k], DIG)}</select><span></span></div>`; }).join('') +
      `<div class="ctl"><label>Direction appuyée</label><select data-k="wire"><option value="gnd" ${c.wire === 'gnd' ? 'selected' : ''}>force 0 (vers GND)</option><option value="3v3" ${c.wire === '3v3' ? 'selected' : ''}>force 1 (vers 3V3)</option></select><span></span></div>
      <div class="s">Joystick <b>numérique</b> (type D-pad, 4 directions = <b>4 entrées TOR</b>). <b>Déplace le manche à la souris</b> (diagonales possibles) ou clique une flèche. Au repos la broche est <b>flottante</b> → configure un <b>rappel interne</b> côté MCU (<code>GPIO_PULLUP</code> si « force 0 », <code>GPIO_PULLDOWN</code> si « force 1 »).</div>`;
    if (c.type === 'ws2815') ctl = `<div class="ctl"><label>CS (actif bas)</label><select data-k="cs">${PINOPT(c.cs, DIG)}</select><span></span></div>
      <div class="s">Ruban de <b>5 LED RGB adressables</b> type <b>WS2815</b>, piloté en SPI2 : DIN sur MOSI = D11 (PB15), horloge SCK = D13, sélection par CS logiciel. Chaque bit WS est encodé sur <b>3 bits SPI</b> (<code>0b100</code> = 0, <code>0b110</code> = 1), <b>24 bits GRB</b> par LED (ordre G, R, B), MSB d'abord. L'affichage se verrouille sur le « reset » (≥ 8 bits à 0, p. ex. des octets 0x00). Envoie 5 × 3 octets de couleur encodés, puis un reset.</div>`;
    if (c.type === 'mcp4822') ctl = `<div class="ctl"><label>CS (actif bas)</label><select data-k="cs">${PINOPT(c.cs, DIG)}</select><span></span></div>
      <div class="s">DAC MCP4822 (double 12 bits) sur SPI2 : SCK = D13, SDI = D11 (MOSI), CS piloté par logiciel sur la broche choisie. Trame 16 bits par voie — bit 15 = canal (0 = A, 1 = B), bit 13 = gain (1 = ×1, 0 = ×2), bit 12 = SHDN, bits 11:0 = valeur. Vref interne = 2,048 V → pleine échelle 2,048 V (×1) ou 4,096 V (×2). Écriture seule (MISO = 0). Les sorties <b>VOUTA</b> et <b>VOUTB</b> sont sélectionnables comme voies de l'oscilloscope (groupe « Composants »).</div>`;
    if (c.type === 'minimu9') ctl = `<div class="s">Pololu MinIMU-9 v5 sur I2C1 (SDA = D14/PB9, SCL = D15/PB8). Deux puces ST : <b>LSM6DS33</b> accéléro+gyro à l'adresse <b>0x6B</b> (WHO_AM_I 0x69, carte de registres identique au LSM6DSO), et <b>LIS3MDL</b> magnétomètre 3 axes à <b>0x1E</b> (WHO_AM_I 0x3D). Accéléro/gyro issus de l'attitude de la scène ; champ magnétique = champ terrestre (~0,48 G, inclinaison 60°) tourné selon l'attitude.</div>`;
    else if (TYPES[c.type].i2c) ctl = `<div class="s">I2C1 : SDA = D14 (PB9), SCL = D15 (PB8), adresse 0x${TYPES[c.type].i2c.toString(16)} (8 bits : 0x${(TYPES[c.type].i2c * 2).toString(16)}).</div>`;
    return `<div class="card ${c.id === selId ? 'sel' : ''}" data-id="${c.id}"><div class="row"><span class="t"><span class="ci">${TYPES[c.type].icon || ''}</span>${TYPES[c.type].label}</span><button class="x" data-del="${c.id}" aria-label="Retirer">Retirer</button></div>${ctl}</div>`;
  }).join('');
}
function syncList(c) {
  const card = document.querySelector(`#complist .card[data-id="${c.id}"]`); if (!card) return;
  const r = card.querySelector('[data-k=volts]'); if (r) { r.value = c.volts; r.nextElementSibling.textContent = fmt(c.volts) + ' V'; }
}
$('complist').addEventListener('input', (e) => {
  const card = e.target.closest('.card'), k = e.target.dataset.k; if (!card || !k) return;
  const c = comps.find((x) => x.id === +card.dataset.id); if (!c) return;
  if (k.startsWith('pin') || (c.type === 'motor' && MLAB[k])) releaseComp(c);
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
  const dc = e.target.dataset.dfclear; if (dc) { const c = comps.find((x) => x.id === +dc); if (c) { (c._files || []).forEach((f) => URL.revokeObjectURL(f.url)); c._files = []; c._audio && c._audio.pause(); renderList(); } return; }
  const card = e.target.closest('.card'); if (card && selId !== +card.dataset.id) { selId = +card.dataset.id; renderComps(); document.querySelectorAll('#complist .card').forEach((x) => x.classList.toggle('sel', x === card)); }
});
// DFPlayer : chargement de fichiers MP3 (carte SD virtuelle) joués sur les HP de l'ordinateur.
$('complist').addEventListener('change', (e) => {
  if (!e.target.classList.contains('dffile')) return;
  const card = e.target.closest('.card'); const c = card && comps.find((x) => x.id === +card.dataset.id); if (!c) return;
  c._files = c._files || [];
  for (const f of e.target.files) c._files.push({ name: f.name, url: URL.createObjectURL(f) });
  e.target.value = '';
  renderList();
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

// ----- Onglet MinIMU 3D : orientation du module Pololu MinIMU-9 -----
const rig = board.imuRig;
const wrap180 = (v) => ((v % 360) + 540) % 360 - 180;   // ramène un angle dans -180..180
const ICTL = [['roll', 'Roulis (axe X)', -180, 180, 1, '°'], ['pitch', 'Tangage (axe Y)', -180, 180, 1, '°'], ['yaw', 'Lacet (axe Z)', -180, 180, 1, '°']];
function imuSync() { if (!$('i-roll')) return; for (const [k, , , , , u] of ICTL) { $('i-' + k).value = rig[k]; $('io-' + k).textContent = Math.round(rig[k]) + ' ' + u; } }
function imuRefresh() { imuSync(); ilSync(); drawImu(); imuReadout(); }
const ILCTL = [['x', 'Accél. X', 0], ['y', 'Accél. Y', 1], ['z', 'Accél. Z', 2]];
function ilSync() { if (!$('il-x')) return; for (const [k, , i] of ILCTL) { $('il-' + k).value = rig.lin[i]; $('ilo-' + k).textContent = rig.lin[i].toFixed(1) + ' m/s²'; } }
// Câblage de l'onglet (tolérant à un index.html non à jour : n'interrompt jamais le reste de app.js).
if ($('ictl') && rig) {
  $('ictl').innerHTML = ICTL.map(([k, l, mi, ma, st]) => `<div class="ctl"><label for="i-${k}">${l}</label><input type="range" id="i-${k}" min="${mi}" max="${ma}" step="${st}"><output id="io-${k}"></output></div>`).join('');
  $('ictl').addEventListener('input', (e) => { rig[e.target.id.slice(2)] = parseFloat(e.target.value); imuRefresh(); save(); });
  $('i-reset').onclick = () => { rig.roll = rig.pitch = rig.yaw = 0; imuRefresh(); save(); };
  $('i-spinz').onclick = () => { rig.yaw = wrap180(rig.yaw + 90); imuRefresh(); save(); };
  if ($('i-pitch90')) $('i-pitch90').onclick = () => { rig.pitch = wrap180(rig.pitch + 90); imuRefresh(); save(); };
  if ($('i-roll90')) $('i-roll90').onclick = () => { rig.roll = wrap180(rig.roll + 90); imuRefresh(); save(); };
  $('ilctl').innerHTML = ILCTL.map(([k, l]) => `<div class="ctl"><label for="il-${k}">${l}</label><input type="range" id="il-${k}" min="-30" max="30" step="0.5"><output id="ilo-${k}"></output></div>`).join('');
  $('ilctl').addEventListener('input', (e) => { rig.lin[ILCTL.find(([k]) => k === e.target.id.slice(3))[2]] = parseFloat(e.target.value); imuRefresh(); save(); });
  if ($('i-home')) $('i-home').onclick = () => { rig.roll = rig.pitch = rig.yaw = 0; rig.lin = [0, 0, 0]; rig.imp = [0, 0, 0]; imuRefresh(); save(); };
  $('i-shake').onclick = () => { rig.shake(); imuRefresh(); };
  $('i-lzero').onclick = () => { rig.lin = [0, 0, 0]; rig.imp = [0, 0, 0]; imuRefresh(); save(); };
  // Faire tourner le module à la souris : horizontal = lacet, vertical = tangage, Maj = roulis.
  const icv = $('icv');
  if (icv) {
    let drag = null;
    icv.style.cursor = 'grab'; icv.style.touchAction = 'none';
    icv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, roll: rig.roll, yaw: rig.yaw, pitch: rig.pitch, rollMode: e.shiftKey }; icv.setPointerCapture(e.pointerId); icv.style.cursor = 'grabbing'; e.preventDefault(); });
    icv.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y, k = 0.5;
      if (drag.rollMode) rig.roll = wrap180(drag.roll + dx * k); else rig.yaw = wrap180(drag.yaw + dx * k);
      rig.pitch = wrap180(drag.pitch - dy * k);
      imuRefresh();
    });
    const end = () => { if (drag) { drag = null; icv.style.cursor = 'grab'; save(); } };
    icv.addEventListener('pointerup', end); icv.addEventListener('pointercancel', end);
  }
}

function imuReadout() {
  const el = $('ireadout'); if (!el) return;
  const t = rig.truth(), f3 = (a, n) => a.map((x) => (+x).toFixed(n)).join('&nbsp;·&nbsp;');
  el.innerHTML = `<table style="width:100%;border-collapse:collapse;font:12px/1.5 var(--mono)">
    <tr><td style="color:#8f8b83">Accéléro (g)</td><td style="text-align:right;color:#ff8787">${f3(t.acc, 2)}</td></tr>
    <tr><td style="color:#8f8b83">Gyro (°/s)</td><td style="text-align:right;color:#74c0fc">${f3(t.gyr, 0)}</td></tr>
    <tr><td style="color:#8f8b83">Magnéto (G)</td><td style="text-align:right;color:#b197fc">${f3(t.mag, 2)}</td></tr>
    <tr><td style="color:#8f8b83">Cap (atan2 My,&nbsp;Mx)</td><td style="text-align:right;color:#ffd43b">${t.heading.toFixed(0)}°</td></tr></table>`;
}
// Projection oblique (monde z vers le haut) d'une orientation 3D : châssis + axes capteur + nord.
function drawImu() {
  const cv = $('icv'); if (!cv) return; const g = cv.getContext('2d'), W = cv.width, H = cv.height;
  g.fillStyle = '#0d0f12'; g.fillRect(0, 0, W, H);
  const CX = W / 2, CY = H / 2 + 26, S = 110;
  const az = -37 * Math.PI / 180, el = 26 * Math.PI / 180;
  const caz = Math.cos(az), saz = Math.sin(az), sel = Math.sin(el), cel = Math.cos(el);
  const P = ([x, y, z]) => { const X = x * caz + y * saz, Y = -x * saz + y * caz; return [CX + X * S, CY + (Y * sel - z * cel) * S]; };
  const depth = ([x, y, z]) => -saz * cel * x + caz * cel * y + sel * z;    // profondeur vers l'observateur (tri peintre)
  const seg = (a, b, col, wd) => { const p = P(a), q = P(b); g.strokeStyle = col; g.lineWidth = wd; g.beginPath(); g.moveTo(p[0], p[1]); g.lineTo(q[0], q[1]); g.stroke(); };
  const axisFrom = (o, v, col, lab, r) => { const O = P(o), q = P(v); g.strokeStyle = col; g.lineWidth = 2.6; g.beginPath(); g.moveTo(O[0], O[1]); g.lineTo(q[0], q[1]); g.stroke(); g.fillStyle = col; g.beginPath(); g.arc(q[0], q[1], r || 3.2, 0, 7); g.fill(); if (lab) { g.font = 'bold 13px system-ui'; g.fillText(lab, q[0] + 5, q[1] - 3); } };
  const shade = (b) => { const c = Math.round(Math.max(0, Math.min(1, b)) * 255); return `rgb(${Math.round(0.78 * c)},${Math.round(0.40 * c)},${Math.round(0.20 * c)})`; };  // brun du module × luminosité
  // sol : cercle de boussole
  g.strokeStyle = '#232833'; g.lineWidth = 1; g.beginPath();
  for (let a = 0; a <= 360; a += 6) { const p = P([1.05 * Math.cos(a * Math.PI / 180), 1.05 * Math.sin(a * Math.PI / 180), 0]); a ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); }
  g.stroke();
  axisFrom([0, 0, 0], [1.25, 0, 0], '#c9b45b', 'N', 3);     // nord (monde +x)
  g.fillStyle = '#5c636e'; g.font = '11px system-ui';
  for (const [v, l] of [[[0, 1.12, 0], 'E'], [[-1.12, 0, 0], 'S'], [[0, -1.12, 0], 'O']]) { const q = P(v); g.fillText(l, q[0] - 3, q[1] + 3); }
  // --- parallélépipède : module Pololu (L×l×h dans le repère capteur), tourné dans le monde ---
  const L = 1.4, Wd = 0.95, Hh = 0.34;
  const V = [[1, 1, 1], [-1, 1, 1], [-1, -1, 1], [1, -1, 1], [1, 1, -1], [-1, 1, -1], [-1, -1, -1], [1, -1, -1]]
    .map(([sx, sy, sz]) => rig.toWorld([sx * L / 2, sy * Wd / 2, sz * Hh / 2]));
  const faces = [
    { idx: [0, 1, 2, 3], n: [0, 0, 1] }, { idx: [7, 6, 5, 4], n: [0, 0, -1] },
    { idx: [0, 3, 7, 4], n: [1, 0, 0] }, { idx: [2, 1, 5, 6], n: [-1, 0, 0] },
    { idx: [1, 0, 4, 5], n: [0, 1, 0] }, { idx: [3, 2, 6, 7], n: [0, -1, 0] },
  ];
  const light = [0.35, -0.5, 0.78];
  for (const f of faces) f.d = f.idx.reduce((s, i) => s + depth(V[i]), 0) / 4;
  faces.sort((a, b) => a.d - b.d);                          // du plus loin au plus proche
  for (const f of faces) {
    const nw = rig.toWorld(f.n), b = 0.42 + 0.58 * Math.max(0, nw[0] * light[0] + nw[1] * light[1] + nw[2] * light[2]);
    g.beginPath(); f.idx.forEach((i, k) => { const p = P(V[i]); k ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1]); }); g.closePath();
    g.fillStyle = shade(b); g.fill(); g.strokeStyle = 'rgba(10,10,12,.55)'; g.lineWidth = 1; g.stroke();
  }
  // repère du coin « pin 1 » sur la face supérieure
  const pin1 = P(rig.toWorld([L / 2 - 0.12, Wd / 2 - 0.12, Hh / 2])); g.fillStyle = '#ffd43b'; g.beginPath(); g.arc(pin1[0], pin1[1], 3, 0, 7); g.fill();
  // axes du capteur (depuis le centre du module), dessinés par-dessus
  const C = [0, 0, 0];
  axisFrom(C, rig.toWorld([L / 2 + 0.45, 0, 0]), '#ff6b6b', 'X');
  axisFrom(C, rig.toWorld([0, Wd / 2 + 0.45, 0]), '#51cf66', 'Y');
  axisFrom(C, rig.toWorld([0, 0, Hh / 2 + 0.5]), '#5b9bff', 'Z');
  // --- trièdre de référence fixe (monde), en bas à gauche ---
  const rO = [70, H - 46], rS = 34, rP = (v) => { const X = v[0] * caz + v[1] * saz, Y = -v[0] * saz + v[1] * caz; return [rO[0] + X * rS, rO[1] + (Y * sel - v[2] * cel) * rS]; };
  const rAx = (v, col, lab) => { const q = rP(v); g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(rO[0], rO[1]); g.lineTo(q[0], q[1]); g.stroke(); g.fillStyle = col; g.font = 'bold 11px system-ui'; g.fillText(lab, q[0] + 3, q[1] + 3); };
  g.fillStyle = '#6b7280'; g.font = '10px system-ui'; g.fillText('monde', rO[0] - 14, rO[1] + 24);
  rAx([1, 0, 0], '#c9b45b', 'N'); rAx([0, 1, 0], '#7a8694', 'E'); rAx([0, 0, 1], '#7a8694', 'haut');
  $('itext').textContent = board.sensors && comps.some((c) => c.type === 'minimu9')
    ? 'MinIMU-9 branché : le firmware lit ces valeurs (LSM6DS33 0x6B, LIS3MDL 0x1E).'
    : 'Ajoutez le composant Pololu MinIMU-9 (onglet Composants) pour que le firmware lise ces valeurs.';
}
imuSync(); ilSync();
function sensorsPresent() { return comps.some((c) => c.type === 'vl53' || c.type === 'lsm' || c.type === 'minimu9'); }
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
  netUI.reset(); sc.restart(0);
  series.clear(); plotX = 0; plotDirty = true; scope.reset();
  applyAll();
  lastWall = performance.now();
  return true;
}
async function selectExample(id) {
  if (id === '14_sockets_udp_tcp') { netUI.example(); showPane('net'); }
  const ex = examples.find((x) => x.id === id); if (!ex) return;
  const bytes = await gunzip(ex.gz);
  for (const t of RECO[id] || []) {
    if (t === 'pot' && !comps.some((c) => c.type === 'pot' && c.pin === 'A0')) addComp('pot', { pin: 'A0', x: 40, y: 500 });
    else if (t === 'led' && !comps.some((c) => c.type === 'led' && c.pin === 'D9')) addComp('led', { pin: 'D9', x: 180, y: 500 });
    else if (t === 'motor' && !comps.some((c) => c.type === 'motor')) addComp('motor', { x: 40, y: 600 });
    else if (t === 'rgb' && !comps.some((c) => c.type === 'rgb')) addComp('rgb', { x: 310, y: 600 });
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
  netUI.leds(now);
  $('ld1glow').setAttribute('opacity', ld.toFixed(2));
  for (const c of comps) if (c.type === 'led') {
    const p = PIN[c.pin], el = svg.querySelector(`.comp[data-id="${c.id}"] .glow`);
    if (p && el) { const o = board.gpio[p.port].outputState(p.bit); el.setAttribute('opacity', (o.driven ? o.duty : 0).toFixed(2)); }
  }
  const dtw = Math.min(0.1, (now - (frameUI.lw || now)) / 1000); frameUI.lw = now;
  for (const c of comps) {
    const g = svg.querySelector(`.comp[data-id="${c.id}"]`); if (!g) continue;
    if (c.type === 'rgb') {
      // 3 lignes communes G/R/B : les LEDs d'une couleur sont en série → les 3 lampes
      // affichent la même couleur. Anode commune : actif à l'état bas (couleur ∝ temps à 0).
      const v = ['pinR', 'pinG', 'pinB'].map((k) => { const p = PIN[c[k]]; if (!p) return 0; const o = board.gpio[p.port].outputState(p.bit); if (!o.driven) return 0; return c.common === 'anode' ? 1 - o.duty : o.duty; });
      const m = Math.max(...v), col = `rgb(${v.map((x) => Math.round(Math.sqrt(x) * 255)).join(',')})`;
      for (let i = 0; i < 3; i++) {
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
      const i2 = g.querySelector('.minfo2'), i3 = g.querySelector('.minfo3');
      if (i3) { if (i2) i2.textContent = `${fmt(m.u, 1)} V`; i3.textContent = `${fmt(m.i, 2)} A`; }   // vertical : 2 lignes
      else if (i2) i2.textContent = `${fmt(m.u, 1)} V · ${fmt(m.i, 2)} A`;                            // horizontal : 1 ligne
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
      const ln = s6Lines(c); g.querySelectorAll('.s6rxt').forEach((e, i) => { e.textContent = ln[i] || ''; });
    }
    if (c.type === 'dfplayer') {
      const tk = g.querySelector('.dftrk'); if (tk) tk.textContent = c.track || '--';
      const vl = g.querySelector('.dfvol'); if (vl) vl.textContent = c.vol ?? '--';
      const playing = c.state === 'play';
      const st = g.querySelector('.dfstate'); if (st) { st.setAttribute('fill', playing ? '#6fdc9b' : '#e0a458'); st.textContent = playing ? '▶ Lecture' : c.state === 'pause' ? '⏸ Pause' : '⏹ Arrêt'; }
      const spk = g.querySelector('.dfspk'); if (spk) spk.setAttribute('r', playing && running ? (17 + 1.8 * Math.abs(Math.sin(board.time * 6))).toFixed(1) : '18');
    }
    if (c.type === 'ws2815') {
      const px = c._pix || [];
      for (let i = 0; i < 5; i++) { const p = px[i] || [0, 0, 0]; g.querySelector(`.wsled[data-i="${i}"]`)?.setAttribute('fill', `rgb(${p[0]},${p[1]},${p[2]})`); }
    }
    if (c.type === 'mcp4822') {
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
    try { board.imuRig?.tick(0.25); if (document.querySelector('#p-imu.show')) { drawImu(); imuReadout(); } } catch (e) { /* l'IMU ne doit jamais figer la boucle de rendu */ }
    for (const c of comps) if (c.type === 'motor') {
      const el = document.querySelector(`[data-live="${c.id}"]`), m = motors.get(c.id);
      if (el && m) el.textContent = `Rapport cyclique ${fmt(m.alpha * 100, 0)} % · U moyenne ${fmt(m.u, 2)} V · I ${fmt(m.i, 3)} A · ${Math.round(m.rpm)} tr/min · couple ${fmt(m.k * m.i * 1000, 1)} mN·m`;
    }
    if (document.querySelector('#p-cpu.show')) showRegs();
    netUI.slow();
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
  const persist = (c) => { const o = {}; for (const k in c) { if (k === 'pressed' || k[0] === '_' || ['up', 'down', 'left', 'right'].includes(k)) continue; o[k] = c[k]; } return o; };
  return { net: netUI.snapshot(), comps: comps.map(persist), jumpers: jumpers.map((j) => ({ ...j })), scene: { mode: sc.mode, h0: sc.h0, vDesc: sc.vDesc, amp: sc.amp, freq: sc.freq, roll: sc.roll, pitch: sc.pitch, wobble: sc.wobble, tofNoise: sc.tofNoise, imuNoise: sc.imuNoise, biasZ: sc.accBias[2], radial: sc.radial, obstacle: sc.obstacle }, imu: { roll: rig.roll, pitch: rig.pitch, yaw: rig.yaw, lin: [...rig.lin] }, clock: $('clock').value, ex: $('fwsel').value };
}
function save() { try { localStorage.setItem('stm32f746-sim', JSON.stringify(snapshot())); } catch {} }
window.claude?.hot?.snapshot?.(snapshot);
function restore(s) {
  if (!s) return false;
  if (Array.isArray(s.comps)) { comps = s.comps.filter((c) => TYPES[c.type]); nextId = Math.max(1, ...comps.map((c) => c.id + 1)); for (const c of comps) if (SPIDEV.includes(c.type)) c.cs ??= SPI_CS[c.type]; }
  if (Array.isArray(s.jumpers)) jumpers = s.jumpers.filter((j) => isPinName(j.a) && isPinName(j.b));
  if (s.scene) { const { biasZ, ...rest } = s.scene; Object.assign(sc, rest); sc.accBias[2] = biasZ || 0; }
  if (s.imu) { rig.roll = s.imu.roll || 0; rig.pitch = s.imu.pitch || 0; rig.yaw = s.imu.yaw || 0; if (Array.isArray(s.imu.lin)) rig.lin = s.imu.lin.slice(0, 3); }
  if (s.clock) $('clock').value = s.clock;
  try { netUI.restore(s.net); } catch (e) { console.error('Réseau : réglages ignorés', e); }
  return true;
}

// ---------------------------------------------------------------- réseau Ethernet
function showPane(id) { document.querySelector(`aside [data-p="${id}"]`)?.click(); }
const netUI = networkUI({ board, $, esc, save, isRunning: () => running });

async function boot(hot) {
  let st = hot && hot.comps ? hot : null;
  if (!st) try { st = JSON.parse(localStorage.getItem('stm32f746-sim')); } catch {}
  if (!restore(st)) {
    comps = [];                                 // établi vide au premier démarrage
    sc.mode = 'oscillation'; sc.h0 = 1.0;
  }
  try {
    applyAll(); buildScopeBar(); renderComps(); renderJumpers(); renderList(); sceneSync(); imuSync(); placeLCD();
  } catch (e) {
    // Un composant corrompu dans la sauvegarde ne doit jamais empêcher le simulateur de démarrer :
    // on repart d'un établi vide et le chargement du firmware se poursuit normalement.
    console.error('Rendu initial impossible (sauvegarde corrompue ?) — établi réinitialisé :', e);
    comps = []; jumpers = [];
    try { applyAll(); buildScopeBar(); renderComps(); renderJumpers(); renderList(); sceneSync(); imuSync(); placeLCD(); } catch (_) {}
  }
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
  const first = (st && examples.some((x) => x.id === st.ex)) ? st.ex : (examples[0] && examples[0].id);   // Exemple 1 par défaut
  $('fwsel').value = first;
  await selectExample(first);
}
window.claude?.hot?.ready ? window.claude.hot.ready(boot) : boot(window.claude?.hot?.data);
