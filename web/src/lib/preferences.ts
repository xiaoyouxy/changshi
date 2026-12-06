import type { ColorScheme, FontSize } from '../db/dexie';

export const MIN_DAILY_NEW_LIMIT = 5;
export const MAX_DAILY_NEW_LIMIT = 50;
export const DEFAULT_DAILY_NEW_LIMIT = 20;

export interface UserPreferences {
  readonly dailyNewLimit: number;
  readonly fontSize: FontSize;
  readonly colorScheme: ColorScheme;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  dailyNewLimit: DEFAULT_DAILY_NEW_LIMIT,
  fontSize: 'normal',
  colorScheme: 'system',
};

const COLOR_SCHEME_STORAGE_KEY = 'color-scheme';
const FONT_SIZE_STORAGE_KEY = 'font-size';

export function normalizeDailyNewLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_DAILY_NEW_LIMIT;
  }
  const rounded = Math.round(value);
  return Math.min(MAX_DAILY_NEW_LIMIT, Math.max(MIN_DAILY_NEW_LIMIT, rounded));
}

export function normalizeFontSize(value: unknown): FontSize {
  return value === 'large' ? 'large' : 'normal';
}

export function normalizeColorScheme(value: unknown): ColorScheme {
  if (value === 'light' || value === 'dark') {
    return value;
  }
  return 'system';
}

export function colorSchemeToMetaContent(
  scheme: ColorScheme,
): 'light dark' | 'light' | 'dark' {
  if (scheme === 'light' || scheme === 'dark') {
    return scheme;
  }
  return 'light dark';
}

export function readStoredPreferenceHints(): Partial<UserPreferences> {
  if (typeof window === 'undefined') {
    return {};
  }
  const hints: { fontSize?: FontSize; colorScheme?: ColorScheme } = {};
  try {
    const scheme = window.localStorage.getItem(COLOR_SCHEME_STORAGE_KEY);
    if (scheme === 'light' || scheme === 'dark') {
      hints.colorScheme = scheme;
    }
    const fontSize = window.localStorage.getItem(FONT_SIZE_STORAGE_KEY);
    if (fontSize === 'normal' || fontSize === 'large') {
      hints.fontSize = fontSize;
    }
  } catch {
    return {};
  }
  return hints;
}

export function applyPreferencesToDom(
  prefs: Pick<UserPreferences, 'fontSize' | 'colorScheme'>,
): void {
  if (typeof document === 'undefined') {
    return;
  }

  const fontSize = normalizeFontSize(prefs.fontSize);
  const colorScheme = normalizeColorScheme(prefs.colorScheme);
  const metaContent = colorSchemeToMetaContent(colorScheme);

  document.documentElement.dataset.fontSize = fontSize;
  document.documentElement.dataset.colorScheme = colorScheme;

  let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'color-scheme';
    document.head.appendChild(meta);
  }
  meta.content = metaContent;

  if (typeof window !== 'undefined') {
    try {
      if (colorScheme === 'system') {
        window.localStorage.removeItem(COLOR_SCHEME_STORAGE_KEY);
      } else {
        window.localStorage.setItem(COLOR_SCHEME_STORAGE_KEY, colorScheme);
      }
      window.localStorage.setItem(FONT_SIZE_STORAGE_KEY, fontSize);
    } catch {
      return;
    }
  }
}
