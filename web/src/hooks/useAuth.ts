import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
} from '../lib/api';
import {
  mergeGuestReviewsIntoAccount,
  type MergeGuestReviewsResult,
} from '../lib/sync';

export const AUTH_ME_QUERY_KEY = ['auth', 'me'] as const;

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
      queryClient.invalidateQueries({ queryKey: ['books'] }),
      queryClient.invalidateQueries({ queryKey: ['book-questions'] }),
      queryClient.invalidateQueries({ queryKey: ['cached-questions'] }),
      queryClient.invalidateQueries({ queryKey: ['progress'] }),
      queryClient.invalidateQueries({ queryKey: ['guest-reviews'] }),
      queryClient.invalidateQueries({ queryKey: ['pending-reviews'] }),
      queryClient.invalidateQueries({ queryKey: ['unlock', 'config'] }),
    ]);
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
    mutationFn: async () => {
      try {
        await authLogout();
      } finally {
        const repo = await import('../db/repository');
        await repo.clearAuthScopedCache();
      }
    },
    onSuccess: async () => {
      queryClient.setQueryData<AuthMeResponse>(AUTH_ME_QUERY_KEY, {
        user: null,
      });
      queryClient.removeQueries({ queryKey: ['progress', 'server'] });
      await invalidateUserScopedQueries();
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
