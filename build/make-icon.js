const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

const S = 256;
const buf = Buffer.alloc(S * S * 4); // RGBA

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(b) {
  let c = -1;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function encodePNG(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ox = Math.max(qx, 0), oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}
const cover = (d) => Math.max(0, Math.min(1, 0.5 - d));
function over(idx, r, g, b, a) {
  if (a <= 0) return;
  const da = buf[idx + 3] / 255;
  const na = a + da * (1 - a);
  if (na <= 0) return;
  buf[idx] = Math.round((r * a + buf[idx] * da * (1 - a)) / na);
  buf[idx + 1] = Math.round((g * a + buf[idx + 1] * da * (1 - a)) / na);
  buf[idx + 2] = Math.round((b * a + buf[idx + 2] * da * (1 - a)) / na);
  buf[idx + 3] = Math.round(na * 255);
}
for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    const px = x + 0.5, py = y + 0.5;
    // 外发光
    const glow = cover(sdRoundRect(px, py, 128, 128, 124, 124, 64) - 6);
    over(i, 56, 189, 248, glow * 0.18);
    // 主体渐变
    const body = cover(sdRoundRect(px, py, 128, 128, 118, 118, 60));
    if (body > 0) {
      const t = Math.min(1, Math.max(0, (px / S) * 0.35 + (py / S) * 0.75));
      const r = Math.round(125 + (37 - 125) * t);
      const g = Math.round(211 + (99 - 211) * t);
      const b = Math.round(252 + (235 - 252) * t);
      over(i, r, g, b, body);
      // 顶部镜面高光
      const sheen = Math.max(0, 1 - py / 130) * 0.55;
      over(i, 255, 255, 255, body * sheen);
    }
    // 内部胶囊（底栏意象）
    const pill = cover(sdRoundRect(px, py, 128, 172, 76, 23, 23));
    over(i, 255, 255, 255, pill * 0.88);
    const inner = cover(sdRoundRect(px, py, 128, 172, 54, 5, 5));
    over(i, 37, 99, 235, inner * 0.45);
  }
}
const out = path.join(__dirname, 'icon.png');
fs.writeFileSync(out, encodePNG(S, S, buf));
console.log('icon written:', out, fs.statSync(out).size, 'bytes');
