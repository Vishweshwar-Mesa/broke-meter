/**
 * Proof of work for sign-in codes (owner: stop bots from requesting lots of codes, no third party).
 * The server hands out a signed challenge; the browser finds a nonce so that SHA-256(challenge:nonce)
 * starts with `bits` zero bits (~1 s on a phone at 18 bits). The server checks it in microseconds and
 * accepts each challenge once. A bot pays that second of CPU for every code it asks for.
 */
import { sha256 } from "@noble/hashes/sha256";

const enc = new TextEncoder();

export function leadingZeroBits(h: Uint8Array): number {
  let n = 0;
  for (const b of h) {
    if (b === 0) {
      n += 8;
      continue;
    }
    return n + Math.clz32(b) - 24;
  }
  return n;
}

export function checkNonce(challenge: string, nonce: number, bits: number): boolean {
  if (!Number.isSafeInteger(nonce) || nonce < 0) return false;
  return leadingZeroBits(sha256(enc.encode(`${challenge}:${nonce}`))) >= bits;
}

/** Browser side: search in slices, yielding so the page stays responsive. */
export async function solve(challenge: string, bits: number, maxMs = 30_000): Promise<number> {
  const start = Date.now();
  for (let nonce = 0; ; nonce++) {
    if (checkNonce(challenge, nonce, bits)) return nonce;
    if (nonce % 20000 === 19999) {
      if (Date.now() - start > maxMs) throw new Error("pow_timeout");
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}
