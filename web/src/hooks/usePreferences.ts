import { useCallback, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColorScheme, FontSize } from '../db/dexie';
import {
  applyPreferencesToDom,
  DEFAULT_PREFERENCES,
  normalizeColorScheme,
  normalizeDailyNewLimit,
  normalizeFontSize,
  readStoredPreferenceHints,
  type UserPreferences,
} from '../lib/preferences';

export const PREFERENCES_QUERY_KEY = ['preferences'] as const;

function buildInitialPreferences(): UserPreferences {
  const hints = readStoredPreferenceHints();
  return {
    dailyNewLimit: DEFAULT_PREFERENCES.dailyNewLimit,
    fontSize: hints.fontSize ?? DEFAULT_PREFERENCES.fontSize,
    colorScheme: hints.colorScheme ?? DEFAULT_PREFERENCES.colorScheme,
  };
}

export function usePreferences() {
  const queryClient = useQueryClient();

  const query = useQuery<UserPreferences>({
    queryKey: PREFERENCES_QUERY_KEY,
    networkMode: 'always',
    queryFn: async () => {
      const repo = await import('../db/repository');
      return repo.getPreferences();
    },
    placeholderData: buildInitialPreferences,
    staleTime: Number.POSITIVE_INFINITY,
  });

  const preferences = query.data ?? buildInitialPreferences();

  useEffect(() => {
    applyPreferencesToDom(preferences);
  }, [preferences.fontSize, preferences.colorScheme]);

  const mutation = useMutation<
    UserPreferences,
    Error,
    Partial<UserPreferences>,
    { previous: UserPreferences }
  >({
    networkMode: 'always',
    mutationFn: async (patch) => {
      const repo = await import('../db/repository');
      return repo.updatePreferences(patch);
    },
    onMutate: async (patch) => {
      const previous =
        queryClient.getQueryData<UserPreferences>(PREFERENCES_QUERY_KEY) ??
        preferences;
      queryClient.setQueryData<UserPreferences>(
        PREFERENCES_QUERY_KEY,
        (current) => {
          const base = current ?? previous;
          const optimistic: UserPreferences = {
            dailyNewLimit:
              patch.dailyNewLimit !== undefined
                ? normalizeDailyNewLimit(patch.dailyNewLimit)
                : base.dailyNewLimit,
            fontSize:
              patch.fontSize !== undefined
                ? normalizeFontSize(patch.fontSize)
                : base.fontSize,
            colorScheme:
              patch.colorScheme !== undefined
                ? normalizeColorScheme(patch.colorScheme)
                : base.colorScheme,
          };
          applyPreferencesToDom(optimistic);
          return optimistic;
        },
      );
      await queryClient.cancelQueries({ queryKey: PREFERENCES_QUERY_KEY });
      return { previous };
    },
    onError: (_error, _patch, context) => {
      if (context?.previous) {
        queryClient.setQueryData(PREFERENCES_QUERY_KEY, context.previous);
        applyPreferencesToDom(context.previous);
      }
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(PREFERENCES_QUERY_KEY, saved);
      applyPreferencesToDom(saved);
    },
  });

  const updatePreferences = useCallback(
    (patch: Partial<UserPreferences>) => mutation.mutateAsync(patch),
    [mutation],
  );

  const setFontSize = useCallback(
    (fontSize: FontSize) => mutation.mutateAsync({ fontSize }),
    [mutation],
  );

  const toggleFontSize = useCallback(
    () =>
      mutation.mutateAsync({
        fontSize: preferences.fontSize === 'large' ? 'normal' : 'large',
      }),
    [mutation, preferences.fontSize],
  );

  const setColorScheme = useCallback(
    (colorScheme: ColorScheme) => mutation.mutateAsync({ colorScheme }),
    [mutation],
  );

  const setDailyNewLimit = useCallback(
    (dailyNewLimit: number) => mutation.mutateAsync({ dailyNewLimit }),
    [mutation],
  );

  return {
    preferences,
    isLoading: query.isLoading,
    isSaving: mutation.isPending,
    updatePreferences,
    setFontSize,
    toggleFontSize,
    setColorScheme,
    setDailyNewLimit,
  };
}
