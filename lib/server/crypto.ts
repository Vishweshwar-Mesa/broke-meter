/** AES-256-GCM for secrets we must store (a user's sheet read key). Key: DATA_KEY (base64, 32 bytes), server env only. */
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

async function key(dataKey: string): Promise<CryptoKey> {
  const raw = unb64(dataKey);
  if (raw.length !== 32) throw new Error("DATA_KEY must be 32 bytes (base64)");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** "v1.<iv>.<ciphertext>" — the owner id is bound as associated data so a value can't be moved to another account. */
export async function seal(plain: string, dataKey: string, ownerId: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(ownerId) }, await key(dataKey), enc.encode(plain)));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function open(sealed: string, dataKey: string, ownerId: string): Promise<string> {
  const m = /^v1\.([A-Za-z0-9+/=]+)\.([A-Za-z0-9+/=]+)$/.exec(sealed);
  if (!m) throw new Error("bad_sealed_value");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(m[1]!), additionalData: enc.encode(ownerId) }, await key(dataKey), unb64(m[2]!));
  return dec.decode(pt);
}
