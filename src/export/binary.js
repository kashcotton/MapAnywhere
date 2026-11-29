export class BinWriter {
  constructor(cap = 1 << 20) {
    this.buf = new ArrayBuffer(cap);
    this.dv = new DataView(this.buf);
    this.u8 = new Uint8Array(this.buf);
    this.off = 0;
  }
  ensure(n) {
    if (this.off + n <= this.buf.byteLength) return;
    let cap = this.buf.byteLength * 2;
    while (cap < this.off + n) cap *= 2;
    const nb = new ArrayBuffer(cap);
    new Uint8Array(nb).set(this.u8.subarray(0, this.off));
    this.buf = nb;
    this.dv = new DataView(nb);
    this.u8 = new Uint8Array(nb);
  }
  u8w(v) { this.ensure(1); this.dv.setUint8(this.off, v); this.off += 1; }
  bool(v) { this.u8w(v ? 1 : 0); }
  u16(v) { this.ensure(2); this.dv.setUint16(this.off, v, true); this.off += 2; }
  i32(v) { this.ensure(4); this.dv.setInt32(this.off, v, true); this.off += 4; }
  u32(v) { this.ensure(4); this.dv.setUint32(this.off, v, true); this.off += 4; }
  f32(v) { this.ensure(4); this.dv.setFloat32(this.off, v, true); this.off += 4; }
  bytes(b) { this.ensure(b.length); this.u8.set(b, this.off); this.off += b.length; }
  str32(s) { const b = new TextEncoder().encode(s); this.i32(b.length); this.bytes(b); }
  str8(s) { const b = new TextEncoder().encode(s); this.u8w(b.length); this.bytes(b); }
  result() { return this.u8.slice(0, this.off); }
}
