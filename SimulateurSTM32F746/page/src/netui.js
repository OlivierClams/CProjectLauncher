// Onglet « Réseau » : câble, PC virtuel, sockets UDP/TCP du PC et journal des trames.
import { ipNum, ipStr, macStr, describe } from './net.js';

const KIND = { tcpc: 'Client TCP', tcps: 'Serveur TCP', udp: 'UDP' };
const EOL = { crlf: '\r\n', lf: '\n', cr: '\r', none: '' };
const enc = new TextEncoder(), dec = new TextDecoder();
const show = (d) => dec.decode(d).replace(/\r\n/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f\ufffd]/g, (c) => c === '\ufffd' ? '�' : '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0')).replace(/\n$/, '');
const port = (v) => { const n = +v; return Number.isInteger(n) && n > 0 && n < 65536 ? n : null; };

export function networkUI({ board, $, esc, save, isRunning }) {
  const net = board.net, eth = board.eth;
  let socks = [], nextId = 1, frames = [], framesDirty = true, manual = null, msg = '', lastTraffic = 0, blinkUntil = 0;

  net.onFrame = (from, f, ok, t) => { frames.push({ from, ok, t, d: describe(f), n: f.length }); if (frames.length > 300) frames.splice(0, 100); framesDirty = true; };
  net.onEvent = (m) => { if (m !== msg) { msg = m; status(); } };
  const target = () => manual ?? (net.boardIp || null);
  const log = (s, dir, text) => { for (const l of String(text).split('\n')) s.log.push([dir, l]); if (s.log.length > 300) s.log.splice(0, 100); drawLog(s); };
  const ready = (s) => {
    if (!isRunning()) { log(s, '·', 'la simulation est en pause : démarrez le firmware'); return null; }
    if (!eth.phy.link) { log(s, '·', eth.phy.cable ? 'lien en cours de négociation : réessayez dans un instant' : 'le câble est débranché'); return null; }
    const ip = target(); if (!ip) { log(s, '·', 'adresse de la carte inconnue : attendez son DHCP, ou saisissez-la ci-dessus'); return null; }
    if (!net.sameNet(ip)) { log(s, '·', `${ipStr(ip)} n'est pas dans le réseau du PC (${ipStr(net.ipAddr)}/24)`); return null; }
    return ip;
  };
  const taken = (s, map) => map.has(s.lport) && map.get(s.lport) !== s.h;

  function start(s) {
    if (s.kind === 'udp') {
      if (taken(s, net.udp) || s.lport === 67 || s.lport === 53) { log(s, '·', `le port ${s.lport} du PC est déjà utilisé`); return; }
      s.h = { onData: (ip, p, d) => { s.last = [ip, p]; log(s, '←', `[${ipStr(ip)}:${p}] ${show(d)}`); if (s.echo) { net.sendUdp(s.lport, ip, p, d); log(s, '→', show(d)); } }, onError: (e) => log(s, '·', e) };
      net.udp.set(s.lport, s.h); s.on = true;
    } else if (s.kind === 'tcps') {
      if (taken(s, net.listen)) { log(s, '·', `le port ${s.lport} du PC est déjà utilisé`); return; }
      s.h = handlers(s); net.listen.set(s.lport, s.h); s.on = true; log(s, '·', `en écoute sur ${ipStr(net.ipAddr)}:${s.lport}`);
    } else {
      const ip = ready(s); if (!ip) return;
      s.h = handlers(s); log(s, '·', `connexion à ${ipStr(ip)}:${s.rport}…`); s.on = true; s.c.add(net.tcpConnect(ip, s.rport, s.h));
    }
    head(s);
  }
  const handlers = (s) => ({
    onOpen: (c) => { s.c.add(c); log(s, '·', `connecté à ${c.name}`); head(s); },
    onData: (c, d) => { log(s, '←', (s.c.size > 1 ? `[${c.name}] ` : '') + show(d)); if (s.echo) { c.send(d); log(s, '→', show(d)); } },
    onEnd: (c) => log(s, '·', `${c.name} ferme la connexion`),
    onClose: (c, why) => { if (!s.c.delete(c)) return; log(s, '·', why); if (s.kind === 'tcpc') s.on = false; head(s); },
  });
  function stop(s) {
    if (s.kind === 'udp') { if (net.udp.get(s.lport) === s.h) net.udp.delete(s.lport); }
    else { if (s.kind === 'tcps' && net.listen.get(s.lport) === s.h) net.listen.delete(s.lport); for (const c of [...s.c]) c.close(); }
    if (s.kind !== 'tcpc' || !s.c.size) s.on = false;
    head(s);
  }
  function send(s, text) {
    const d = enc.encode(text + EOL[s.eol]);
    if (s.kind === 'udp') {
      if (d.length > 1472) { log(s, '·', 'datagramme trop long (1472 octets au plus)'); return; }
      const ip = ready(s); if (!ip) return; if (!s.on) start(s); if (!s.on) return;
      net.sendUdp(s.lport, ip, s.rport, d, null, () => log(s, '·', 'hôte injoignable (aucune réponse ARP)'));
    } else {
      const open = [...s.c].filter((c) => c.open); if (!open.length) { log(s, '·', 'aucune connexion ouverte'); return; }
      for (const c of open) c.send(d);
    }
    log(s, '→', show(d));
  }
  function add(cfg, quiet) {
    const s = { id: nextId++, kind: 'udp', lport: null, rport: null, eol: 'crlf', echo: false, ...cfg, log: [], c: new Set(), on: false, h: null };
    socks.push(s); draw(); if (s.kind !== 'tcpc') start(s); if (!quiet) save(); return s;
  }

  // ---- affichage
  const el = (s, q) => document.querySelector(`#n-socks [data-sock="${s.id}"] ${q}`);
  const stateOf = (s) => { const up = [...s.c].filter((c) => c.open).length; return s.kind === 'tcpc' ? (up ? 'connecté' : s.on ? 'en cours…' : 'non connecté') : s.kind === 'udp' ? (s.on ? 'ouvert' : 'fermé') : s.on ? `en écoute · ${up} client${up > 1 ? 's' : ''}` : 'fermé'; };
  const title = (s) => s.kind === 'tcpc' ? `Client TCP → carte:${s.rport}` : s.kind === 'tcps' ? `Serveur TCP · port ${s.lport} du PC` : `UDP · PC:${s.lport} ↔ carte:${s.rport}`;
  function head(s) { const a = el(s, '.nst'), b = el(s, '[data-a=toggle]'); if (a) a.textContent = stateOf(s); if (b) b.textContent = s.on ? (s.kind === 'tcpc' ? 'Déconnecter' : 'Fermer') : (s.kind === 'tcpc' ? 'Connecter' : 'Ouvrir'); }
  function drawLog(s) { const p = el(s, 'pre'); if (!p) return; const end = p.scrollHeight - p.scrollTop - p.clientHeight < 30; p.innerHTML = s.log.map(([d, t]) => `<span class="n${d === '←' ? 'rx' : d === '→' ? 'tx' : 'ev'}">${d} ${esc(t)}</span>`).join('\n'); if (end) p.scrollTop = p.scrollHeight; }
  function draw() {
    $('n-socks').innerHTML = socks.length ? socks.map((s) => `<div class="card" data-sock="${s.id}">
      <div class="row"><span class="t">${esc(title(s))}</span><span class="s nst"></span><button class="x" data-a="del" title="Supprimer" aria-label="Supprimer ce socket">✕</button></div>
      <pre class="nlog" aria-label="Échanges"></pre>
      <div class="row"><input type="text" data-a="txt" placeholder="Texte à envoyer" aria-label="Texte à envoyer" style="flex:1;min-width:120px">
        <select data-a="eol" aria-label="Fin de ligne">${[['crlf', 'CR+LF'], ['lf', 'LF'], ['cr', 'CR'], ['none', 'aucune']].map(([v, l]) => `<option value="${v}"${v === s.eol ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <button data-a="send">Envoyer</button></div>
      <div class="row" style="margin-top:8px"><button data-a="toggle"></button><button data-a="clear">Effacer</button><label class="row" style="gap:6px"><input type="checkbox" data-a="echo"${s.echo ? ' checked' : ''}> renvoyer ce qui est reçu (écho)</label></div>
    </div>`).join('') : '<p class="hint">Aucun socket ouvert côté PC.</p>';
    for (const s of socks) { head(s); drawLog(s); }
  }
  const find = (e) => socks.find((s) => s.id === +e.target.closest('[data-sock]')?.dataset.sock);
  $('n-socks').addEventListener('click', (e) => {
    const s = find(e), a = e.target.dataset.a; if (!s) return;
    if (a === 'send') { const i = el(s, '[data-a=txt]'); send(s, i.value); i.value = ''; i.focus(); }
    else if (a === 'toggle') { if (s.on) stop(s); else start(s); }
    else if (a === 'clear') { s.log = []; drawLog(s); }
    else if (a === 'del') { stop(s); socks = socks.filter((x) => x !== s); draw(); save(); }
  });
  $('n-socks').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.a === 'txt') { const s = find(e); send(s, e.target.value); e.target.value = ''; } });
  $('n-socks').addEventListener('change', (e) => { const s = find(e), a = e.target.dataset.a; if (a === 'eol') s.eol = e.target.value; if (a === 'echo') s.echo = e.target.checked; if (a !== 'txt') save(); });
  const fields = () => { const k = $('n-kind').value; $('n-rw').style.display = k === 'tcps' ? 'none' : ''; $('n-lw').style.display = k === 'tcpc' ? 'none' : ''; };
  $('n-kind').onchange = fields;
  $('n-add').onclick = () => {
    const kind = $('n-kind').value, r = port($('n-rport').value), l = port($('n-lport').value);
    if ((kind !== 'tcps' && !r) || (kind !== 'tcpc' && !l)) { $('n-err').textContent = 'Port invalide : un nombre de 1 à 65535.'; return; }
    $('n-err').textContent = ''; const s = add({ kind, rport: kind === 'tcps' ? null : r, lport: kind === 'tcpc' ? null : l }); if (kind === 'tcpc') start(s);
  };
  $('n-cable').onclick = () => { eth.phy.plug(!eth.phy.cable); status(); };
  $('n-dhcp').onchange = (e) => { net.dhcp = e.target.checked; save(); };
  $('n-pcip').onchange = (e) => {
    const n = ipNum(e.target.value);
    if (n === null || !(n & 255) || (n & 255) === 255) { e.target.value = ipStr(net.ipAddr); $('n-err2').textContent = 'Adresse invalide.'; return; }
    $('n-err2').textContent = ''; msg = ''; net.setIp(n); save(); status();
  };
  $('n-bip').onchange = (e) => { const v = e.target.value.trim(), n = ipNum(v); if (v && n === null) { $('n-err2').textContent = 'Adresse invalide.'; e.target.value = ''; manual = null; return; } $('n-err2').textContent = ''; manual = v ? n : null; save(); };
  $('n-ping').onclick = () => {
    const out = (t) => { $('n-pingr').textContent = t; }, ip = target();
    if (!isRunning()) return out('simulation en pause'); if (!eth.phy.link) return out('pas de lien'); if (!ip) return out('adresse de la carte inconnue');
    out('…'); net.ping(ip, (ms, err) => out(err ? `${ipStr(ip)} : ${err}` : `réponse de ${ipStr(ip)} en ${ms.toLocaleString('fr-FR', { maximumFractionDigits: 2 })} ms`));
  };
  $('n-fclear').onclick = () => { frames = []; framesDirty = true; drawFrames(); };

  function status() {
    const p = eth.phy, st = eth.stats;
    $('n-link').textContent = !p.cable ? 'Câble débranché' : p.link ? `Lien établi · ${p.mbit} Mbit/s ${p.full ? 'full' : 'half'} duplex` : 'Négociation du lien…';
    $('n-link').style.color = p.link ? 'var(--ok,#6fdc9b)' : 'var(--mute)';
    $('n-board').textContent = `Carte : ${net.boardIp ? ipStr(net.boardIp) : 'adresse inconnue'} · MAC ${eth.running ? macStr(eth.macaddr) : 'contrôleur non démarré'}`;
    $('n-count').textContent = `Trames émises ${st.tx} · reçues ${st.rx}${st.lost ? ` · perdues ${st.lost}` : ''}`;
    $('n-cable').textContent = p.cable ? 'Débrancher le câble' : 'Brancher le câble';
    $('n-bip').placeholder = net.boardIp ? ipStr(net.boardIp) : 'automatique';
    $('n-msg').textContent = msg; $('n-msg').style.display = msg ? 'block' : 'none';
  }
  function drawFrames() {
    if (!framesDirty) return; framesDirty = false;
    const p = $('n-frames'), end = p.scrollHeight - p.scrollTop - p.clientHeight < 30;
    p.innerHTML = frames.map((f) => `<span class="${f.from === 'pc' ? 'ntx' : 'nrx'}">${f.t.toFixed(4).padStart(9)} ${f.from === 'pc' ? 'PC    →' : 'carte →'} ${f.d[0].padEnd(5)}</span> ${esc(f.d[1])}${f.ok ? '' : ' <span class="nev">(non reçue par la carte)</span>'}`).join('\n') || '<span class="nev">Aucune trame.</span>';
    if (end) p.scrollTop = p.scrollHeight;
  }
  fields(); draw();
  return {
    slow() { if (document.querySelector('#p-net.show')) { status(); drawFrames(); } },
    leds(now) {        // voyants du connecteur RJ45
      const n = eth.stats.tx + eth.stats.rx; if (n !== lastTraffic) { lastTraffic = n; blinkUntil = now + 90; }
      $('ethlink')?.setAttribute('fill', eth.phy.link ? '#3dff7a' : '#1c3b25'); $('ethact')?.setAttribute('fill', now < blinkUntil ? '#ffb020' : '#3b2e12');
    },
    example() {        // sockets utiles à l'exemple 14
      if (socks.length) return;
      add({ kind: 'udp', lport: 7000, rport: 5000 }, true); add({ kind: 'tcpc', rport: 5001 }, true); add({ kind: 'tcps', lport: 6000, echo: true }, true);
    },
    reset() { msg = ''; status(); },
    snapshot: () => ({ ip: ipStr(net.ipAddr), dhcp: net.dhcp, board: manual ? ipStr(manual) : '', socks: socks.map(({ kind, lport, rport, eol, echo }) => ({ kind, lport, rport, eol, echo })) }),
    restore(o) {
      if (!o) return; const ip = ipNum(o.ip || ''); if (ip) net.ipAddr = ip; net.dhcp = o.dhcp !== false; manual = ipNum(o.board || '');
      $('n-pcip').value = ipStr(net.ipAddr); $('n-dhcp').checked = net.dhcp; $('n-bip').value = manual ? ipStr(manual) : '';
      for (const s of Array.isArray(o.socks) ? o.socks.slice(0, 20) : []) if (KIND[s.kind] && (s.kind === 'tcps' || port(s.rport)) && (s.kind === 'tcpc' || port(s.lport))) add({ kind: s.kind, lport: port(s.lport), rport: port(s.rport), eol: s.eol in EOL ? s.eol : 'crlf', echo: !!s.echo }, true);
    },
  };
}
