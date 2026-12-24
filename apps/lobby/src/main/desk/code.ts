// The code a person reads on one computer and types on the other (ADR 0095). It is the key of the one connection that
// pairs them, stretched with scrypt; what that connection carries is a random key of 32 bytes, used from then on.
// Fifty random bits, five minutes and ten tries: too few to guess against, short enough to type.
import { randomInt, scrypt } from "node:crypto";

const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";             // Crockford's: no I, L, O or U
const LENGTH = 10;
const SALT = "lobby-desk-pairing-v1";

export const CODE_MS = 5 * 60_000;
export const CODE_TRIES = 10;

export function newCode(): string {
  let code = "";
  for (let i = 0; i < LENGTH; i += 1) code += LETTERS[randomInt(LETTERS.length)];
  return code;
}

export const shownCode = (code: string): string => `${code.slice(0, LENGTH / 2)}-${code.slice(LENGTH / 2)}`;

// What the person typed, forgiving case, spaces, dashes and the letters people mix up; undefined when it is no code.
export function readCode(text: string): string | undefined {
  const code = text.toUpperCase().replace(/[\s\-–—]/gu, "").replace(/[IL]/gu, "1").replace(/O/gu, "0");
  return code.length === LENGTH && [...code].every((c) => LETTERS.includes(c)) ? code : undefined;
}

export function keyOfCode(code: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(code, SALT, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => { if (error) reject(error); else resolve(key); });
  });
}
