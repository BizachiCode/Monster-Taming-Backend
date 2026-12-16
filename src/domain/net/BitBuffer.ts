/**
 * Bit-level writer / reader (LSB first). Mirrored by MonsterTaming.Net.BitWriter /
 * BitReader in C#; test/netcodec.fixture.json keeps both byte for byte identical.
 *
 * Variable sizes: uvar = 2-bit size class + 6 / 12 / 20 / 32 bits, so small values
 * (deltas, counts, damage) take 8 bits and nothing ever overflows. svar = zigzag + uvar.
 */
const UVAR_BITS = [6, 12, 20, 32] as const;

export class BitWriter {
  private buf: Uint8Array;
  private bit = 0;

  constructor(capacity = 1024) {
    this.buf = new Uint8Array(capacity);
  }

  reset() {
    this.bit = 0;
    return this;
  }

  get bitLength() {
    return this.bit;
  }

  /** Writes the low `bits` bits of a non-negative integer (bits ≤ 32). */
  write(value: number, bits: number) {
    if (bits <= 0) return;
    this.ensure(bits);
    let masked = value >>> 0;
    if (bits < 32) masked &= (1 << bits) - 1;
    let left = bits;
    while (left > 0) {
      const byte = this.bit >>> 3;
      const off = this.bit & 7;
      const take = Math.min(8 - off, left);
      if (off === 0) this.buf[byte] = 0;
      this.buf[byte] |= (masked & ((1 << take) - 1)) << off;
      masked = take === 32 ? 0 : masked >>> take;
      this.bit += take;
      left -= take;
    }
  }

  bool(flag: boolean) {
    this.write(flag ? 1 : 0, 1);
  }

  /** Two's complement in `bits` bits. */
  signed(value: number, bits: number) {
    this.write(value < 0 ? value + 2 ** bits : value, bits);
  }

  uvar(value: number) {
    const unsigned = Math.max(0, Math.floor(value)) >>> 0;
    const sizeClass = unsigned < 64 ? 0 : unsigned < 4096 ? 1 : unsigned < 1 << 20 ? 2 : 3;
    this.write(sizeClass, 2);
    this.write(unsigned, UVAR_BITS[sizeClass]);
  }

  svar(value: number) {
    const whole = Math.trunc(value);
    this.uvar(whole >= 0 ? whole * 2 : -whole * 2 - 1);
  }

  /** Appends every bit written to `other`. */
  append(other: BitWriter) {
    const reader = new BitReader(other.bytes());
    let left = other.bitLength;
    while (left > 0) {
      const bits = Math.min(32, left);
      this.write(reader.read(bits), bits);
      left -= bits;
    }
  }

  /** Bytes written so far (the last byte zero-padded). */
  bytes() {
    return this.buf.subarray(0, (this.bit + 7) >>> 3);
  }

  private ensure(bits: number) {
    const need = (this.bit + bits + 7) >>> 3;
    if (need <= this.buf.length) return;
    const next = new Uint8Array(Math.max(need, this.buf.length * 2));
    next.set(this.buf);
    this.buf = next;
  }
}

export class BitReader {
  private bit = 0;

  constructor(private readonly buf: Uint8Array) {}

  get remainingBits() {
    return this.buf.length * 8 - this.bit;
  }

  read(bits: number): number {
    if (bits <= 0) return 0;
    if (this.bit + bits > this.buf.length * 8) throw new RangeError("read past the end");
    let value = 0;
    let done = 0;
    while (done < bits) {
      const byte = this.bit >>> 3;
      const off = this.bit & 7;
      const take = Math.min(8 - off, bits - done);
      const part = (this.buf[byte] >>> off) & ((1 << take) - 1);
      value += part * 2 ** done;
      done += take;
      this.bit += take;
    }
    return value;
  }

  bool() {
    return this.read(1) === 1;
  }

  signed(bits: number) {
    const value = this.read(bits);
    return value >= 2 ** (bits - 1) ? value - 2 ** bits : value;
  }

  uvar() {
    return this.read(UVAR_BITS[this.read(2)]);
  }

  svar() {
    const z = this.uvar();
    return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
  }
}
