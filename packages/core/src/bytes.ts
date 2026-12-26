export const toHex = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('hex');

export function fromHex(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw new Error('invalid hex');
  return new Uint8Array(Buffer.from(hex, 'hex'));
}

export const bytesToBigInt = (b: Uint8Array): bigint => (b.length === 0 ? 0n : BigInt('0x' + toHex(b)));

export function bigIntToBytes(value: bigint, length: number): Uint8Array {
  const hex = value.toString(16).padStart(length * 2, '0');
  if (value < 0n || hex.length > length * 2) throw new Error('integer does not fit');
  return fromHex(hex);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts));
}

export const equalBytes = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;
export const isZero = (b: Uint8Array): boolean => b.every((x) => x === 0);

/**
 * Text chosen by a contract's author, made safe to print. Control, invisible and direction-changing characters,
 * and backticks, become U+FFFD. They are replaced and not removed, so a disguised name never equals a real one.
 */
export const cleanText = (text: string, max = 300): string => {
  const clean = text.replace(/[\p{C}\p{Zl}\p{Zp}`]/gu, '\ufffd');
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};
