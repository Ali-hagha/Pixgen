export interface GifFrame {
  width: number;
  height: number;
  /** width * height * 4 bytes. Pixels with alpha below 128 are written as transparent. */
  rgba: Uint8Array;
  /** This frame's delay in hundredths of a second (2..65535); overrides opts.fps. */
  delayCs?: number;
}

export interface GifOptions {
  /** 1..60 (default 12.5). GIF stores delays in hundredths of a second, so the real rate may differ: see gifDelayCs. */
  fps?: number;
  /** How many times to repeat; 0 (default) loops forever. */
  loopCount?: number;
}

export const MAX_GIF_SIDE = 2048;
export const MAX_GIF_FRAMES = 512;
const MAX_LZW_CODES = 4096;
const TRANSPARENT = -1;

/** Frame delay in hundredths of a second. Never below 2: browsers slow shorter delays right down. */
export function gifDelayCs(fps: number): number {
  if (!Number.isFinite(fps) || fps < 1 || fps > 60) throw new Error(`fps must be from 1 to 60, got ${fps}.`);
  return Math.max(2, Math.round(100 / fps));
}

class ByteWriter {
  private buf = Buffer.alloc(1 << 16);
  private len = 0;

  byte(b: number): void {
    if (this.len === this.buf.length) this.buf = Buffer.concat([this.buf], this.buf.length * 2);
    this.buf[this.len++] = b;
  }
  u16(n: number): void {
    this.byte(n & 0xff);
    this.byte((n >> 8) & 0xff);
  }
  ascii(s: string): void {
    for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i));
  }
  done(): Buffer {
    return Buffer.from(this.buf.subarray(0, this.len));
  }
}

/** Writes one image's palette indices as GIF LZW data: minimum code size, sub-blocks, terminator. */
function writeLzw(out: ByteWriter, indices: Uint8Array, minCodeSize: number): void {
  const clearCode = 1 << minCodeSize;
  const endCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let next = endCode + 1;
  let table = new Map<number, number>();

  let block: number[] = [];
  let bits = 0;
  let bitCount = 0;
  const flushBlock = () => {
    if (block.length === 0) return;
    out.byte(block.length);
    for (const b of block) out.byte(b);
    block = [];
  };
  const pushByte = (b: number) => {
    block.push(b);
    if (block.length === 255) flushBlock();
  };
  const emit = (code: number) => {
    bits |= code << bitCount;
    bitCount += codeSize;
    while (bitCount >= 8) {
      pushByte(bits & 0xff);
      bits >>>= 8;
      bitCount -= 8;
    }
  };

  out.byte(minCodeSize);
  emit(clearCode);
  let prefix = indices[0]!;
  for (let i = 1; i < indices.length; i++) {
    const key = (prefix << 8) | indices[i]!;
    const known = table.get(key);
    if (known !== undefined) {
      prefix = known;
      continue;
    }
    emit(prefix);
    if (next === MAX_LZW_CODES) {
      emit(clearCode);
      table = new Map();
      codeSize = minCodeSize + 1;
      next = endCode + 1;
    } else {
      if (next === 1 << codeSize) codeSize++;
      table.set(key, next++);
    }
    prefix = indices[i]!;
  }
  emit(prefix);
  // The decoder adds one more entry here, which may widen its next code
  if (next === 1 << codeSize && codeSize < 12) codeSize++;
  emit(endCode);
  if (bitCount > 0) pushByte(bits & 0xff);
  flushBlock();
  out.byte(0);
}

/**
 * Encodes frames as a looping GIF89a with one exact, shared colour table. There is no colour reduction: more than
 * 256 colours (counting transparency as one) is an error.
 */
export function encodeAnimatedGif(frames: GifFrame[], opts: GifOptions = {}): Buffer {
  if (frames.length === 0) throw new Error("A GIF needs at least one frame.");
  if (frames.length > MAX_GIF_FRAMES) {
    throw new Error(`A GIF can have at most ${MAX_GIF_FRAMES} frames, got ${frames.length}.`);
  }
  const { width, height } = frames[0]!;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`GIF frames need a positive whole size, got ${width}x${height}.`);
  }
  if (width > MAX_GIF_SIDE || height > MAX_GIF_SIDE) {
    throw new Error(`GIF frames can be at most ${MAX_GIF_SIDE}px per side, got ${width}x${height}.`);
  }
  const delay = gifDelayCs(opts.fps ?? 12.5);
  const loopCount = opts.loopCount ?? 0;
  if (!Number.isInteger(loopCount) || loopCount < 0 || loopCount > 0xffff) {
    throw new Error(`loopCount must be an integer 0..65535, got ${loopCount}.`);
  }

  const colorIndex = new Map<number, number>();
  const indexed = frames.map((f, n) => {
    if (f.width !== width || f.height !== height) {
      throw new Error(`GIF frame ${n} is ${f.width}x${f.height}, but the first frame is ${width}x${height}.`);
    }
    if (f.rgba.length !== width * height * 4) {
      throw new Error(`GIF frame ${n} has ${f.rgba.length} bytes; expected ${width * height * 4}.`);
    }
    const indices = new Uint8Array(width * height);
    for (let i = 0, o = 0; i < indices.length; i++, o += 4) {
      const key = f.rgba[o + 3]! < 128 ? TRANSPARENT : (f.rgba[o]! << 16) | (f.rgba[o + 1]! << 8) | f.rgba[o + 2]!;
      let idx = colorIndex.get(key);
      if (idx === undefined) {
        idx = colorIndex.size;
        if (idx === 256) {
          throw new Error("A GIF can hold at most 256 colours. Use one shared palette for all the sprites.");
        }
        colorIndex.set(key, idx);
      }
      indices[i] = idx;
    }
    return indices;
  });

  const tableBits = Math.max(1, Math.ceil(Math.log2(colorIndex.size)));
  const transparentIndex = colorIndex.get(TRANSPARENT);
  const out = new ByteWriter();

  out.ascii("GIF89a");
  out.u16(width);
  out.u16(height);
  out.byte(0x80 | ((tableBits - 1) << 4) | (tableBits - 1));
  out.byte(0);
  out.byte(0);
  const colors = [...colorIndex.keys()];
  for (let i = 0; i < 1 << tableBits; i++) {
    const c = Math.max(0, colors[i] ?? 0);
    out.byte((c >> 16) & 0xff);
    out.byte((c >> 8) & 0xff);
    out.byte(c & 0xff);
  }

  out.byte(0x21);
  out.byte(0xff);
  out.byte(11);
  out.ascii("NETSCAPE2.0");
  out.byte(3);
  out.byte(1);
  out.u16(loopCount);
  out.byte(0);

  for (const [n, indices] of indexed.entries()) {
    const own = frames[n]!.delayCs;
    const frameDelay = own === undefined ? delay : Math.min(0xffff, Math.max(2, Math.round(own)));
    const hasTransparency = transparentIndex !== undefined;
    // With transparency each frame must be cleared before the next one; otherwise it is simply painted over
    const disposal = hasTransparency ? 2 : 1;
    out.byte(0x21);
    out.byte(0xf9);
    out.byte(4);
    out.byte((disposal << 2) | (hasTransparency ? 1 : 0));
    out.u16(frameDelay);
    out.byte(transparentIndex ?? 0);
    out.byte(0);

    out.byte(0x2c);
    out.u16(0);
    out.u16(0);
    out.u16(width);
    out.u16(height);
    out.byte(0);
    writeLzw(out, indices, Math.max(2, tableBits));
  }
  out.byte(0x3b);
  return out.done();
}
