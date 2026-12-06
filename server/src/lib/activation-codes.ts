import { createHmac, randomInt } from 'node:crypto';
import {
  ACTIVATION_CODE_ALPHABET,
  ACTIVATION_CODE_LENGTH,
  formatActivationCode,
  isValidActivationCode,
  normalizeActivationCode,
} from '@changshi/shared/codes';
import { env } from '../env.js';

export {
  ACTIVATION_CODE_ALPHABET,
  ACTIVATION_CODE_LENGTH,
  formatActivationCode,
  isValidActivationCode,
  normalizeActivationCode,
};

export function generateActivationCode(): string {
  let raw = '';
  for (let i = 0; i < ACTIVATION_CODE_LENGTH; i += 1) {
    raw += ACTIVATION_CODE_ALPHABET[randomInt(0, ACTIVATION_CODE_ALPHABET.length)];
  }
  return formatActivationCode(raw);
}

export function generateUniqueActivationCodes(count: number): string[] {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`Activation code count must be a positive integer, got ${count}`);
  }
  const codes = new Set<string>();
  while (codes.size < count) {
    codes.add(generateActivationCode());
  }
  return Array.from(codes);
}

export function hashActivationCode(
  code: string,
  pepper: string = env.ACTIVATION_CODE_PEPPER,
): string {
  const normalized = normalizeActivationCode(code);
  return createHmac('sha256', pepper).update(normalized).digest('hex');
}
