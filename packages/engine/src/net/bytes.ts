const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: false,
});

/** Writes a message; the same buffer is used again for the next one. */
export class ByteWriter {
  private bytes = new Uint8Array(1024);
  private view = new DataView(this.bytes.buffer);
  private length = 0;

  start(): this {
    this.length = 0;
    return this;
  }

  /** The message, copied out of the shared buffer. */
  finish(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }

  u8(value: number): void {
    const at = this.reserve(1);
    this.view.setUint8(at, value);
  }
  u16(value: number): void {
    const at = this.reserve(2);
    this.view.setUint16(at, value);
  }
  i16(value: number): void {
    const at = this.reserve(2);
    this.view.setInt16(at, value);
  }
  u32(value: number): void {
    const at = this.reserve(4);
    this.view.setUint32(at, value);
  }
  i32(value: number): void {
    const at = this.reserve(4);
    this.view.setInt32(at, value);
  }
  f32(value: number): void {
    const at = this.reserve(4);
    this.view.setFloat32(at, value);
  }

  /** A whole number up to 32 bits, in as few bytes as it needs. */
  count(value: number): void {
    let rest = value >>> 0;
    while (rest > 0x7f) {
      this.u8((rest & 0x7f) | 0x80);
      rest >>>= 7;
    }
    this.u8(rest);
  }

  /** Bytes as they are; what reads them knows they go to the end. */
  all(bytes: Uint8Array): void {
    const at = this.reserve(bytes.byteLength);
    this.bytes.set(bytes, at);
  }

  json(value: unknown): void {
    const text = encoder.encode(JSON.stringify(value));
    this.count(text.byteLength);
    const at = this.reserve(text.byteLength);
    this.bytes.set(text, at);
  }

  /** Makes room and may move to a larger buffer, so call it before touching one. */
  private reserve(size: number): number {
    const start = this.length;
    this.length += size;
    if (this.length > this.bytes.byteLength) {
      const larger = new Uint8Array(
        Math.max(this.length, this.bytes.byteLength * 2),
      );
      larger.set(this.bytes);
      this.bytes = larger;
      this.view = new DataView(larger.buffer);
    }
    return start;
  }
}

/** Reads a message; running past its end throws a `RangeError`. */
export class ByteReader {
  private offset = 0;
  private readonly view: DataView;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get done(): boolean {
    return this.offset >= this.bytes.byteLength;
  }

  u8(): number {
    return this.view.getUint8(this.advance(1));
  }
  u16(): number {
    return this.view.getUint16(this.advance(2));
  }
  i16(): number {
    return this.view.getInt16(this.advance(2));
  }
  u32(): number {
    return this.view.getUint32(this.advance(4));
  }
  i32(): number {
    return this.view.getInt32(this.advance(4));
  }
  f32(): number {
    return this.view.getFloat32(this.advance(4));
  }

  count(): number {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = this.u8();
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    throw new RangeError("A count runs past 32 bits.");
  }

  json(): unknown {
    const length = this.count();
    const start = this.advance(length);
    if (start + length > this.bytes.byteLength)
      throw new RangeError("A text runs past the message.");
    return JSON.parse(
      decoder.decode(this.bytes.subarray(start, start + length)),
    ) as unknown;
  }

  /** Everything not read yet. */
  rest(): Uint8Array {
    return this.bytes.subarray(this.offset);
  }

  private advance(size: number): number {
    const start = this.offset;
    this.offset += size;
    return start;
  }
}
