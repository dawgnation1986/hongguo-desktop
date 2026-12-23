'use strict';

/** 纯 JS SM3（GB/T 32905），用于 Electron/BoringSSL 缺少内置 sm3 的运行环境。 */
function rotl(x, n) {
  n &= 31;
  if (n === 0) return x >>> 0;
  return ((x << n) | (x >>> (32 - n))) >>> 0;
}

const IV = [
  0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
  0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e,
];

function p0(x) { return (x ^ rotl(x, 9) ^ rotl(x, 17)) >>> 0; }
function p1(x) { return (x ^ rotl(x, 15) ^ rotl(x, 23)) >>> 0; }

function sm3(data) {
  const msg = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const bitLen = BigInt(msg.length) * 8n;
  const padLen = (56 - ((msg.length + 1) % 64) + 64) % 64;
  const total = msg.length + 1 + padLen + 8;
  const m = Buffer.alloc(total);
  msg.copy(m);
  m[msg.length] = 0x80;
  m.writeUInt32BE(Number((bitLen >> 32n) & 0xffffffffn), total - 8);
  m.writeUInt32BE(Number(bitLen & 0xffffffffn), total - 4);

  const V = IV.slice();
  const W = new Array(68);
  const W1 = new Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = m.readUInt32BE(off + i * 4);
    for (let j = 16; j < 68; j++) {
      W[j] = (p1((W[j - 16] ^ W[j - 9] ^ rotl(W[j - 3], 15)) >>> 0) ^ rotl(W[j - 13], 7) ^ W[j - 6]) >>> 0;
    }
    for (let j = 0; j < 64; j++) W1[j] = (W[j] ^ W[j + 4]) >>> 0;
    let A = V[0], B = V[1], C = V[2], D = V[3], E = V[4], F = V[5], G = V[6], H = V[7];
    for (let j = 0; j < 64; j++) {
      const T = j < 16 ? 0x79cc4519 : 0x7a879d8a;
      const SS1 = rotl(((rotl(A, 12) + E + rotl(T, j % 32)) >>> 0), 7);
      const SS2 = (SS1 ^ rotl(A, 12)) >>> 0;
      const FF = j < 16 ? (A ^ B ^ C) >>> 0 : ((A & B) | (A & C) | (B & C)) >>> 0;
      const GG = j < 16 ? (E ^ F ^ G) >>> 0 : ((E & F) | ((~E) & G)) >>> 0;
      const TT1 = (((FF + D) >>> 0) + ((SS2 + W1[j]) >>> 0)) >>> 0;
      const TT2 = (((GG + H) >>> 0) + ((SS1 + W[j]) >>> 0)) >>> 0;
      D = C;
      C = rotl(B, 9);
      B = A;
      A = TT1;
      H = G;
      G = rotl(F, 19);
      F = E;
      E = p0(TT2);
    }
    V[0] = (V[0] ^ A) >>> 0;
    V[1] = (V[1] ^ B) >>> 0;
    V[2] = (V[2] ^ C) >>> 0;
    V[3] = (V[3] ^ D) >>> 0;
    V[4] = (V[4] ^ E) >>> 0;
    V[5] = (V[5] ^ F) >>> 0;
    V[6] = (V[6] ^ G) >>> 0;
    V[7] = (V[7] ^ H) >>> 0;
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) out.writeUInt32BE(V[i] >>> 0, i * 4);
  return out;
}

module.exports = sm3;
