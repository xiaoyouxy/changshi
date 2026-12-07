import { useCallback, useEffect } from 'react';
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  AuthMeResponse,
  AuthUser,
  LoginRequest,
  RegisterRequest,
  ResetPasswordRequest,
  SendCodeRequest,
  SendCodeResponse,
} from '@changshi/shared/schemas';
import {
  authLogin,
  authLogout,
  authRegister,
  authResetPassword,
  authSendCode,
  fetchAuthMe,
  isApiClientError,
} from '../lib/api';
import {
  mergeGuestReviewsIntoAccount,
  type MergeGuestReviewsResult,
} from '../lib/sync';

export const AUTH_ME_QUERY_KEY = ['auth', 'me'] as const;

const AUTH_SCOPED_QUERY_KEYS = [
  ['book-questions'],
  ['cached-questions'],
  ['books'],
  ['progress'],
  ['pending-reviews'],
  ['unlock', 'config'],
] as const;

interface SessionGuestMergeEntry {
  readonly userId: string;
  readonly status: 'pending' | 'done' | 'failed';
}

const sessionGuestMergeState = new WeakMap<QueryClient, SessionGuestMergeEntry>();

export interface AuthMutationOutcome {
  readonly user: AuthUser | null;
  readonly merged: MergeGuestReviewsResult | null;
}

export function useAuth() {
  const queryClient = useQueryClient();

  const meQuery = useQuery<AuthMeResponse>({
    queryKey: AUTH_ME_QUERY_KEY,
    queryFn: () => fetchAuthMe(),
    staleTime: 60_000,
    retry: false,
  });

  const invalidateUserScopedQueries = useCallback(async () => {
    await Promise.all([
      ...AUTH_SCOPED_QUERY_KEYS.map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
      queryClient.invalidateQueries({ queryKey: ['guest-reviews'] }),
    ]);
  }, [queryClient]);

  const evictAuthScopedQueries = useCallback(async () => {
    await Promise.all(
      AUTH_SCOPED_QUERY_KEYS.map((queryKey) =>
        queryClient.cancelQueries({ queryKey }),
      ),
    );
    sessionGuestMergeState.delete(queryClient);
    queryClient.setQueryData<AuthMeResponse>(AUTH_ME_QUERY_KEY, {
      user: null,
    });
    for (const queryKey of AUTH_SCOPED_QUERY_KEYS) {
      queryClient.removeQueries({ queryKey });
    }
    await queryClient.invalidateQueries({ queryKey: ['guest-reviews'] });
  }, [queryClient]);

  const sendCodeMutation = useMutation<SendCodeResponse, Error, SendCodeRequest>({
    mutationFn: (input) => authSendCode(input),
  });

  const registerMutation = useMutation<AuthMutationOutcome, Error, RegisterRequest>({
    mutationFn: async (input) => {
      const response = await authRegister(input);
      let user = response.user ?? null;
      if (!user) {
        const me = await fetchAuthMe();
        user = me.user;
      }
      let merged: MergeGuestReviewsResult | null = null;
      try {
        merged = await mergeGuestReviewsIntoAccount();
      } catch {
        merged = null;
      }
      return { user, merged };
    },
    onSuccess: async (outcome) => {
      queryClient.setQueryData<AuthMeResponse>(AUTH_ME_QUERY_KEY, {
        user: outcome.user,
      });
      if (outcome.merged?.progress) {
        queryClient.setQueryData(['progress', 'server'], outcome.merged.progress);
      }
      await invalidateUserScopedQueries();
    },
  });

  const loginMutation = useMutation<AuthMutationOutcome, Error, LoginRequest>({
    mutationFn: async (input) => {
      const response = await authLogin(input);
      let user = response.user ?? null;
      if (!user) {
        const me = await fetchAuthMe();
        user = me.user;
      }
      let merged: MergeGuestReviewsResult | null = null;
      try {
        merged = await mergeGuestReviewsIntoAccount();
      } catch {
        merged = null;
      }
      return { user, merged };
    },
    onSuccess: async (outcome) => {
      queryClient.setQueryData<AuthMeResponse>(AUTH_ME_QUERY_KEY, {
        user: outcome.user,
      });
      if (outcome.merged?.progress) {
        queryClient.setQueryData(['progress', 'server'], outcome.merged.progress);
      }
      await invalidateUserScopedQueries();
    },
  });

  const logoutMutation = useMutation<void, Error, void>({
    networkMode: 'always',
    mutationFn: async () => {
      try {
        await authLogout();
      } catch (error) {
        if (
          !isApiClientError(error) ||
          (!error.isNetworkError && error.status !== 401)
        ) {
          throw error;
        }
      } finally {
        const repo = await import('../db/repository');
        await repo.clearAuthScopedCache();
      }
    },
    onSettled: async () => {
      await evictAuthScopedQueries();
    },
  });

  const resetPasswordMutation = useMutation<void, Error, ResetPasswordRequest>({
    mutationFn: async (input) => {
      await authResetPassword(input);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
    },
  });

  const refreshAuth = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: AUTH_ME_QUERY_KEY });
  }, [queryClient]);

  const user = meQuery.data?.user ?? null;
  const userId = user?.id ?? null;

  const runAutoMergeGuestReviews = useCallback(
    async (activeUserId: string) => {
      const current = sessionGuestMergeState.get(queryClient);
      if (
        current &&
        current.userId === activeUserId &&
        (current.status === 'pending' || current.status === 'done')
      ) {
        return;
      }
      sessionGuestMergeState.set(queryClient, {
        userId: activeUserId,
        status: 'pending',
      });
      try {
        const repo = await import('../db/repository');
        const stranded = await repo.listGuestReviews();
        if (stranded.length === 0) {
          sessionGuestMergeState.set(queryClient, {
            userId: activeUserId,
            status: 'done',
          });
          return;
        }
        const merged = await mergeGuestReviewsIntoAccount();
        const latestAuth =
          queryClient.getQueryData<AuthMeResponse>(AUTH_ME_QUERY_KEY);
        if (latestAuth?.user?.id !== activeUserId) {
          return;
        }
        sessionGuestMergeState.set(queryClient, {
          userId: activeUserId,
          status: 'done',
        });
        if (merged.progress) {
          queryClient.setQueryData(['progress', 'server'], merged.progress);
        }
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['progress'] }),
          queryClient.invalidateQueries({ queryKey: ['guest-reviews'] }),
          queryClient.invalidateQueries({
            queryKey: ['guest-defer-overrides'],
          }),
        ]);
      } catch {
        const latestAuth =
          queryClient.getQueryData<AuthMeResponse>(AUTH_ME_QUERY_KEY);
        if (latestAuth?.user?.id === activeUserId) {
          sessionGuestMergeState.set(queryClient, {
            userId: activeUserId,
            status: 'failed',
          });
        }
      }
    },
    [queryClient],
  );

  useEffect(() => {
    if (!userId) {
      sessionGuestMergeState.delete(queryClient);
      return;
    }
    if (loginMutation.isPending || registerMutation.isPending) {
      return;
    }
    const current = sessionGuestMergeState.get(queryClient);
    if (!current || current.userId !== userId) {
      void runAutoMergeGuestReviews(userId);
    }
    if (typeof window === 'undefined') {
      return;
    }
    const handleOnline = () => {
      const state = sessionGuestMergeState.get(queryClient);
      if (!state || state.userId !== userId || state.status === 'failed') {
        void runAutoMergeGuestReviews(userId);
      }
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [
    loginMutation.isPending,
    queryClient,
    registerMutation.isPending,
    runAutoMergeGuestReviews,
    userId,
  ]);

  return {
    user,
    isAuthenticated: user !== null,
    isEntitled: Boolean(user?.entitled),
    isLoading: meQuery.isLoading,
    isFetching: meQuery.isFetching,
    sendCode: sendCodeMutation.mutateAsync,
    isSendingCode: sendCodeMutation.isPending,
    register: registerMutation.mutateAsync,
    isRegistering: registerMutation.isPending,
    login: loginMutation.mutateAsync,
    isLoggingIn: loginMutation.isPending,
    logout: logoutMutation.mutateAsync,
    isLoggingOut: logoutMutation.isPending,
    resetPassword: resetPasswordMutation.mutateAsync,
    isResettingPassword: resetPasswordMutation.isPending,
    refreshAuth,
  };
}
