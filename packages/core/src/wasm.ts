/**
 * A small, bounded WebAssembly parser. It reads structure only and never runs code.
 * Input is untrusted: every read is bounds-checked and every count is limited.
 */
export interface WasmImport {
  module: string;
  name: string;
}
export interface WasmExport {
  name: string;
  /** Function index. */
  index: number;
}
export interface DataSegment {
  /** Linear memory address, or null when the segment is passive or its offset is not constant. */
  address: number | null;
  bytes: Uint8Array;
}
export interface WasmModule {
  imports: WasmImport[];
  exports: WasmExport[];
  data: DataSegment[];
  custom: Map<string, Uint8Array[]>;
  /** Direct callees of each defined function, or null when the code could not be decoded. */
  calls: Map<number, Set<number>> | null;
  /** Functions that contain an indirect call. */
  indirectCallers: Set<number>;
  /** Functions placed in a table: the possible targets of an indirect call. */
  tableFunctions: Set<number>;
  functionCount: number;
}

export class WasmError extends Error {
  override name = 'WasmError';
}

export const WASM_LIMITS = { bytes: 4 * 1024 * 1024, items: 200_000, nameLength: 4096 } as const;

class Reader {
  constructor(
    readonly buf: Uint8Array,
    public pos = 0,
    readonly end = buf.length,
  ) {}
  get done(): boolean {
    return this.pos >= this.end;
  }
  u8(): number {
    if (this.pos >= this.end) throw new WasmError('unexpected end');
    return this.buf[this.pos++]!;
  }
  take(n: number): Uint8Array {
    if (n < 0 || n > this.end - this.pos) throw new WasmError('length out of range');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  /** Unsigned LEB128, at most 32 bits. */
  u32(): number {
    let result = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const b = this.u8();
      result += (b & 0x7f) * 2 ** shift;
      if ((b & 0x80) === 0) {
        if (result > 0xffffffff) throw new WasmError('integer too large');
        return result;
      }
    }
    throw new WasmError('integer too long');
  }
  /** Signed LEB128. */
  signed(bits: 32 | 33 | 64): bigint {
    let result = 0n;
    let shift = 0n;
    for (let i = 0; i < Math.ceil(bits / 7); i++) {
      const b = this.u8();
      result |= BigInt(b & 0x7f) << shift;
      shift += 7n;
      if ((b & 0x80) === 0) return BigInt.asIntN(64, b & 0x40 ? result - (1n << shift) : result);
    }
    throw new WasmError('integer too long');
  }
  count(): number {
    const n = this.u32();
    if (n > WASM_LIMITS.items) throw new WasmError('too many items');
    return n;
  }
  name(): string {
    const n = this.u32();
    if (n > WASM_LIMITS.nameLength) throw new WasmError('name too long');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(this.take(n));
    } catch (e) {
      if (e instanceof WasmError) throw e;
      throw new WasmError('invalid name');
    }
  }
  limits(): void {
    const flags = this.u8();
    this.u32();
    if (flags & 1) this.u32();
  }
}

/** Reads a constant expression. Returns the value of a lone `i32.const`, or null for anything else. */
function constExpr(r: Reader): number | null {
  let value: number | null = null;
  for (let first = true; ; first = false) {
    const op = r.u8();
    if (op === 0x0b) return value;
    if (op === 0x41) value = first ? Number(BigInt.asUintN(32, r.signed(32))) : (r.signed(32), null);
    else {
      value = null;
      if (op === 0x42) r.signed(64);
      else if (op === 0x43) r.take(4);
      else if (op === 0x44) r.take(8);
      else if (op === 0x23 || op === 0xd2) r.u32();
      else if (op === 0xd0) r.signed(33);
      else throw new WasmError('unsupported constant expression');
    }
  }
}

/** Skips one instruction and reports calls. Throws on any opcode it does not know. */
function instruction(r: Reader, onCall: (f: number) => void, onIndirect: () => void): void {
  const op = r.u8();
  if (op === 0x10 || op === 0x12) return onCall(r.u32());
  if (op === 0x11 || op === 0x13) {
    r.u32();
    r.u32();
    return onIndirect();
  }
  if (op === 0x02 || op === 0x03 || op === 0x04) return void r.signed(33);
  if (op === 0x0c || op === 0x0d) return void r.u32();
  if (op === 0x0e) {
    for (let n = r.count() + 1; n > 0; n--) r.u32();
    return;
  }
  if (op === 0x1c) {
    for (let n = r.count(); n > 0; n--) r.u8();
    return;
  }
  if (op >= 0x20 && op <= 0x26) return void r.u32();
  if (op >= 0x28 && op <= 0x3e) {
    r.u32();
    r.u32();
    return;
  }
  if (op === 0x3f || op === 0x40) return void r.u8();
  if (op === 0x41) return void r.signed(32);
  if (op === 0x42) return void r.signed(64);
  if (op === 0x43) return void r.take(4);
  if (op === 0x44) return void r.take(8);
  if (op === 0xd0) return void r.signed(33);
  if (op === 0xd2) return void r.u32();
  if (op === 0xfc) {
    const sub = r.u32();
    if (sub <= 7) return;
    if (sub === 8 || sub === 10 || sub === 12 || sub === 14) {
      r.u32();
      r.u32();
      return;
    }
    if (sub <= 17) return void r.u32();
    throw new WasmError('unknown opcode');
  }
  const plain = op === 0x00 || op === 0x01 || op === 0x05 || op === 0x0b || op === 0x0f || op === 0x1a || op === 0x1b;
  if (plain || (op >= 0x45 && op <= 0xc4) || op === 0xd1) return;
  throw new WasmError(`unknown opcode 0x${op.toString(16)}`);
}

export function parseWasm(bytes: Uint8Array): WasmModule {
  if (bytes.length > WASM_LIMITS.bytes) throw new WasmError('module too large');
  const r = new Reader(bytes);
  if (Buffer.from(r.take(8)).toString('hex') !== '0061736d01000000') throw new WasmError('not a WebAssembly 1 module');

  const mod: WasmModule = {
    imports: [],
    exports: [],
    data: [],
    custom: new Map(),
    calls: new Map(),
    indirectCallers: new Set(),
    tableFunctions: new Set(),
    functionCount: 0,
  };
  let previous = 0;
  while (!r.done) {
    const id = r.u8();
    const size = r.u32();
    const body = r.take(size);
    const s = new Reader(body);
    if (id === 0) {
      const name = s.name();
      const list = mod.custom.get(name) ?? [];
      list.push(body.subarray(s.pos));
      mod.custom.set(name, list);
      continue;
    }
    // Section 12 (data count) sits between 9 and 10; all others are in increasing order.
    const order = id === 12 ? 9.5 : id;
    if (id > 12 || order <= previous) throw new WasmError('sections out of order');
    previous = order;
    if (id === 2) {
      for (let n = s.count(); n > 0; n--) {
        const module = s.name();
        const name = s.name();
        const kind = s.u8();
        if (kind === 0) {
          s.u32();
          mod.imports.push({ module, name });
        } else if (kind === 1) {
          s.u8();
          s.limits();
        } else if (kind === 2) s.limits();
        else if (kind === 3) s.take(2);
        else throw new WasmError('unknown import kind');
      }
    } else if (id === 3) {
      mod.functionCount = s.count();
    } else if (id === 7) {
      for (let n = s.count(); n > 0; n--) {
        const name = s.name();
        const kind = s.u8();
        const index = s.u32();
        if (kind === 0) mod.exports.push({ name, index });
      }
    } else if (id === 9) {
      elements(s, mod);
    } else if (id === 10) {
      code(s, mod);
    } else if (id === 11) {
      for (let n = s.count(); n > 0; n--) {
        const flag = s.u32();
        if (flag > 2) throw new WasmError('unknown data segment kind');
        if (flag === 2) s.u32();
        const address = flag === 1 ? null : constExpr(s);
        mod.data.push({ address, bytes: s.take(s.u32()) });
      }
    }
  }
  return mod;
}

function elements(s: Reader, mod: WasmModule): void {
  for (let n = s.count(); n > 0; n--) {
    const flag = s.u32();
    if (flag > 7) throw new WasmError('unknown element segment kind');
    if ((flag & 1) === 0) {
      if (flag & 2) s.u32();
      constExpr(s);
    }
    if (flag & 3) s.u8();
    for (let m = s.count(); m > 0; m--) {
      if (flag & 4) {
        const op = s.u8();
        if (op === 0xd2) mod.tableFunctions.add(s.u32());
        else if (op === 0xd0) s.signed(33);
        else throw new WasmError('unsupported element expression');
        if (s.u8() !== 0x0b) throw new WasmError('unsupported element expression');
      } else mod.tableFunctions.add(s.u32());
    }
  }
}

function code(s: Reader, mod: WasmModule): void {
  const count = s.count();
  if (count !== mod.functionCount) throw new WasmError('function and code counts differ');
  for (let i = 0; i < count; i++) {
    const index = mod.imports.length + i;
    const f = new Reader(s.take(s.u32()));
    if (!mod.calls) continue;
    try {
      for (let n = f.count(); n > 0; n--) {
        f.u32();
        f.u8();
      }
      const callees = new Set<number>();
      while (!f.done) {
        instruction(
          f,
          (target) => callees.add(target),
          () => mod.indirectCallers.add(index),
        );
      }
      mod.calls.set(index, callees);
    } catch (e) {
      if (!(e instanceof WasmError)) throw e;
      // Without every function decoded, reachability cannot be relied on. Report it as unavailable.
      mod.calls = null;
    }
  }
}

/** Import keys such as `c.o`, the form used in env.json. */
export const importKeys = (mod: WasmModule): Set<string> => new Set(mod.imports.map((i) => `${i.module}.${i.name}`));

/**
 * Host functions each exported function can reach. This over-approximates: an indirect call is taken to
 * reach every function in a table. So "cannot reach" is reliable, while "can reach" is only a possibility.
 */
export function reachableImports(mod: WasmModule): Map<string, Set<string>> | null {
  if (!mod.calls) return null;
  const calls = mod.calls;
  const out = new Map<string, Set<string>>();
  for (const exp of mod.exports) {
    const seen = new Set<number>();
    const found = new Set<string>();
    const queue = [exp.index];
    while (queue.length > 0) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      const imported = mod.imports[f];
      if (imported) {
        found.add(`${imported.module}.${imported.name}`);
        continue;
      }
      const callees = calls.get(f);
      if (!callees) return null;
      queue.push(...callees);
      if (mod.indirectCallers.has(f)) queue.push(...mod.tableFunctions);
    }
    out.set(exp.name, found);
  }
  return out;
}
