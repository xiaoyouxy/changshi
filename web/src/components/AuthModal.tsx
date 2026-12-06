import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react';
import type { AuthUser } from '@changshi/shared/schemas';
import { useAuth } from '../hooks/useAuth';
import { isApiClientError } from '../lib/api';

export type AuthModalMode = 'login' | 'register' | 'reset';

export interface AuthModalProps {
  readonly open: boolean;
  readonly initialMode?: AuthModalMode;
  readonly guestReviewCount?: number;
  readonly onClose: () => void;
  readonly onSuccess?: (user: AuthUser) => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_PATTERN = /^\d{6}$/;
const DEFAULT_COOLDOWN_SECONDS = 60;

const MODE_LABELS: Readonly<Record<AuthModalMode, string>> = {
  login: '登录',
  register: '注册',
  reset: '找回密码',
};

export function AuthModal({
  open,
  initialMode = 'login',
  guestReviewCount,
  onClose,
  onSuccess,
}: AuthModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const emailInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const emailId = useId();
  const passwordId = useId();
  const codeId = useId();

  const auth = useAuth();
  const [mode, setMode] = useState<AuthModalMode>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [detectedGuestCount, setDetectedGuestCount] = useState(0);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      setMode(initialMode);
      setErrorMessage(null);
      setStatusMessage(null);
      if (!dialog.open) {
        dialog.showModal();
      }
      queueMicrotask(() => {
        emailInputRef.current?.focus();
      });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, initialMode]);

  useEffect(() => {
    if (!open || guestReviewCount !== undefined) {
      return;
    }
    let cancelled = false;
    void import('../db/repository').then(async (repo) => {
      const reviews = await repo.listGuestReviews();
      if (!cancelled) {
        setDetectedGuestCount(reviews.length);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, guestReviewCount]);

  useEffect(() => {
    if (cooldown <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const effectiveGuestCount = guestReviewCount ?? detectedGuestCount;
  const isSubmitting =
    auth.isLoggingIn || auth.isRegistering || auth.isResettingPassword;

  function handleDialogClose() {
    const dialog = dialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
    }
    if (openRef.current) {
      onClose();
    }
  }

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    const dialog = dialogRef.current;
    if (!dialog || event.target !== dialog) {
      return;
    }
    const rect = dialog.getBoundingClientRect();
    const hasBox = rect.width > 0 && rect.height > 0;
    const isSyntheticZero = event.clientX === 0 && event.clientY === 0;
    const insideBox =
      hasBox &&
      !isSyntheticZero &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!insideBox) {
      dialog.close();
    }
  }

  function switchMode(nextMode: AuthModalMode) {
    setMode(nextMode);
    setErrorMessage(null);
    setStatusMessage(null);
  }

  async function handleSendCode() {
    setErrorMessage(null);
    setStatusMessage(null);
    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setErrorMessage('请输入有效的邮箱地址');
      return;
    }

    try {
      const purpose = mode === 'reset' ? 'reset' : 'register';
      const result = await auth.sendCode({ email: trimmedEmail, purpose });
      setCooldown(result.cooldownSeconds || DEFAULT_COOLDOWN_SECONDS);
      setStatusMessage('验证码已发送，请查收邮箱（10 分钟内有效）');
    } catch (error) {
      if (isApiClientError(error) && error.retryAfter) {
        setCooldown(error.retryAfter);
      }
      setErrorMessage(
        error instanceof Error ? error.message : '验证码发送失败，请稍后重试',
      );
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    const trimmedEmail = email.trim();
    const trimmedCode = code.trim();

    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setErrorMessage('请输入有效的邮箱地址');
      return;
    }

    if (mode === 'login') {
      if (!password) {
        setErrorMessage('请输入密码');
        return;
      }
      try {
        const outcome = await auth.login({ email: trimmedEmail, password });
        if (outcome.user) {
          onSuccess?.(outcome.user);
        }
        dialogRef.current?.close();
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : '登录失败，请检查邮箱或密码',
        );
      }
      return;
    }

    if (password.length < 8) {
      setErrorMessage('密码长度至少为 8 位');
      return;
    }

    if (!CODE_PATTERN.test(trimmedCode)) {
      setErrorMessage('请输入 6 位数字验证码');
      return;
    }

    if (mode === 'register') {
      try {
        const outcome = await auth.register({
          email: trimmedEmail,
          password,
          code: trimmedCode,
        });
        if (outcome.user) {
          onSuccess?.(outcome.user);
        }
        dialogRef.current?.close();
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : '注册失败，请检查验证码',
        );
      }
      return;
    }

    try {
      await auth.resetPassword({
        email: trimmedEmail,
        code: trimmedCode,
        newPassword: password,
      });
      setCode('');
      setPassword('');
      setMode('login');
      setStatusMessage('密码已重置，请使用新密码登录');
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : '重置密码失败，请稍后重试',
      );
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog app-dialog--modal"
      aria-labelledby={titleId}
      onClose={handleDialogClose}
      onClick={handleBackdropClick}
      {...({ closedby: 'any' } as Record<string, unknown>)}
    >
      <div className="dialog-surface">
        <header className="dialog-header">
          <h1 id={titleId} className="dialog-title">
            {mode === 'login'
              ? '登录常识校本'
              : mode === 'register'
                ? '注册保存学习曲线'
                : '重置账号密码'}
          </h1>
          <button
            type="button"
            className="dialog-close"
            onClick={() => dialogRef.current?.close()}
            aria-label="关闭账号弹层"
          >
            关闭
          </button>
        </header>

        <div className="dialog-body">
          <div className="auth-mode-tabs" role="tablist" aria-label="账号操作模式">
            {(['login', 'register', 'reset'] as const).map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={mode === item}
                className={
                  mode === item
                    ? 'auth-mode-tab auth-mode-tab--active'
                    : 'auth-mode-tab'
                }
                onClick={() => switchMode(item)}
              >
                {MODE_LABELS[item]}
              </button>
            ))}
          </div>

          {effectiveGuestCount > 0 && mode !== 'reset' ? (
            <p className="auth-merge-note">
              完成后将自动合并本机 {effectiveGuestCount} 条游客复习记录至云端账号。
            </p>
          ) : null}

          <form className="auth-form" onSubmit={handleSubmit} noValidate>
            <div className="form-field">
              <label htmlFor={emailId} className="form-label">
                邮箱地址
              </label>
              <input
                ref={emailInputRef}
                id={emailId}
                type="email"
                inputMode="email"
                autoComplete="email"
                className="form-input"
                placeholder="name@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                autoFocus
              />
            </div>

            <div className="form-field">
              <label htmlFor={passwordId} className="form-label">
                {mode === 'reset' ? '新密码（至少 8 位）' : '密码'}
              </label>
              <input
                id={passwordId}
                type="password"
                autoComplete={
                  mode === 'login' ? 'current-password' : 'new-password'
                }
                className="form-input"
                placeholder={
                  mode === 'login' ? '请输入登录密码' : '请设置至少 8 位密码'
                }
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </div>

            {mode !== 'login' ? (
              <div className="form-field">
                <label htmlFor={codeId} className="form-label">
                  6 位邮箱验证码
                </label>
                <div className="form-code-row">
                  <input
                    id={codeId}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    className="form-input"
                    placeholder="输入 6 位数字"
                    value={code}
                    onChange={(event) =>
                      setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    required
                  />
                  <button
                    type="button"
                    className="form-code-button"
                    disabled={cooldown > 0 || auth.isSendingCode}
                    onClick={() => void handleSendCode()}
                  >
                    {auth.isSendingCode
                      ? '发送中…'
                      : cooldown > 0
                        ? `${cooldown}s 后重发`
                        : '获取验证码'}
                  </button>
                </div>
              </div>
            ) : null}

            {errorMessage ? (
              <p className="form-feedback form-feedback--error" role="alert">
                {errorMessage}
              </p>
            ) : null}

            {statusMessage ? (
              <p className="form-feedback form-feedback--ok" role="status">
                {statusMessage}
              </p>
            ) : null}

            <button
              type="submit"
              className="auth-submit-button"
              disabled={isSubmitting}
            >
              {isSubmitting
                ? '提交中…'
                : mode === 'login'
                  ? '立即登录'
                  : mode === 'register'
                    ? effectiveGuestCount > 0
                      ? `完成注册并合并 ${effectiveGuestCount} 条记录`
                      : '完成注册'
                    : '确认重置密码'}
            </button>
          </form>
        </div>
      </div>
    </dialog>
  );
}

export default AuthModal;
