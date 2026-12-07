import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  ACTIVATION_CODE_ALPHABET,
  ACTIVATION_CODE_LENGTH,
  formatActivationCode,
  isValidActivationCode,
  normalizeActivationCode,
} from '@changshi/shared/codes';
import { ShieldCheckIcon, SparkleIcon } from '../components/Icons';
import { useAuth } from '../hooks/useAuth';
import {
  useBooks,
  useRedeemActivationCode,
  useUnlockConfig,
} from '../hooks/useBooks';
import { useSubPageHeader } from '../layouts/SubPageShell';
import { useOverlays } from '../layouts/TabShell';
import '../styles/skim-unlock.css';

const DEFAULT_PRICE_CNY = 29;
const DEFAULT_STORE_NAME = '常识校本官方店';
const DEFAULT_STORE_KEYWORD = '小红书搜「常识校本」拍29元激活码';
const EXCLUDED_CODE_CHAR_REGEX = /[0O1IL]/;
const ALLOWED_CODE_CHAR_SET = new Set(ACTIVATION_CODE_ALPHABET.split(''));

function legacyCopyText(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) {
    return false;
  }
  const previousFocus =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.setAttribute('aria-hidden', 'true');
  field.style.cssText =
    'position:fixed;inset-block-start:0;inset-inline-start:0;opacity:0;pointer-events:none;';
  document.body.append(field);
  field.focus();
  field.select();
  if (typeof field.setSelectionRange === 'function') {
    field.setSelectionRange(0, text.length);
  }
  try {
    return typeof document.execCommand === 'function'
      ? document.execCommand('copy')
      : false;
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return legacyCopyText(text);
    }
  }
  return legacyCopyText(text);
}

function sanitizeCodeInput(raw: string): {
  readonly formatted: string;
  readonly normalized: string;
  readonly hasExcludedChar: boolean;
  readonly hasInvalidChar: boolean;
} {
  const upperNoSep = normalizeActivationCode(raw);
  const hasExcludedChar = EXCLUDED_CODE_CHAR_REGEX.test(upperNoSep);
  let hasInvalidChar = false;
  const validChars: string[] = [];

  for (const ch of upperNoSep) {
    if (ALLOWED_CODE_CHAR_SET.has(ch)) {
      if (validChars.length < ACTIVATION_CODE_LENGTH) {
        validChars.push(ch);
      }
    } else if (!EXCLUDED_CODE_CHAR_REGEX.test(ch)) {
      hasInvalidChar = true;
    }
  }

  const normalized = validChars.join('');
  return {
    formatted: formatActivationCode(normalized),
    normalized,
    hasExcludedChar,
    hasInvalidChar,
  };
}

export function UnlockPage() {
  const [searchParams] = useSearchParams();
  const fromTrial = searchParams.get('from') === 'trial';
  const bookIdParam = searchParams.get('bookId')?.trim() || undefined;

  const { user, isAuthenticated, isEntitled } = useAuth();
  const { books } = useBooks();
  const { config: unlockConfig } = useUnlockConfig();
  const redeemMutation = useRedeemActivationCode();
  const { openAuth, openRevisionSamples } = useOverlays();

  const [codeValue, setCodeValue] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [justRedeemed, setJustRedeemed] = useState(false);

  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>(
    'idle',
  );
  const [copyAnnouncement, setCopyAnnouncement] = useState('');
  const lastAnnouncementRef = useRef('');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const codeInputRef = useRef<HTMLInputElement | null>(null);

  const codeInputId = useId();
  const codeFeedbackId = useId();
  const comparisonCaptionId = useId();

  useSubPageHeader({ title: '29 元买断解锁' });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const priceCny = unlockConfig?.priceCny ?? DEFAULT_PRICE_CNY;
  const storeName = unlockConfig?.storeName ?? DEFAULT_STORE_NAME;
  const storeKeyword = unlockConfig?.storeKeyword ?? DEFAULT_STORE_KEYWORD;
  const unlocked =
    isEntitled || Boolean(unlockConfig?.entitled) || justRedeemed;

  const trialBookName = useMemo(() => {
    if (!bookIdParam) {
      return null;
    }
    return books.find((book) => book.id === bookIdParam)?.name ?? null;
  }, [bookIdParam, books]);

  const handleCopyKeyword = useCallback(async () => {
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    const ok = await copyTextToClipboard(storeKeyword);
    setCopyState(ok ? 'copied' : 'failed');
    let nextMessage = ok
      ? '已复制口令，打开小红书粘贴搜索即可'
      : '自动复制失败，请长按上方口令手动复制';
    if (nextMessage === lastAnnouncementRef.current) {
      nextMessage = `${nextMessage}\u00A0`;
    }
    lastAnnouncementRef.current = nextMessage;
    setCopyAnnouncement(nextMessage);

    copyTimerRef.current = setTimeout(() => {
      setCopyState('idle');
      setCopyAnnouncement('');
      copyTimerRef.current = null;
    }, 2400);
  }, [storeKeyword]);

  const handleCodeChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const sanitized = sanitizeCodeInput(event.target.value);
      setCodeValue(sanitized.formatted);
      setSubmitError(null);

      if (sanitized.hasExcludedChar) {
        setValidationError('激活码不含易混字符 0/O/1/I/L，请核对后输入');
      } else if (sanitized.hasInvalidChar) {
        setValidationError('仅支持大写字母与数字（不含 0/O/1/I/L）');
      } else {
        setValidationError(null);
      }
    },
    [],
  );

  const handleRedeemSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setSubmitError(null);

      const normalized = normalizeActivationCode(codeValue);
      if (normalized.length < ACTIVATION_CODE_LENGTH) {
        setValidationError(
          `请输入完整的 16 位激活码（当前已输入 ${normalized.length} 位）`,
        );
        codeInputRef.current?.focus();
        return;
      }
      if (!isValidActivationCode(normalized)) {
        setValidationError('激活码格式不正确，不含 0/O/1/I/L');
        codeInputRef.current?.focus();
        return;
      }

      setValidationError(null);
      try {
        await redeemMutation.mutateAsync({ code: normalized });
        setJustRedeemed(true);
        setCodeValue('');
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : '兑换失败，请核对激活码后重试';
        setSubmitError(message);
        codeInputRef.current?.focus();
      }
    },
    [codeValue, redeemMutation],
  );

  const activeError = validationError ?? submitError;
  const hasError = Boolean(activeError);

  return (
    <div className="unlock-page">
      {fromTrial && !unlocked ? (
        <div className="unlock-trial-strip" role="status">
          <span className="unlock-trial-strip__dot" aria-hidden="true" />
          <span>
            {trialBookName
              ? `试做 10 题已完成 · 解锁全库继续刷「${trialBookName}」`
              : '试做 10 题已完成 · 解锁全库继续刷题'}
          </span>
        </div>
      ) : null}

      <section className="unlock-card unlock-card--hero" aria-label="29 元永久买断权益对比">
        <div className="unlock-hero__head">
          <div className="unlock-price">
            <span className="unlock-price__amount">
              <span className="unlock-price__sparkle" aria-hidden="true">
                <SparkleIcon size={18} />
              </span>
              <span>¥{priceCny}</span>
            </span>
            <span className="unlock-price__label">永久买断</span>
            <span className="unlock-price__sub">一次解锁全库</span>
          </div>
          <button
            type="button"
            className="unlock-samples-btn"
            onClick={openRevisionSamples}
          >
            看 3 条修订样本
          </button>
        </div>

        <div
          className="unlock-table-wrap"
          tabIndex={0}
          role="region"
          aria-labelledby={comparisonCaptionId}
        >
          <table className="unlock-table">
            <caption id={comparisonCaptionId} className="sr-only">
              免费体验与 ¥{priceCny} 永久买断权益对比
            </caption>
            <thead>
              <tr>
                <th scope="col">权益</th>
                <th scope="col">免费体验</th>
                <th scope="col">¥{priceCny} 永久买断</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">题库范围</th>
                <td>体验池 + 试做10题</td>
                <td className="unlock-table__pro">全 5 册永久解锁</td>
              </tr>
              <tr>
                <th scope="row">红绿修订</th>
                <td>体验池现行依据</td>
                <td className="unlock-table__pro">全库同步勘误更新</td>
              </tr>
              <tr>
                <th scope="row">复习同步</th>
                <td>完整 FSRS 调度</td>
                <td className="unlock-table__pro">跨设备永久有效</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="unlock-card" aria-label="小红书自动发货指引">
        <div className="unlock-section-head">
          <h2 className="unlock-section-title">小红书 24h 自动发货</h2>
          <span className="unlock-section-badge">拍下秒发码</span>
        </div>

        <ol className="unlock-steps">
          <li>
            <span className="unlock-steps__num" aria-hidden="true">
              1
            </span>
            <span>
              复制下方口令，打开小红书搜 <strong>{storeName}</strong>
            </span>
          </li>
          <li>
            <span className="unlock-steps__num" aria-hidden="true">
              2
            </span>
            <span>
              拍下 {priceCny} 元永久激活码，自动收码后回本页输入兑换
            </span>
          </li>
        </ol>

        <div className="unlock-copy-row">
          <code className="unlock-copy-row__code">{storeKeyword}</code>
          <button
            type="button"
            className="unlock-copy-btn"
            data-copied={copyState === 'copied' ? 'true' : undefined}
            data-failed={copyState === 'failed' ? 'true' : undefined}
            onClick={() => void handleCopyKeyword()}
          >
            {copyState === 'copied' ? '已复制' : '复制口令'}
          </button>
        </div>

        <p
          role="status"
          className={[
            'unlock-copy-status',
            copyAnnouncement ? 'unlock-copy-status--visible' : '',
            copyState === 'failed' ? 'unlock-copy-status--error' : '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {copyAnnouncement}
        </p>
      </section>

      {unlocked ? (
        <section
          className="unlock-card unlock-card--unlocked"
          aria-label="已永久解锁"
        >
          <div className="unlock-section-head">
            <h2 className="unlock-section-title unlock-section-title--with-icon">
              <ShieldCheckIcon size={18} className="unlock-unlocked-icon" />
              <span>已永久解锁全库题册</span>
            </h2>
            <span className="status-pill status-pill--ok">永久生效</span>
          </div>
          <p className="unlock-unlocked-desc">
            全部 5 册常识题库及后续法条修订更新已绑定至
            {user?.maskedEmail ? ` ${user.maskedEmail}` : '当前账号'}，可随时畅刷。
          </p>
          <Link to="/" className="unlock-submit-btn">
            返回首页刷题
          </Link>
        </section>
      ) : !isAuthenticated ? (
        <section className="unlock-card" aria-label="登录绑定激活码">
          <h2 className="unlock-section-title">兑换 16 位激活码</h2>
          <p className="unlock-guest-note">
            买断权益永久绑定账号并跨设备同步，请先登录或注册后再输入激活码。
          </p>
          <button
            type="button"
            className="unlock-submit-btn"
            onClick={() => openAuth({ mode: 'login' })}
          >
            去登录 / 注册以绑定激活码
          </button>
        </section>
      ) : (
        <section className="unlock-card" aria-label="输入激活码兑换">
          <div className="unlock-section-head">
            <h2 className="unlock-section-title">兑换 16 位激活码</h2>
            {user?.maskedEmail ? (
              <span className="unlock-account-hint">{user.maskedEmail}</span>
            ) : null}
          </div>

          <form
            className="unlock-redeem-form"
            noValidate
            onSubmit={(event) => void handleRedeemSubmit(event)}
          >
            <label htmlFor={codeInputId} className="sr-only">
              16 位激活码
            </label>
            <input
              ref={codeInputRef}
              id={codeInputId}
              type="text"
              inputMode="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              className="unlock-code-input"
              placeholder="XXXX-XXXX-XXXX-XXXX"
              value={codeValue}
              aria-invalid={hasError ? 'true' : 'false'}
              aria-describedby={codeFeedbackId}
              onChange={handleCodeChange}
            />
            <p
              id={codeFeedbackId}
              role={hasError ? 'alert' : undefined}
              className={
                hasError
                  ? 'unlock-code-note unlock-code-note--error'
                  : 'unlock-code-note'
              }
            >
              {activeError ?? '不含 0/O/1/I/L，输入自动按 4 位分段'}
            </p>
            <button
              type="submit"
              className="unlock-submit-btn"
              disabled={redeemMutation.isPending}
            >
              {redeemMutation.isPending ? '兑换中…' : '立即兑换并解锁'}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}

export default UnlockPage;
