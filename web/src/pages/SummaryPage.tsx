import {
  useEffect,
  useMemo,
  useState,
  type FormEvent,
} from 'react';
import { m, useReducedMotion } from 'motion/react';
import { useLocation, useNavigate } from 'react-router';
import { CheckCircleIcon, SparkleIcon } from '../components/Icons';
import { useAuth } from '../hooks/useAuth';
import { useStudyProgress } from '../hooks/useStudyProgress';
import { useSubPageHeader } from '../layouts/SubPageShell';
import { isApiClientError } from '../lib/api';
import '../styles/quiz.css';

const SESSION_SUMMARY_STORAGE_KEY = 'changshi:quiz-summary:v1';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_PATTERN = /^\d{6}$/;
const DEFAULT_COOLDOWN_SECONDS = 60;
const RING_RADIUS = 28;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export interface SummaryReviewSchedule {
  readonly todayCount: number;
  readonly shortTermCount: number;
  readonly longTermCount: number;
}

export interface QuizSessionSummary {
  readonly totalCount: number;
  readonly correctCount: number;
  readonly maxStreak: number;
  readonly elapsedMs: number;
  readonly bookId: string | null;
  readonly bookName: string | null;
  readonly mode: 'quiz' | 'mistakes' | 'recall';
  readonly completedAt: string;
  readonly reviewSchedule: SummaryReviewSchedule;
  readonly nextDueLabels: readonly string[];
}

function isValidSummary(value: unknown): value is QuizSessionSummary {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.totalCount === 'number' &&
    typeof obj.correctCount === 'number' &&
    typeof obj.maxStreak === 'number' &&
    typeof obj.elapsedMs === 'number' &&
    obj.reviewSchedule !== null &&
    typeof obj.reviewSchedule === 'object'
  );
}

function readStoredSummary(): QuizSessionSummary | null {
  try {
    const raw = sessionStorage.getItem(SESSION_SUMMARY_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    return isValidSummary(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

type MilestoneTone = 'perfect' | 'hot' | 'steady' | 'grow';

interface AccuracyMilestone {
  readonly minAccuracy: number;
  readonly label: string;
  readonly tone: MilestoneTone;
}

const DEFAULT_ACCURACY_MILESTONE: AccuracyMilestone = {
  minAccuracy: 0,
  label: '越错越牢',
  tone: 'grow',
};

const ACCURACY_MILESTONES: readonly AccuracyMilestone[] = [
  { minAccuracy: 100, label: '全对满分', tone: 'perfect' },
  { minAccuracy: 80, label: '状态火热', tone: 'hot' },
  { minAccuracy: 60, label: '稳步推进', tone: 'steady' },
  DEFAULT_ACCURACY_MILESTONE,
];

function getAccuracyMilestone(accuracyPercent: number): AccuracyMilestone {
  for (const item of ACCURACY_MILESTONES) {
    if (accuracyPercent >= item.minAccuracy) {
      return item;
    }
  }
  return DEFAULT_ACCURACY_MILESTONE;
}

function formatDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(1, Math.round(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) {
    return `${seconds}秒`;
  }
  return `${minutes}分${String(seconds).padStart(2, '0')}秒`;
}

export function SummaryPage() {
  const [headerSyncTick, setHeaderSyncTick] = useState(0);
  useEffect(() => {
    setHeaderSyncTick(1);
  }, []);
  useSubPageHeader({ hidden: true, backLabel: String(headerSyncTick) });

  const location = useLocation();
  const navigate = useNavigate();
  const prefersReducedMotion = useReducedMotion();
  const auth = useAuth();
  const { guestReviewCount } = useStudyProgress();

  const summary = useMemo<QuizSessionSummary>(() => {
    if (isValidSummary(location.state)) {
      return location.state;
    }
    const stored = readStoredSummary();
    if (stored) {
      return stored;
    }
    return {
      totalCount: 0,
      correctCount: 0,
      maxStreak: 0,
      elapsedMs: 0,
      bookId: null,
      bookName: null,
      mode: 'quiz',
      completedAt: new Date().toISOString(),
      reviewSchedule: {
        todayCount: 0,
        shortTermCount: 0,
        longTermCount: 0,
      },
      nextDueLabels: [],
    };
  }, [location.state]);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [mergedCount, setMergedCount] = useState<number | null>(null);

  useEffect(() => {
    if (cooldown <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  const accuracyRatio =
    summary.totalCount > 0
      ? Math.min(1, Math.max(0, summary.correctCount / summary.totalCount))
      : 0;
  const accuracyPercent = Math.round(accuracyRatio * 100);
  const milestone = getAccuracyMilestone(accuracyPercent);
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - accuracyRatio);
  const scoreMetrics = [
    {
      label: '答对题数',
      value: `${summary.correctCount}/${summary.totalCount}`,
    },
    {
      label: '最高连对',
      value: String(summary.maxStreak),
    },
    {
      label: '本组用时',
      value: summary.elapsedMs > 0 ? formatDuration(summary.elapsedMs) : '--',
    },
  ] as const;

  const scheduleTotal =
    summary.reviewSchedule.todayCount +
    summary.reviewSchedule.shortTermCount +
    summary.reviewSchedule.longTermCount;

  const mergeRecordCount =
    guestReviewCount > 0 ? guestReviewCount : summary.totalCount;

  const retryQuizPath = useMemo(() => {
    const params = new URLSearchParams();
    if (summary.bookId) {
      params.set('bookId', summary.bookId);
    }
    if (summary.mode && summary.mode !== 'quiz') {
      params.set('mode', summary.mode);
    }
    const query = params.toString();
    return query ? `/quiz?${query}` : '/quiz';
  }, [summary.bookId, summary.mode]);

  async function handleSendCode() {
    setErrorMessage(null);
    setStatusMessage(null);
    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setErrorMessage('请输入有效的邮箱地址');
      return;
    }
    try {
      const result = await auth.sendCode({
        email: trimmedEmail,
        purpose: 'register',
      });
      setCooldown(result.cooldownSeconds || DEFAULT_COOLDOWN_SECONDS);
      setStatusMessage('验证码已发送，请查收邮箱');
    } catch (error) {
      if (isApiClientError(error) && error.retryAfter) {
        setCooldown(error.retryAfter);
      }
      setErrorMessage(
        error instanceof Error ? error.message : '验证码发送失败，请稍后重试',
      );
    }
  }

  async function handleRegister(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    const trimmedEmail = email.trim();
    const trimmedCode = code.trim();

    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setErrorMessage('请输入有效的邮箱地址');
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

    try {
      const outcome = await auth.register({
        email: trimmedEmail,
        password,
        code: trimmedCode,
      });
      if (outcome.merged) {
        setMergedCount(outcome.merged.importedCount);
      }
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : '注册失败，请检查验证码',
      );
    }
  }

  return (
    <div className="summary-page">
      <header className="summary-header">
        <div className="summary-header__lead">
          <h1 className="summary-header__title">本组完成</h1>
          <span
            className={`summary-milestone summary-milestone--${milestone.tone}`}
          >
            <SparkleIcon size={12} className="summary-milestone__icon" />
            <span>{milestone.label}</span>
          </span>
        </div>
        <span className="summary-header__tag">
          {summary.bookName ?? `${summary.totalCount} 题结算`}
        </span>
      </header>

      <m.section
        className="summary-score-card"
        aria-label="本组成绩与复习排期"
        initial={
          prefersReducedMotion ? false : { opacity: 0, scale: 0.96, y: 8 }
        }
        animate={
          prefersReducedMotion ? undefined : { opacity: 1, scale: 1, y: 0 }
        }
        transition={
          prefersReducedMotion ? undefined : { duration: 0.22, ease: 'easeOut' }
        }
      >
        <div className="summary-score-top">
          <div
            className="summary-ring"
            role="img"
            aria-label={`正确率 ${accuracyPercent}%`}
          >
            <svg
              className="summary-ring__svg"
              width="68"
              height="68"
              viewBox="0 0 68 68"
              aria-hidden="true"
            >
              <circle
                className="summary-ring__track"
                cx="34"
                cy="34"
                r={RING_RADIUS}
              />
              <m.circle
                className="summary-ring__progress"
                cx="34"
                cy="34"
                r={RING_RADIUS}
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={strokeDashoffset}
                initial={
                  prefersReducedMotion
                    ? false
                    : { strokeDashoffset: RING_CIRCUMFERENCE }
                }
                animate={
                  prefersReducedMotion ? undefined : { strokeDashoffset }
                }
                transition={
                  prefersReducedMotion
                    ? undefined
                    : { duration: 0.52, ease: 'easeOut' }
                }
              />
            </svg>
            <span className="summary-ring__label">{accuracyPercent}%</span>
          </div>

          <div className="summary-metrics">
            {scoreMetrics.map((metric, idx) => (
              <m.div
                key={metric.label}
                className="summary-metric"
                initial={
                  prefersReducedMotion ? false : { opacity: 0, scale: 0.92 }
                }
                animate={
                  prefersReducedMotion ? undefined : { opacity: 1, scale: 1 }
                }
                transition={
                  prefersReducedMotion
                    ? undefined
                    : { duration: 0.18, delay: 0.05 + idx * 0.04, ease: 'easeOut' }
                }
              >
                <span className="summary-metric__value">{metric.value}</span>
                <span className="summary-metric__label">{metric.label}</span>
              </m.div>
            ))}
          </div>
        </div>

        <div className="summary-schedule" aria-label="FSRS 下次复习排期">
          <div className="summary-schedule__head">
            <span>FSRS 下次复习排期</span>
            <span>共 {scheduleTotal} 题已排期</span>
          </div>
          <div className="summary-schedule__bar">
            {summary.reviewSchedule.todayCount > 0 ? (
              <div
                className="summary-schedule__seg--today"
                style={{ flex: summary.reviewSchedule.todayCount }}
              />
            ) : null}
            {summary.reviewSchedule.shortTermCount > 0 ? (
              <div
                className="summary-schedule__seg--short"
                style={{ flex: summary.reviewSchedule.shortTermCount }}
              />
            ) : null}
            {summary.reviewSchedule.longTermCount > 0 ? (
              <div
                className="summary-schedule__seg--long"
                style={{ flex: summary.reviewSchedule.longTermCount }}
              />
            ) : null}
          </div>
          <div className="summary-schedule__legend">
            <span>
              <i className="summary-schedule__dot summary-schedule__dot--today" />
              今日重练 {summary.reviewSchedule.todayCount}
            </span>
            <span>
              <i className="summary-schedule__dot summary-schedule__dot--short" />
              1-3 天 {summary.reviewSchedule.shortTermCount}
            </span>
            <span>
              <i className="summary-schedule__dot summary-schedule__dot--long" />
              4 天以上 {summary.reviewSchedule.longTermCount}
            </span>
          </div>
        </div>
      </m.section>

      {auth.isAuthenticated ? (
        <section
          className="summary-synced-strip"
          role="status"
          aria-label="云端同步状态"
        >
          <span className="summary-synced-strip__lead">
            <CheckCircleIcon size={16} className="summary-synced-strip__icon" />
            <span>已同步至云端账号 · 换设备进度不丢</span>
          </span>
          {mergedCount !== null && mergedCount > 0 ? (
            <span className="summary-synced-strip__meta">
              已合并 {mergedCount} 条
            </span>
          ) : auth.user?.maskedEmail ? (
            <span className="summary-synced-strip__meta">
              {auth.user.maskedEmail}
            </span>
          ) : null}
        </section>
      ) : (
        <section
          className="summary-register-card"
          aria-label="保存学习曲线注册表单"
        >
          <div className="summary-register-card__head">
            <h2 className="summary-register-card__title">
              保存学习曲线，防清缓存丢失
            </h2>
            <p className="summary-register-card__sub">
              邮箱注册即可合并本机复习记录，手机电脑同步进度。
            </p>
          </div>

          <form
            className="summary-register-form"
            onSubmit={handleRegister}
            noValidate
          >
            <div className="summary-field">
              <label htmlFor="summary-email" className="summary-field__label">
                邮箱地址
              </label>
              <input
                id="summary-email"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="username"
                spellCheck={false}
                enterKeyHint="next"
                className="summary-input"
                placeholder="name@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </div>

            <div className="summary-field">
              <label
                htmlFor="summary-password"
                className="summary-field__label"
              >
                密码（至少 8 位）
              </label>
              <div className="summary-password-wrap">
                <input
                  id="summary-password"
                  name="new-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  enterKeyHint="next"
                  className="summary-input"
                  placeholder="设置至少 8 位登录密码"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
                <button
                  type="button"
                  className="summary-password-toggle"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? '隐藏' : '显示'}
                </button>
              </div>
            </div>

            <div className="summary-field">
              <label htmlFor="summary-code" className="summary-field__label">
                6 位邮箱验证码
              </label>
              <div className="summary-code-row">
                <input
                  id="summary-code"
                  name="one-time-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  enterKeyHint="done"
                  maxLength={6}
                  className="summary-input"
                  placeholder="输入 6 位数字验证码"
                  value={code}
                  onChange={(event) =>
                    setCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                  required
                />
                <button
                  type="button"
                  className="summary-code-btn"
                  disabled={cooldown > 0 || auth.isSendingCode}
                  onClick={() => void handleSendCode()}
                >
                  {auth.isSendingCode
                    ? '发送中…'
                    : cooldown > 0
                      ? `${cooldown}s 后重发`
                      : '发送验证码'}
                </button>
              </div>
            </div>

            {errorMessage ? (
              <p
                className="summary-feedback summary-feedback--error"
                role="alert"
              >
                {errorMessage}
              </p>
            ) : null}

            {statusMessage ? (
              <p
                className="summary-feedback summary-feedback--ok"
                role="status"
              >
                {statusMessage}
              </p>
            ) : null}

            <button
              type="submit"
              className="summary-submit-btn"
              disabled={auth.isRegistering}
            >
              {auth.isRegistering
                ? '正在注册并合并…'
                : mergeRecordCount > 0
                  ? `完成注册并合并 ${mergeRecordCount} 条记录`
                  : '完成注册并保存进度'}
            </button>
          </form>
        </section>
      )}

      <div className="summary-actions">
        <button
          type="button"
          className="summary-action-btn"
          onClick={() => void navigate('/')}
        >
          {auth.isAuthenticated ? '回首页' : '暂不注册，回首页'}
        </button>
        <button
          type="button"
          className="summary-action-btn summary-action-btn--primary"
          onClick={() => void navigate(retryQuizPath)}
        >
          再来一组
        </button>
      </div>
    </div>
  );
}

export default SummaryPage;
