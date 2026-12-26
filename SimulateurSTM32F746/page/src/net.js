// Réseau local virtuel : un « PC » relié à la carte par le câble Ethernet. Il parle ARP, IPv4, ICMP, UDP et TCP,
// et fournit DHCP et DNS. Tout se passe dans la page : aucune trame ne sort du navigateur.
export function sumBE(a, i, end) { let s = 0; for (; i + 1 < end; i += 2) s += a[i] << 8 | a[i + 1]; if (i < end) s += a[i] << 8; return s; }
export function foldSum(s) { while (s > 0xFFFF) s = (s % 65536) + Math.floor(s / 65536); return ~s & 0xFFFF; }

const u16 = (a, o) => a[o] << 8 | a[o + 1];
const u32 = (a, o) => ((a[o] << 24) | (a[o + 1] << 16) | (a[o + 2] << 8) | a[o + 3]) >>> 0;
const p16 = (a, o, v) => { a[o] = v >>> 8 & 255; a[o + 1] = v & 255; };
const p32 = (a, o, v) => { a[o] = v >>> 24; a[o + 1] = v >>> 16 & 255; a[o + 2] = v >>> 8 & 255; a[o + 3] = v & 255; };
const BCAST = [255, 255, 255, 255, 255, 255], NOIP = 0;
export const ipStr = (n) => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255].join('.');
export function ipNum(s) {
  const m = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\s*$/.exec(s); if (!m) return null;
  const b = m.slice(1).map(Number); return b.some((x) => x > 255) ? null : ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
}
export const macStr = (m) => Array.from(m, (x) => x.toString(16).padStart(2, '0')).join(':');
const seqLT = (a, b) => ((a - b) | 0) < 0, seqLE = (a, b) => ((a - b) | 0) <= 0;
const FIN = 1, SYN = 2, RST = 4, PSH = 8, ACK = 16;
const MSS = 1460, WND = 32768, RTO = 1, TRIES = 6;

// Une connexion TCP du PC
class Tcp {
  constructor(net, sock, rip, rport, lport) {
    Object.assign(this, { net, sock, rip, rport, lport, state: 'CLOSED', out: new Uint8Array(0), finQueued: false, finSent: false, dup: 0, tries: 0, rto: RTO, timer: Infinity, peerMss: 536, swnd: 0, rcv: 0 });
    this.iss = (Math.random() * 0xFFFFFFFF) >>> 0; this.una = this.iss; this.nxt = this.iss;
  }
  get name() { return `${ipStr(this.rip)}:${this.rport}`; }
  get open() { return this.state === 'ESTABLISHED' || this.state === 'CLOSE_WAIT'; }
  seg(flags, seq = this.nxt, data = null) {
    const opt = flags & SYN ? 4 : 0, n = data ? data.length : 0, s = new Uint8Array(20 + opt + n);
    p16(s, 0, this.lport); p16(s, 2, this.rport); p32(s, 4, seq); if (flags & ACK) p32(s, 8, this.rcv);
    s[12] = (20 + opt) / 4 << 4; s[13] = flags; p16(s, 14, WND);
    if (opt) { s[20] = 2; s[21] = 4; p16(s, 22, MSS); }
    if (n) s.set(data, 20 + opt);
    this.net.ip(this.rip, 6, s, null, () => this.die('hôte injoignable (aucune réponse ARP)'));
  }
  arm() { this.timer = this.net.now + this.rto; }
  connect() { this.state = 'SYN_SENT'; this.seg(SYN, this.iss); this.nxt = (this.iss + 1) >>> 0; this.arm(); }
  send(d) { if (!this.open || this.finQueued) return false; const b = new Uint8Array(this.out.length + d.length); b.set(this.out); b.set(d, this.out.length); this.out = b; this.push(); return true; }
  push(force = false) {          // out[0] correspond à « una »
    if (!['ESTABLISHED', 'CLOSE_WAIT', 'FIN_WAIT_1', 'LAST_ACK', 'CLOSING'].includes(this.state)) return;
    const mss = Math.min(MSS, this.peerMss), lim = Math.min(Math.max(this.swnd, force ? 1 : 0), 4 * mss);
    for (;;) {
      const fl = (this.nxt - this.una) >>> 0, n = Math.min(mss, this.out.length - fl, lim - fl);
      if (this.finSent || n <= 0) break;
      this.seg(ACK | (fl + n === this.out.length ? PSH : 0), this.nxt, this.out.slice(fl, fl + n));
      this.nxt = (this.nxt + n) >>> 0; if (this.timer === Infinity) this.arm();
    }
    if (this.finQueued && !this.finSent && ((this.nxt - this.una) >>> 0) === this.out.length) {
      this.seg(FIN | ACK); this.nxt = (this.nxt + 1) >>> 0; this.finSent = true; this.state = this.state === 'CLOSE_WAIT' ? 'LAST_ACK' : 'FIN_WAIT_1';
      if (this.timer === Infinity) this.arm();
    }
    if (this.timer === Infinity && this.out.length) this.arm();                 // fenêtre fermée : sonde périodique
  }
  close() { if (this.state === 'SYN_SENT' || this.state === 'SYN_RCVD') { this.abort(); return; } if (this.open && !this.finQueued) { this.finQueued = true; this.push(); } }
  abort(why = 'connexion abandonnée') { if (this.state !== 'CLOSED') { if (this.state !== 'SYN_SENT') this.seg(RST | ACK); this.die(why); } }
  die(why) { if (this.state === 'CLOSED') return; this.state = 'CLOSED'; this.timer = Infinity; this.net.drop(this); this.sock.onClose?.(this, why); }
  tick() {
    if (this.state === 'TIME_WAIT') { this.state = 'CLOSED'; this.timer = Infinity; this.net.drop(this); return; }
    if (++this.tries > TRIES) { this.die('délai dépassé (la carte ne répond plus)'); return; }
    this.rto = Math.min(8, this.rto * 2); this.rewind();
  }
  rewind() {                     // retransmission depuis le premier octet non acquitté
    this.arm();
    if (this.state === 'SYN_SENT') { this.seg(SYN, this.iss); return; }
    if (this.state === 'SYN_RCVD') { this.seg(SYN | ACK, this.iss); return; }
    this.nxt = this.una; this.finSent = false; this.push(true);
  }
  input(s, data) {
    const seq = u32(s, 4), ack = u32(s, 8), fl = s[13];
    if (this.state === 'SYN_SENT') {
      if ((fl & ACK) && ack !== this.nxt) { return; }
      if (fl & RST) { this.die('connexion refusée (aucun serveur sur ce port)'); return; }
      if (!(fl & SYN) || !(fl & ACK)) return;
      this.options(s); this.rcv = (seq + 1) >>> 0; this.una = ack; this.swnd = u16(s, 14); this.established(); this.seg(ACK); this.push(); return;
    }
    if (fl & RST) { if (seq === this.rcv || !seqLT(seq, this.rcv)) this.die('connexion réinitialisée par la carte (RST)'); return; }
    if (fl & SYN) { if (this.state === 'SYN_RCVD') this.seg(SYN | ACK, this.iss); else this.seg(ACK); return; }
    if (!(fl & ACK)) return;
    if (this.state === 'SYN_RCVD') { if (ack !== this.nxt) return; this.una = ack; this.established(); }
    this.swnd = u16(s, 14);
    if (seqLT(this.una, ack) && seqLE(ack, (this.una + this.out.length + 1) >>> 0)) {
      const n = (ack - this.una) >>> 0, finAcked = this.finQueued && n === this.out.length + 1;
      this.out = this.out.slice(Math.min(n, this.out.length)); this.una = ack; if (seqLT(this.nxt, ack)) this.nxt = ack;
      this.dup = 0; this.tries = 0; this.rto = RTO; this.timer = Infinity;
      if (finAcked) {
        this.finSent = true;
        if (this.state === 'FIN_WAIT_1') this.state = 'FIN_WAIT_2';
        else if (this.state === 'CLOSING') this.wait();
        else if (this.state === 'LAST_ACK') { this.die('connexion fermée'); return; }
      } else if (this.nxt !== this.una) this.arm();
    } else if (ack === this.una && !data.length && this.nxt !== this.una && !(fl & FIN) && ++this.dup === 3) this.rewind();
    // réception dans l'ordre ; un segment en avance est ignoré et redemandé par l'acquittement
    const skip = (this.rcv - seq) | 0, end = data.length;
    if (data.length || (fl & FIN)) {
      if (skip >= 0 && skip <= end) {
        const d = data.slice(skip), can = ['ESTABLISHED', 'FIN_WAIT_1', 'FIN_WAIT_2'].includes(this.state);
        if (can) {
          this.rcv = (this.rcv + d.length + (fl & FIN ? 1 : 0)) >>> 0; this.seg(ACK);
          if (d.length) this.sock.onData?.(this, d);
          if (fl & FIN) {
            if (this.state === 'ESTABLISHED') { this.state = 'CLOSE_WAIT'; this.sock.onEnd?.(this); this.close(); }
            else if (this.state === 'FIN_WAIT_1') this.state = 'CLOSING';
            else if (this.state === 'FIN_WAIT_2') this.wait();
          }
        } else this.seg(ACK);
      } else this.seg(ACK);
    }
    this.push();
  }
  options(s) { for (let i = 20, e = (s[12] >> 4) * 4; i < e;) { if (s[i] === 0) break; if (s[i] === 1) { i++; continue; } if (s[i] === 2) this.peerMss = u16(s, i + 2) || 536; if (s[i + 1] < 2) break; i += s[i + 1]; } }
  established() { this.state = 'ESTABLISHED'; this.timer = Infinity; this.tries = 0; this.rto = RTO; this.sock.onOpen?.(this); }
  wait() { if (this.state !== 'TIME_WAIT') { this.state = 'TIME_WAIT'; this.sock.onClose?.(this, 'connexion fermée'); this.timer = this.net.now + 1; } }
}

export class VirtualPC {
  constructor() {
    this.mac = [0x02, 0x50, 0x43, 0x00, 0x00, 0x01]; this.ipAddr = ipNum('192.168.0.1'); this.dhcp = true;
    this.now = 0; this.onSend = null; this.onFrame = null; this.onEvent = null;
    this.udp = new Map(); this.listen = new Map(); this.conns = new Set(); this.pings = new Map(); this.frags = new Map();
    this.idc = 1; this.eph = 49152; this.pingSeq = 0; this.boardReset();
  }
  boardReset() {
    this.arp = new Map(); this.waiting = new Map(); this.frags = new Map(); this.boardIp = NOIP; this.boardMac = null;
    for (const p of this.pings.values()) p.cb(null, 'carte réinitialisée'); this.pings.clear();
    for (const c of [...this.conns]) c.die('carte réinitialisée');
  }
  setIp(n) { for (const c of [...this.conns]) c.abort('adresse du PC modifiée'); this.ipAddr = n; this.arp.clear(); }
  sameNet(ip) { return ((ip ^ this.ipAddr) >>> 8) === 0; }
  event(m) { this.onEvent?.(m); }
  // ---- temps simulé
  advance(dt) { this.now += dt; if (this.now >= this.nextTimer()) this.timers(); }
  get idle() { return !this.conns.size && !this.waiting.size && !this.pings.size; }
  nextTimer() {
    let t = Infinity;
    for (const c of this.conns) if (c.timer < t) t = c.timer;
    for (const w of this.waiting.values()) if (w.at < t) t = w.at;
    for (const p of this.pings.values()) if (p.at < t) t = p.at;
    return t;
  }
  untilTimer() { return Math.max(0, this.nextTimer() - this.now); }
  timers() {
    for (const c of [...this.conns]) if (this.now >= c.timer) c.tick();
    for (const [ip, w] of [...this.waiting]) if (this.now >= w.at) {
      if (++w.tries >= 3) { this.waiting.delete(ip); for (const q of w.q) q.fail?.(); } else { w.at = this.now + 1; this.arpAsk(ip); }
    }
    for (const [k, p] of [...this.pings]) if (this.now >= p.at) { this.pings.delete(k); p.cb(null, 'délai dépassé'); }
  }
  // ---- émission
  frame(dst, type, payload) {
    const f = new Uint8Array(Math.max(60, 14 + payload.length)); f.set(dst); f.set(this.mac, 6); p16(f, 12, type); f.set(payload, 14);
    const ok = this.onSend ? this.onSend(f) : false;
    this.onFrame?.('pc', f, ok, this.now);
  }
  arpAsk(ip) { this.frame(BCAST, 0x0806, this.arpPkt(1, [0, 0, 0, 0, 0, 0], ip)); }
  arpPkt(op, tha, tpa) { const a = new Uint8Array(28); p16(a, 0, 1); p16(a, 2, 0x0800); a[4] = 6; a[5] = 4; p16(a, 6, op); a.set(this.mac, 8); p32(a, 14, this.ipAddr); a.set(tha, 18); p32(a, 24, tpa); return a; }
  ip(dst, proto, data, mac = null, fail = null) {
    const p = new Uint8Array(20 + data.length); p[0] = 0x45; p16(p, 2, p.length); p16(p, 4, this.idc = (this.idc + 1) & 0xFFFF); p[6] = 0x40; p[8] = 64; p[9] = proto;
    p32(p, 12, this.ipAddr); p32(p, 16, dst); p16(p, 10, foldSum(sumBE(p, 0, 20))); p.set(data, 20);
    if (proto !== 1) { const at = proto === 6 ? 36 : 26; p[at] = p[at + 1] = 0; let c = foldSum(sumBE(p, 12, 20) + proto + data.length + sumBE(p, 20, p.length)); if (!c && proto === 17) c = 0xFFFF; p16(p, at, c); }
    if (dst === 0xFFFFFFFF || (dst & 255) === 255) mac = BCAST;
    mac = mac || this.arp.get(dst);
    if (mac) { this.frame(mac, 0x0800, p); return; }
    const w = this.waiting.get(dst);
    if (w) { if (w.q.length < 16) w.q.push({ p, fail }); return; }
    this.waiting.set(dst, { q: [{ p, fail }], tries: 0, at: this.now + 1 }); this.arpAsk(dst);
  }
  icmp(dst, type, code, rest, mac) { const d = new Uint8Array(4 + rest.length); d[0] = type; d[1] = code; d.set(rest, 4); p16(d, 2, foldSum(sumBE(d, 0, d.length))); this.ip(dst, 1, d, mac); }
  sendUdp(sport, dst, dport, data, mac = null, fail = null) { const d = new Uint8Array(8 + data.length); p16(d, 0, sport); p16(d, 2, dport); p16(d, 4, d.length); d.set(data, 8); this.ip(dst, 17, d, mac, fail); }
  // ---- réception d'une trame de la carte
  fromBoard(f) {
    this.onFrame?.('carte', f, true, this.now);
    if (!(f[0] & 1) && !this.mac.every((x, i) => x === f[i])) return;
    const t = u16(f, 12);
    if (t === 0x0806) this.inArp(f); else if (t === 0x0800) this.inIp(f);
  }
  learn(ip, mac) {
    if (ip === NOIP) return;
    this.arp.set(ip, mac); if (this.boardIp !== ip) { this.boardIp = ip; this.boardMac = mac; if (!this.sameNet(ip)) this.event(`La carte utilise ${ipStr(ip)}, hors du réseau du PC virtuel (${ipStr(this.ipAddr)}/24) : changez l'adresse du PC.`); }
    const w = this.waiting.get(ip); if (w) { this.waiting.delete(ip); for (const q of w.q) this.frame(mac, 0x0800, q.p); }
  }
  inArp(f) {
    const a = f.subarray(14, 42), op = u16(a, 6), sha = a.slice(8, 14), spa = u32(a, 14), tpa = u32(a, 24);
    if (spa === this.ipAddr) { this.event(`Conflit d'adresse : la carte utilise ${ipStr(spa)}, déjà prise par le PC virtuel.`); return; }
    this.learn(spa, sha);
    if (op === 1 && tpa === this.ipAddr) this.frame(sha, 0x0806, this.arpPkt(2, sha, spa));
  }
  inIp(f) {
    let p = f.subarray(14); const ihl = (p[0] & 15) * 4, len = u16(p, 2), mac = f.slice(6, 12);
    if (p[0] >> 4 !== 4 || ihl < 20 || len > p.length || len < ihl) return;
    if (foldSum(sumBE(p, 0, ihl)) !== 0) { this.bad('IPv4'); return; }
    const src = u32(p, 12), dst = u32(p, 16), proto = p[9]; let d = p.slice(ihl, len);
    const fr = u16(p, 6);
    if (fr & 0x3FFF) {                                       // réassemblage
      const k = src + '/' + u16(p, 4), e = this.frags.get(k) || { parts: [], total: -1, t: this.now }; this.frags.set(k, e);
      const o = (fr & 0x1FFF) * 8; if (!e.parts.some((x) => x[0] === o)) e.parts.push([o, d]); if (!(fr & 0x2000)) e.total = o + d.length;
      if (e.total < 0 || e.parts.reduce((s, x) => s + x[1].length, 0) < e.total) { for (const [q, x] of this.frags) if (this.now - x.t > 5) this.frags.delete(q); return; }
      d = new Uint8Array(e.total); for (const [q, x] of e.parts) d.set(x, q); this.frags.delete(k);
    }
    const bc = dst === 0xFFFFFFFF || (this.sameNet(dst) && (dst & 255) === 255);
    if (src !== NOIP) this.learn(src, mac);
    if (dst !== this.ipAddr && !bc) return;
    const pseudo = sumBE(p, 12, 20) + proto + d.length;
    if (proto === 1) {
      if (foldSum(sumBE(d, 0, d.length)) !== 0) { this.bad('ICMP'); return; }
      if (d[0] === 8) this.icmp(src, 0, 0, d.slice(4), mac);
      else if (d[0] === 0) { const k = u16(d, 6), w = this.pings.get(k); if (w) { this.pings.delete(k); w.cb((this.now - w.t0) * 1000); } }
      else if (d[0] === 3 && d[1] === 3 && d.length >= 36 && d[17] === 17) this.udp.get(u16(d, 28))?.onError?.(`port ${u16(d, 30)} fermé sur la carte (ICMP « port inaccessible »)`);
    } else if (proto === 17 && d.length >= 8) {
      if (u16(d, 6) && foldSum(sumBE(d, 0, d.length) + pseudo) !== 0) { this.bad('UDP'); return; }
      const sp = u16(d, 0), dp = u16(d, 2), data = d.slice(8, u16(d, 4));
      if (dp === 67) { this.inDhcp(data); return; }
      if (dp === 53) { this.inDns(src, sp, data); return; }
      const s = this.udp.get(dp);
      if (s) s.onData(src, sp, data); else if (!bc) this.icmp(src, 3, 3, new Uint8Array([0, 0, 0, 0, ...p.slice(0, ihl + 8)]), mac);
    } else if (proto === 6 && d.length >= 20) {
      if (foldSum(sumBE(d, 0, d.length) + pseudo) !== 0) { this.bad('TCP'); return; }
      this.inTcp(src, d);
    }
  }
  bad(what) { this.event(`Trame ${what} de la carte rejetée : somme de contrôle fausse. Vérifiez ChecksumMode (ETH_CHECKSUM_BY_HARDWARE) et les options CHECKSUM_GEN_* de lwIP.`); }
  // ---- TCP
  inTcp(src, s) {
    const sp = u16(s, 0), dp = u16(s, 2), fl = s[13], data = s.slice((s[12] >> 4) * 4);
    for (const c of this.conns) if (c.rip === src && c.rport === sp && c.lport === dp) { c.input(s, data); return; }
    const l = this.listen.get(dp);
    if (l && (fl & (SYN | ACK | RST)) === SYN) {
      const c = new Tcp(this, l, src, sp, dp); this.conns.add(c); c.options(s); c.rcv = (u32(s, 4) + 1) >>> 0; c.swnd = u16(s, 14);
      c.state = 'SYN_RCVD'; c.seg(SYN | ACK, c.iss); c.nxt = (c.iss + 1) >>> 0; c.arm(); return;
    }
    if (fl & RST) return;
    const r = new Tcp(this, {}, src, sp, dp); r.rcv = (u32(s, 4) + data.length + (fl & (SYN | FIN) ? 1 : 0)) >>> 0;
    if (fl & ACK) { r.seg(RST, u32(s, 8)); } else r.seg(RST | ACK, 0);
  }
  drop(c) { this.conns.delete(c); }
  port() { do { this.eph = this.eph >= 65535 ? 49152 : this.eph + 1; } while (this.udp.has(this.eph) || [...this.conns].some((c) => c.lport === this.eph)); return this.eph; }
  tcpConnect(ip, port, sock) { const c = new Tcp(this, sock, ip, port, this.port()); this.conns.add(c); c.connect(); return c; }
  ping(ip, cb) {
    const k = ++this.pingSeq & 0xFFFF, d = new Uint8Array(36); p16(d, 0, 1); p16(d, 2, k); for (let i = 4; i < 36; i++) d[i] = 0x61 + i % 23;
    this.pings.set(k, { t0: this.now, at: this.now + 4, cb }); this.icmp(ip, 8, 0, d);
  }
  // ---- services
  inDhcp(b) {
    if (!this.dhcp || b.length < 241 || b[0] !== 1) return;
    let type = 0, req = 0, sid = 0;
    for (let i = 240; i < b.length && b[i] !== 255;) { if (!b[i]) { i++; continue; } const n = b[i + 1]; if (b[i] === 53) type = b[i + 2]; if (b[i] === 50) req = u32(b, i + 2); if (b[i] === 54) sid = u32(b, i + 2); i += 2 + n; }
    const lease = ((this.ipAddr & ~255) | ((this.ipAddr & 255) === 100 ? 101 : 100)) >>> 0;
    let rep = type === 1 ? 2 : 0;
    if (type === 3) { if (sid && sid !== this.ipAddr) return; rep = (req || u32(b, 12)) === lease ? 5 : 6; }
    if (!rep) return;
    const r = new Uint8Array(300); r[0] = 2; r[1] = 1; r[2] = 6; r.set(b.subarray(4, 8), 4); r.set(b.subarray(10, 12), 10); if (rep !== 6) p32(r, 16, lease); p32(r, 20, this.ipAddr); r.set(b.subarray(28, 44), 28); p32(r, 236, 0x63825363);
    let o = 240; const opt = (c, ...v) => { r[o++] = c; r[o++] = v.length; for (const x of v) r[o++] = x; }, q = (n) => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];
    opt(53, rep); opt(54, ...q(this.ipAddr));
    if (rep !== 6) { opt(51, ...q(86400)); opt(1, 255, 255, 255, 0); opt(3, ...q(this.ipAddr)); opt(6, ...q(this.ipAddr)); }
    r[o] = 255; this.sendUdp(67, 0xFFFFFFFF, 68, r);
  }
  inDns(src, sp, b) {
    if (b.length < 17 || (b[2] & 0x80)) return;
    let i = 12, name = []; while (i < b.length && b[i]) { name.push(String.fromCharCode(...b.subarray(i + 1, i + 1 + b[i]))); i += b[i] + 1; }
    const end = i + 5; if (end > b.length) return; const n = name.join('.').toLowerCase(), ok = n === 'pc' || n.startsWith('pc.'), a = ok && u16(b, i + 1) === 1;
    const r = new Uint8Array(end + (a ? 16 : 0)); r.set(b.subarray(0, end)); r[2] = 0x84 | (b[2] & 1); r[3] = 0x80 | (ok ? 0 : 3); p16(r, 4, 1); p16(r, 6, a ? 1 : 0); p32(r, 8, 0);
    if (a) { p16(r, end, 0xC00C); p16(r, end + 2, 1); p16(r, end + 4, 1); p32(r, end + 6, 60); p16(r, end + 10, 4); p32(r, end + 12, this.ipAddr); }
    this.sendUdp(53, src, sp, r);
  }
}

// Résumé lisible d'une trame pour le journal : [protocole, description]
export function describe(f) {
  const t = u16(f, 12);
  if (t === 0x0806) { const op = u16(f, 20), s = ipStr(u32(f, 28)), d = ipStr(u32(f, 38)); return ['ARP', op === 1 ? (s === d ? `annonce ${s}` : `qui a ${d} ? (demandé par ${s})`) : `${s} est à ${macStr(f.subarray(22, 28))}`]; }
  if (t === 0x86DD) return ['IPv6', `${f.length} octets (ignoré par le PC virtuel)`];
  if (t !== 0x0800) return ['0x' + t.toString(16).padStart(4, '0'), `${f.length} octets`];
  const ihl = (f[14] & 15) * 4, o = 14 + ihl, s = ipStr(u32(f, 26)), d = ipStr(u32(f, 30)), n = u16(f, 16) - ihl, fr = u16(f, 20);
  if (fr & 0x1FFF) return ['IPv4', `${s} → ${d} fragment, ${n} octets`];
  if (f[23] === 1) return ['ICMP', `${s} → ${d} ${{ 8: 'ping', 0: 'réponse au ping', 3: 'destination inaccessible' }[f[o]] || 'type ' + f[o]}`];
  if (f[23] === 17) { const a = u16(f, o), b = u16(f, o + 2), l = n - 8; return [a === 67 || b === 67 ? 'DHCP' : a === 53 || b === 53 ? 'DNS' : 'UDP', a === 67 || b === 67 ? (b === 67 ? 'demande de la carte' : `réponse : ${ipStr(u32(f, o + 24))}`) : `${s}:${a} → ${d}:${b} ${l} octet${l > 1 ? 's' : ''}`]; }
  if (f[23] === 6) { const l = n - (f[o + 12] >> 4) * 4, x = f[o + 13], fl = [[2, 'SYN'], [1, 'FIN'], [4, 'RST'], [8, 'PSH'], [16, 'ACK']].filter(([b]) => x & b).map(([, m]) => m).join('+'); return ['TCP', `${s}:${u16(f, o)} → ${d}:${u16(f, o + 2)} ${fl}${l > 0 ? ` ${l} octet${l > 1 ? 's' : ''}` : ''}`]; }
  return ['IPv4', `${s} → ${d} protocole ${f[23]}`];
}
