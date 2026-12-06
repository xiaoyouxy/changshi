export const ACTIVATION_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const ACTIVATION_CODE_LENGTH = 16;
export const ACTIVATION_CODE_GROUP_SIZE = 4;

const VALID_CODE_REGEX = new RegExp(
  `^[${ACTIVATION_CODE_ALPHABET}]{${ACTIVATION_CODE_LENGTH}}$`,
);

export function normalizeActivationCode(input: string): string {
  return input.toUpperCase().replace(/[\s\-–—_]+/g, '');
}

export function formatActivationCode(raw: string): string {
  const normalized = normalizeActivationCode(raw);
  if (normalized.length === 0) {
    return '';
  }
  const groups: string[] = [];
  for (let i = 0; i < normalized.length; i += ACTIVATION_CODE_GROUP_SIZE) {
    groups.push(normalized.slice(i, i + ACTIVATION_CODE_GROUP_SIZE));
  }
  return groups.join('-');
}

export function isValidActivationCode(input: string): boolean {
  return VALID_CODE_REGEX.test(normalizeActivationCode(input));
}
