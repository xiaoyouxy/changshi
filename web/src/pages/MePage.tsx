import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link } from 'react-router';
import { FlameIcon, ShieldCheckIcon, TargetIcon } from '../components/Icons';
import type { ColorScheme, FontSize } from '../db/dexie';
import { useAuth } from '../hooks/useAuth';
import { usePreferences } from '../hooks/usePreferences';
import { useStudyProgress } from '../hooks/useStudyProgress';
import { useOverlays } from '../layouts/TabShell';
import {
  MAX_DAILY_NEW_LIMIT,
  MIN_DAILY_NEW_LIMIT,
} from '../lib/preferences';
import '../styles/tabs.css';

const DAILY_LIMIT_STEP = 5;

const FONT_SIZE_OPTIONS: ReadonlyArray<{
  readonly value: FontSize;
  readonly label: string;
}> = [
  { value: 'normal', label: '标准' },
  { value: 'large', label: '大字' },
];

const COLOR_SCHEME_OPTIONS: ReadonlyArray<{
  readonly value: ColorScheme;
  readonly label: string;
}> = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

function formatDayLabel(dayKey: string, isLast: boolean): string {
  if (isLast) {
    return '今日';
  }
  const parts = dayKey.split('-');
  if (parts.length === 3) {
    return `${parts[1]}/${parts[2]}`;
  }
  return dayKey;
}

interface PwaGuideDialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

function PwaGuideDialog({ open, onClose }: PwaGuideDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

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

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog app-dialog--sheet"
      aria-labelledby={titleId}
      onClose={handleDialogClose}
      onClick={handleBackdropClick}
      {...({ closedby: 'any' } as Record<string, unknown>)}
    >
      <div className="dialog-surface">
        <header className="dialog-header">
          <div>
            <h1 id={titleId} className="dialog-title">
              添加到主屏幕
            </h1>
            <p className="dialog-subtitle">
              像原生 App 一样一键打开，通勤离线也能刷题
            </p>
          </div>
          <button
            type="button"
            className="dialog-close"
            onClick={() => dialogRef.current?.close()}
            aria-label="关闭添加到主屏幕指引"
          >
            关闭
          </button>
        </header>
        <div className="dialog-body">
          <ol className="pwa-steps">
            <li className="pwa-step-card">
              <h2>iPhone / iPad（Safari 浏览器）</h2>
              <p>
                点击浏览器底部中间的「分享」按钮，向下滑动并选择「添加到主屏幕」，再点右上角「添加」即可。
              </p>
            </li>
            <li className="pwa-step-card">
              <h2>Android（Chrome / 系统浏览器）</h2>
              <p>
                点击右上角菜单按钮，选择「安装应用」或「添加到主屏幕」，按提示确认即可生成桌面图标。
              </p>
            </li>
            <li className="pwa-step-card">
              <h2>微信内置浏览器</h2>
              <p>
                先点击右上角「…」，选择「在默认浏览器中打开」，再按上述步骤添加到主屏幕，可避免缓存被清理。
              </p>
            </li>
          </ol>
        </div>
      </div>
    </dialog>
  );
}

export function MePage() {
  const auth = useAuth();
  const {
    progress,
    guestReviewCount,
    pendingReviewCount,
    clearGuestProgress,
  } = useStudyProgress();
  const { preferences, setDailyNewLimit, setFontSize, setColorScheme } =
    usePreferences();
  const { openAuth } = useOverlays();

  const [pwaGuideOpen, setPwaGuideOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  const accuracyPct = Math.round(progress.accuracy * 100);

  const { weekTotal, maxDailyTotal } = useMemo(() => {
    let sum = 0;
    let maxVal = 0;
    for (const day of progress.dailyCounts) {
      sum += day.total;
      if (day.total > maxVal) {
        maxVal = day.total;
      }
    }
    return { weekTotal: sum, maxDailyTotal: Math.max(1, maxVal) };
  }, [progress.dailyCounts]);

  function handleStepLimit(delta: number) {
    const next = Math.min(
      MAX_DAILY_NEW_LIMIT,
      Math.max(MIN_DAILY_NEW_LIMIT, preferences.dailyNewLimit + delta),
    );
    if (next !== preferences.dailyNewLimit) {
      void setDailyNewLimit(next);
    }
  }

  async function handleConfirmClearGuest() {
    if (isClearing) {
      return;
    }
    setIsClearing(true);
    try {
      await clearGuestProgress();
      setConfirmClear(false);
    } finally {
      setIsClearing(false);
    }
  }

  return (
    <>
      <header className="topbar topbar--tab">
        <h1>我的</h1>
        {pendingReviewCount > 0 ? (
          <span className="status-pill status-pill--warn">
            待同步 {pendingReviewCount} 条
          </span>
        ) : null}
      </header>

      <main className="page-main page-main--tab">
        <section className="me-card" aria-label="账号状态">
          <div className="me-account-row">
            {auth.isAuthenticated && auth.user ? (
              <>
                <div className="me-account-info">
                  <h2 className="me-account-title">{auth.user.maskedEmail}</h2>
                  <p className="me-account-sub">已登录 · 云端进度实时同步</p>
                </div>
                <div className="me-account-actions">
                  <button
                    type="button"
                    className="me-btn"
                    onClick={() => void auth.logout()}
                    disabled={auth.isLoggingOut}
                  >
                    {auth.isLoggingOut ? '退出中…' : '退出登录'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="me-account-info">
                  <h2 className="me-account-title">游客模式</h2>
                  <p className="me-account-sub">
                    {guestReviewCount > 0
                      ? `本机已存 ${guestReviewCount} 条记录，登录后自动合并`
                      : '登录后同步学习曲线，防微信清缓存丢失'}
                  </p>
                </div>
                <div className="me-account-actions">
                  <button
                    type="button"
                    className="me-btn"
                    onClick={() =>
                      openAuth({ mode: 'login', guestReviewCount })
                    }
                  >
                    登录
                  </button>
                  <button
                    type="button"
                    className="me-btn me-btn--primary"
                    onClick={() =>
                      openAuth({ mode: 'register', guestReviewCount })
                    }
                  >
                    注册
                  </button>
                </div>
              </>
            )}
          </div>
        </section>

        {auth.isEntitled ? (
          <section className="entitlement-bar" aria-label="买断权益状态">
            <span>已买断第一期全库 · 永久有效</span>
            <span className="entitlement-bar__badge">全册已解锁</span>
          </section>
        ) : (
          <section className="entitlement-card" aria-label="29 元永久买断权益">
            <div className="entitlement-card__text">
              <h2 className="entitlement-card__title">29 元永久买断第一期全库</h2>
              <p className="entitlement-card__sub">
                解锁全部 4 册付费题库与 2027 法条修订更新
              </p>
            </div>
            <Link to="/unlock" className="entitlement-card__cta">
              去解锁
            </Link>
          </section>
        )}

        <section className="stats-strip" aria-label="核心学习统计">
          <div className="stat-tile">
            <span
              className="stat-tile__icon stat-tile__icon--streak"
              aria-hidden="true"
            >
              <FlameIcon size={16} />
            </span>
            <span className="stat-tile__value">
              {progress.streakDays}
              <span className="stat-tile__unit">天</span>
            </span>
            <span className="stat-tile__label">连续打卡</span>
          </div>
          <div className="stat-tile">
            <span
              className="stat-tile__icon stat-tile__icon--accent"
              aria-hidden="true"
            >
              <ShieldCheckIcon size={16} />
            </span>
            <span className="stat-tile__value">
              {progress.masteredCount}
              <span className="stat-tile__unit">题</span>
            </span>
            <span className="stat-tile__label">已掌握</span>
          </div>
          <div className="stat-tile">
            <span
              className="stat-tile__icon stat-tile__icon--info"
              aria-hidden="true"
            >
              <TargetIcon size={16} />
            </span>
            <span className="stat-tile__value">{accuracyPct}%</span>
            <span className="stat-tile__label">正确率</span>
          </div>
        </section>

        <section className="me-card" aria-label="最近 7 天作答柱图">
          <div className="week-chart__head">
            <h2 className="week-chart__title">最近 7 天作答</h2>
            <span className="week-chart__total">近 7 日共 {weekTotal} 题</span>
          </div>
          <ol className="week-chart__bars" aria-label="最近 7 天每日作答数量">
            {progress.dailyCounts.map((day, idx) => {
              const isToday = idx === progress.dailyCounts.length - 1;
              const barPct =
                day.total > 0
                  ? Math.max(12, Math.round((day.total / maxDailyTotal) * 100))
                  : 0;
              return (
                <li
                  key={day.dayKey}
                  className="week-chart__col"
                  aria-label={`${day.dayKey} 作答 ${day.total} 题，答对 ${day.correct} 题`}
                >
                  <span
                    className={`week-chart__count${isToday && day.total > 0 ? ' week-chart__count--today' : ''}`}
                  >
                    {day.total > 0 ? day.total : ''}
                  </span>
                  <div className="week-chart__track" aria-hidden="true">
                    <div
                      className={`week-chart__fill${isToday ? ' week-chart__fill--today' : ''}${day.total <= 0 ? ' week-chart__fill--empty' : ''}`}
                      style={{ height: `${barPct}%` }}
                    />
                  </div>
                  <span
                    className={`week-chart__day${isToday ? ' week-chart__day--today' : ''}`}
                  >
                    {formatDayLabel(day.dayKey, isToday)}
                  </span>
                </li>
              );
            })}
          </ol>
        </section>

        <section className="me-card settings-card" aria-label="学习与阅读设置">
          <div className="setting-row">
            <div className="setting-row__label">
              <span className="setting-row__title">每日新题上限</span>
              <span className="setting-row__hint">
                可调范围 {MIN_DAILY_NEW_LIMIT}-{MAX_DAILY_NEW_LIMIT} 题
              </span>
            </div>
            <div className="stepper" role="group" aria-label="每日新题上限调节">
              <button
                type="button"
                className="stepper__btn"
                onClick={() => handleStepLimit(-DAILY_LIMIT_STEP)}
                disabled={preferences.dailyNewLimit <= MIN_DAILY_NEW_LIMIT}
                aria-label="减少每日新题上限"
              >
                -
              </button>
              <span className="stepper__val" aria-live="polite">
                {preferences.dailyNewLimit} 题
              </span>
              <button
                type="button"
                className="stepper__btn"
                onClick={() => handleStepLimit(DAILY_LIMIT_STEP)}
                disabled={preferences.dailyNewLimit >= MAX_DAILY_NEW_LIMIT}
                aria-label="增加每日新题上限"
              >
                +
              </button>
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-row__label">
              <span className="setting-row__title">Aa 阅读字号</span>
            </div>
            <div className="segmented" role="radiogroup" aria-label="阅读字号">
              {FONT_SIZE_OPTIONS.map((opt) => {
                const active = preferences.fontSize === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`segmented__btn${active ? ' segmented__btn--active' : ''}`}
                    onClick={() => void setFontSize(opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="setting-row">
            <div className="setting-row__label">
              <span className="setting-row__title">外观主题</span>
            </div>
            <div className="segmented" role="radiogroup" aria-label="外观主题">
              {COLOR_SCHEME_OPTIONS.map((opt) => {
                const active = preferences.colorScheme === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`segmented__btn${active ? ' segmented__btn--active' : ''}`}
                    onClick={() => void setColorScheme(opt.value)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        <section className="utility-row" aria-label="常用工具">
          {confirmClear && !auth.isAuthenticated ? (
            <div className="utility-confirm" role="alert">
              <span className="utility-confirm__text">
                确认清空本机游客复习记录？
              </span>
              <div className="utility-confirm__actions">
                <button
                  type="button"
                  className="utility-confirm__btn"
                  onClick={() => setConfirmClear(false)}
                  disabled={isClearing}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="utility-confirm__btn utility-confirm__btn--danger"
                  onClick={() => void handleConfirmClearGuest()}
                  disabled={isClearing}
                >
                  {isClearing ? '清空中…' : '确认清空'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="utility-btn"
                onClick={() => setPwaGuideOpen(true)}
              >
                添加到主屏幕
              </button>
              {!auth.isAuthenticated ? (
                <button
                  type="button"
                  className="utility-btn utility-btn--danger"
                  onClick={() => setConfirmClear(true)}
                >
                  清空游客数据
                </button>
              ) : null}
            </>
          )}
        </section>
      </main>

      <PwaGuideDialog
        open={pwaGuideOpen}
        onClose={() => setPwaGuideOpen(false)}
      />
    </>
  );
}

export default MePage;
