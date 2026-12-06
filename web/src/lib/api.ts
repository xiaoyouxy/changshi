import { hc } from 'hono/client';
import type { AppType } from '@changshi/server/app';
import type {
  AuthMeResponse,
  AuthOkResponse,
  BookQuestionsResponse,
  BooksListResponse,
  DeferProgressResponse,
  HealthResponse,
  ImportGuestReviewsRequest,
  ImportGuestReviewsResponse,
  LoginRequest,
  ProgressResponse,
  RedeemCodeRequest,
  RedeemCodeResponse,
  RegisterRequest,
  ResetPasswordRequest,
  ReviewInput,
  ReviewSubmitResponse,
  RevisionSamplesResponse,
  SendCodeRequest,
  SendCodeResponse,
  UnlockConfigResponse,
} from '@changshi/shared/schemas';

export interface ApiClientOptions {
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
}

export function createApiClient(options: ApiClientOptions = {}) {
  return hc<AppType>(options.baseUrl ?? '/', {
    fetch: options.fetch,
    init: {
      credentials: 'include',
    },
  });
}

export type ApiClient = ReturnType<typeof createApiClient>;

export const apiClient: ApiClient = createApiClient();

export interface ApiClientErrorInit {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly retryAfter?: number;
  readonly details?: unknown;
  readonly isNetworkError?: boolean;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;
  readonly details?: unknown;
  readonly isNetworkError: boolean;

  constructor(init: ApiClientErrorInit) {
    super(init.message);
    this.name = 'ApiClientError';
    this.status = init.status;
    this.code = init.code;
    this.retryAfter = init.retryAfter;
    this.details = init.details;
    this.isNetworkError = init.isNetworkError ?? false;
  }
}

export function isApiClientError(error: unknown): error is ApiClientError {
  return error instanceof ApiClientError;
}

interface RawErrorPayload {
  readonly error?: unknown;
  readonly message?: unknown;
  readonly details?: unknown;
}

function parseRetryAfter(headerValue: string | null): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const seconds = Number.parseInt(headerValue, 10);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds;
  }
  return undefined;
}

async function safeReadJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function parseResponse<T>(response: Response): Promise<T> {
  const payload = await safeReadJson(response);
  if (!response.ok) {
    const raw = (payload ?? {}) as RawErrorPayload;
    const code =
      typeof raw.error === 'string' && raw.error.length > 0
        ? raw.error
        : `HTTP_${response.status}`;
    const message =
      typeof raw.message === 'string' && raw.message.length > 0
        ? raw.message
        : `请求失败（${response.status}）`;
    throw new ApiClientError({
      status: response.status,
      code,
      message,
      retryAfter: parseRetryAfter(response.headers.get('Retry-After')),
      details: raw.details,
    });
  }
  return payload as T;
}

async function performRequest<T>(
  request: () => Promise<Response>,
): Promise<T> {
  let response: Response;
  try {
    response = await request();
  } catch (error) {
    const message =
      error instanceof Error && error.message
        ? error.message
        : '网络连接异常，请稍后重试';
    throw new ApiClientError({
      status: 0,
      code: 'NETWORK_ERROR',
      message,
      isNetworkError: true,
    });
  }
  return parseResponse<T>(response);
}

export function createApiMethods(client: ApiClient = apiClient) {
  return {
    async fetchHealth(): Promise<HealthResponse> {
      const payload = await performRequest<HealthResponse>(() =>
        client.api.health.$get(),
      );
      if (payload.status !== 'ok') {
        throw new ApiClientError({
          status: 500,
          code: 'INVALID_HEALTH_STATUS',
          message: '服务健康状态异常',
        });
      }
      return payload;
    },

    authSendCode(input: SendCodeRequest): Promise<SendCodeResponse> {
      return performRequest<SendCodeResponse>(() =>
        client.api.auth['send-code'].$post({ json: input }),
      );
    },

    authRegister(input: RegisterRequest): Promise<AuthOkResponse> {
      return performRequest<AuthOkResponse>(() =>
        client.api.auth.register.$post({ json: input }),
      );
    },

    authLogin(input: LoginRequest): Promise<AuthOkResponse> {
      return performRequest<AuthOkResponse>(() =>
        client.api.auth.login.$post({ json: input }),
      );
    },

    authLogout(): Promise<AuthOkResponse> {
      return performRequest<AuthOkResponse>(() =>
        client.api.auth.logout.$post(),
      );
    },

    authResetPassword(input: ResetPasswordRequest): Promise<AuthOkResponse> {
      return performRequest<AuthOkResponse>(() =>
        client.api.auth['reset-password'].$post({ json: input }),
      );
    },

    fetchAuthMe(): Promise<AuthMeResponse> {
      return performRequest<AuthMeResponse>(() => client.api.auth.me.$get());
    },

    fetchBooks(): Promise<BooksListResponse> {
      return performRequest<BooksListResponse>(() => client.api.books.$get());
    },

    async fetchBookQuestions(
      bookId: string,
      options: FetchBookQuestionsOptions = {},
    ): Promise<FetchBookQuestionsResult> {
      let response: Response;
      try {
        response = await client.api.books[':bookId'].questions.$get(
          {
            param: { bookId },
            query:
              options.version !== undefined
                ? { version: String(options.version) }
                : {},
          },
          options.etag
            ? { headers: { 'If-None-Match': options.etag } }
            : undefined,
        );
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : '网络连接异常，请稍后重试';
        throw new ApiClientError({
          status: 0,
          code: 'NETWORK_ERROR',
          message,
          isNetworkError: true,
        });
      }

      const etag = response.headers.get('ETag');
      if (response.status === 304) {
        return { status: 304, etag };
      }
      const data = await parseResponse<BookQuestionsResponse>(response);
      return { status: 200, data, etag };
    },

    fetchRevisionSamples(): Promise<RevisionSamplesResponse> {
      return performRequest<RevisionSamplesResponse>(() =>
        client.api.revisions.samples.$get(),
      );
    },

    fetchUnlockConfig(): Promise<UnlockConfigResponse> {
      return performRequest<UnlockConfigResponse>(() =>
        client.api.unlock.config.$get(),
      );
    },

    redeemActivationCode(input: RedeemCodeRequest): Promise<RedeemCodeResponse> {
      return performRequest<RedeemCodeResponse>(() =>
        client.api.unlock.redeem.$post({ json: input }),
      );
    },

    submitReview(input: ReviewInput): Promise<ReviewSubmitResponse> {
      return performRequest<ReviewSubmitResponse>(() =>
        client.api.reviews.$post({ json: input }),
      );
    },

    importGuestReviews(
      input: ImportGuestReviewsRequest,
    ): Promise<ImportGuestReviewsResponse> {
      return performRequest<ImportGuestReviewsResponse>(() =>
        client.api.reviews['import-guest'].$post({ json: input }),
      );
    },

    fetchProgress(): Promise<ProgressResponse> {
      return performRequest<ProgressResponse>(() =>
        client.api.progress.$get(),
      );
    },

    deferProgress(): Promise<DeferProgressResponse> {
      return performRequest<DeferProgressResponse>(() =>
        client.api.progress.defer.$post(),
      );
    },
  };
}

const defaultApi = createApiMethods(apiClient);

export function fetchHealth(): Promise<HealthResponse> {
  return defaultApi.fetchHealth();
}

export function authSendCode(
  input: SendCodeRequest,
  client?: ApiClient,
): Promise<SendCodeResponse> {
  return (client ? createApiMethods(client) : defaultApi).authSendCode(input);
}

export function authRegister(
  input: RegisterRequest,
  client?: ApiClient,
): Promise<AuthOkResponse> {
  return (client ? createApiMethods(client) : defaultApi).authRegister(input);
}

export function authLogin(
  input: LoginRequest,
  client?: ApiClient,
): Promise<AuthOkResponse> {
  return (client ? createApiMethods(client) : defaultApi).authLogin(input);
}

export function authLogout(): Promise<AuthOkResponse> {
  return defaultApi.authLogout();
}

export function authResetPassword(
  input: ResetPasswordRequest,
  client?: ApiClient,
): Promise<AuthOkResponse> {
  return (client ? createApiMethods(client) : defaultApi).authResetPassword(
    input,
  );
}

export function fetchAuthMe(): Promise<AuthMeResponse> {
  return defaultApi.fetchAuthMe();
}

export function fetchBooks(): Promise<BooksListResponse> {
  return defaultApi.fetchBooks();
}

export interface FetchBookQuestionsOptions {
  readonly version?: number;
  readonly etag?: string | null;
}

export type FetchBookQuestionsResult =
  | {
      readonly status: 304;
      readonly etag: string | null;
    }
  | {
      readonly status: 200;
      readonly data: BookQuestionsResponse;
      readonly etag: string | null;
    };

export function fetchBookQuestions(
  bookId: string,
  options: FetchBookQuestionsOptions = {},
  client?: ApiClient,
): Promise<FetchBookQuestionsResult> {
  return (client ? createApiMethods(client) : defaultApi).fetchBookQuestions(
    bookId,
    options,
  );
}

export function fetchRevisionSamples(): Promise<RevisionSamplesResponse> {
  return defaultApi.fetchRevisionSamples();
}

export function fetchUnlockConfig(): Promise<UnlockConfigResponse> {
  return defaultApi.fetchUnlockConfig();
}

export function redeemActivationCode(
  input: RedeemCodeRequest,
  client?: ApiClient,
): Promise<RedeemCodeResponse> {
  return (client ? createApiMethods(client) : defaultApi).redeemActivationCode(
    input,
  );
}

export function submitReview(
  input: ReviewInput,
  client?: ApiClient,
): Promise<ReviewSubmitResponse> {
  return (client ? createApiMethods(client) : defaultApi).submitReview(input);
}

export function importGuestReviews(
  input: ImportGuestReviewsRequest,
  client?: ApiClient,
): Promise<ImportGuestReviewsResponse> {
  return (client ? createApiMethods(client) : defaultApi).importGuestReviews(
    input,
  );
}

export function fetchProgress(): Promise<ProgressResponse> {
  return defaultApi.fetchProgress();
}

export function deferProgress(): Promise<DeferProgressResponse> {
  return defaultApi.deferProgress();
}
