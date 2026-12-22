// Rendu de l'écran RK043FN48H (480x272) à partir des registres du LTDC et de la SDRAM.
export const LCD_W = 480, LCD_H = 272;

// out : Uint32Array de 480*272 pixels au format ImageData (0xAABBGGRR, petit-boutiste).
// Renvoie un état { on, backlight, reason }.
export function renderLCD(board, out) {
  const ltdc = board.ltdc;
  const disp = board.gpio[8].outputState(12).on;      // PI12 = LCD_DISP
  const bl = board.gpio[10].outputState(3).on;        // PK3  = rétroéclairage
  if (!ltdc.enabled) { out.fill(0xFF000000); return { on: false, reason: 'LTDC non initialisé' }; }
  const info = ltdc.layers();
  const bgc = info.bg;
  const bgPix = 0xFF000000 | ((bgc & 0xFF) << 16) | (bgc & 0xFF00) | ((bgc >>> 16) & 0xFF);
  out.fill(bgPix);
  for (const L of info.layers) drawLayer(board, L, out);
  let reason = null;
  if (!disp) reason = 'écran désactivé (LCD_DISP, PI12 à 0)';
  else if (!bl) reason = 'rétroéclairage éteint (PK3 à 0)';
  if (reason) for (let i = 0; i < out.length; i++) { const p = out[i]; out[i] = 0xFF000000 | ((((p >>> 16) & 255) >> 3) << 16) | ((((p >>> 8) & 255) >> 3) << 8) | ((p & 255) >> 3); }
  return { on: !reason, reason };
}

function region(board, addr) {
  if (addr >= 0xC0000000 && addr < 0xC0800000) return { mem: board.sdram, off: addr - 0xC0000000 };
  if (addr >= 0x20000000 && addr < 0x20050000) return { mem: board.sram, off: addr - 0x20000000 };
  if (addr >= 0x08000000 && addr < 0x08100000) return { mem: board.flash, off: addr - 0x08000000 };
  if (addr >= 0x90000000 && addr < 0x91000000 && board.qspi) return { mem: board.qspi, off: addr - 0x90000000 };
  return null;
}

function drawLayer(board, L, out) {
  const bppTab = [4, 3, 2, 2, 2, 1, 1, 2];
  const bpp = bppTab[L.pf];
  const reg = region(board, L.addr >>> 0);
  if (!reg) return;
  const { mem, off } = reg;
  const x0 = Math.max(0, L.x0), x1 = Math.min(LCD_W - 1, L.x1);
  const y0 = Math.max(0, L.y0), y1 = Math.min(LCD_H - 1, L.y1, L.y0 + L.lines - 1);
  if (x1 < x0 || y1 < y0) return;
  const ca = L.alpha / 255;
  const pitch = L.pitch;
  const clut = L.clut;
  const opaque = L.alpha === 255 && (L.pf === 1 || L.pf === 2 || (L.pf === 5 && clut));
  for (let y = y0; y <= y1; y++) {
    let a = off + (y - L.y0) * pitch + (x0 - L.x0) * bpp;
    let o = y * LCD_W + x0;
    if (a + (x1 - x0 + 1) * bpp > mem.length) break;
    for (let x = x0; x <= x1; x++, a += bpp, o++) {
      let r, g, b, al;
      switch (L.pf) {
        case 0: b = mem[a]; g = mem[a + 1]; r = mem[a + 2]; al = mem[a + 3]; break;
        case 1: b = mem[a]; g = mem[a + 1]; r = mem[a + 2]; al = 255; break;
        case 2: { const p = mem[a] | (mem[a + 1] << 8); r = ((p >> 11) * 527 + 23) >> 6; g = (((p >> 5) & 63) * 259 + 33) >> 6; b = ((p & 31) * 527 + 23) >> 6; al = 255; break; }
        case 3: { const p = mem[a] | (mem[a + 1] << 8); r = ((p >> 10) & 31) * 8.226 | 0; g = ((p >> 5) & 31) * 8.226 | 0; b = (p & 31) * 8.226 | 0; al = p & 0x8000 ? 255 : 0; break; }
        case 4: { const p = mem[a] | (mem[a + 1] << 8); al = (p >> 12) * 17; r = ((p >> 8) & 15) * 17; g = ((p >> 4) & 15) * 17; b = (p & 15) * 17; break; }
        case 5: { const c = clut ? clut[mem[a]] : (mem[a] * 0x010101); r = (c >> 16) & 255; g = (c >> 8) & 255; b = c & 255; al = 255; break; }
        case 6: { const p = mem[a]; const c = clut ? clut[p & 15] : (p & 15) * 0x111111; r = (c >> 16) & 255; g = (c >> 8) & 255; b = c & 255; al = (p >> 4) * 17; break; }
        default: { const c = clut ? clut[mem[a]] : mem[a] * 0x010101; r = (c >> 16) & 255; g = (c >> 8) & 255; b = c & 255; al = mem[a + 1]; }
      }
      if (opaque) { out[o] = 0xFF000000 | (b << 16) | (g << 8) | r; continue; }
      const k = ca * al / 255;
      if (k >= 1) { out[o] = 0xFF000000 | (b << 16) | (g << 8) | r; continue; }
      if (k <= 0) continue;
      const p = out[o];
      const pr = p & 255, pg = (p >> 8) & 255, pb = (p >> 16) & 255;
      out[o] = 0xFF000000 | ((pb + (b - pb) * k) << 16) | ((pg + (g - pg) * k) << 8) | (pr + (r - pr) * k);
    }
  }
}
