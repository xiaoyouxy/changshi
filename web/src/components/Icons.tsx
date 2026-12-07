import type { ReactElement } from 'react';

export interface IconProps {
  readonly className?: string;
  readonly size?: number;
}

export type IconComponent = (props: IconProps) => ReactElement;

export type EmblemTone = 'accent' | 'rev' | 'streak' | 'info';

export type BookEmblemTone = 'accent' | 'rev' | 'streak';

export type PracticeModeId = 'quiz' | 'skim' | 'mistakes' | 'recall';

function svgProps({ className, size = 20 }: IconProps) {
  return {
    className,
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
    focusable: false,
  };
}

function HomeIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M3 10.5L12 3l9 7.5" />
      <path d="M5.5 9.5V20a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.5" />
      <path d="M9.5 21v-6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v6" />
    </svg>
  );
}

function PracticeIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="M8.5 12.2l2.3 2.3 4.8-5" />
    </svg>
  );
}

function MeIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <circle cx="12" cy="8" r="3.75" />
      <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
    </svg>
  );
}

export function FlameIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M12 2.75c.5 3.2-2.2 4.8-2.2 7.5 0 1.3.9 2.3 2.2 2.3 1.7 0 2.5-1.5 2.5-3.2 2.4 1.7 3.7 4 3.7 6.5a6.2 6.2 0 1 1-12.4 0c0-3.4 2.4-6.2 6.2-13.1Z" />
    </svg>
  );
}

export function SearchIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5L20.5 20.5" />
    </svg>
  );
}

export function CheckCircleIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M8.5 12.2l2.3 2.3 4.8-5" />
    </svg>
  );
}

export function XCircleIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6" />
    </svg>
  );
}

export function CloseIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function SparkleIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
      <path d="M18.5 16.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" />
    </svg>
  );
}

export function ShieldCheckIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M12 3l7 3v5.5c0 4.6-3 8.1-7 9.5-4-1.4-7-4.9-7-9.5V6l7-3Z" />
      <path d="M9 12.2l2 2 4.2-4.2" />
    </svg>
  );
}

export function TargetIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function ArrowLeftIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </svg>
  );
}

function ScaleIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M12 4v16M7 20h10M5 7h14" />
      <path d="M6 7l-2.5 5.5a3 3 0 0 0 5 0L6 7Z" />
      <path d="M18 7l-2.5 5.5a3 3 0 0 0 5 0L18 7Z" />
    </svg>
  );
}

function LandmarkIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M3 10h18M4 20h16M12 3l8 5H4l8-5ZM6 10v10M10 10v10M14 10v10M18 10v10" />
    </svg>
  );
}

function BookIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5Z" />
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
    </svg>
  );
}

function CompassIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M15.2 8.8l-1.9 4.5-4.5 1.9 1.9-4.5 4.5-1.9Z" />
    </svg>
  );
}

function EyeIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
      <circle cx="12" cy="12" r="2.75" />
    </svg>
  );
}

function LayersIcon(props: IconProps): ReactElement {
  return (
    <svg {...svgProps(props)}>
      <path d="M12 4l8.5 4.5L12 13 3.5 8.5 12 4Z" />
      <path d="M3.5 12.5L12 17l8.5-4.5" />
      <path d="M3.5 16.5L12 21l8.5-4.5" />
    </svg>
  );
}

const ICON_BY_NAME = {
  home: HomeIcon,
  practice: PracticeIcon,
  me: MeIcon,
  flame: FlameIcon,
  search: SearchIcon,
  checkCircle: CheckCircleIcon,
  xCircle: XCircleIcon,
  close: CloseIcon,
  sparkle: SparkleIcon,
  shieldCheck: ShieldCheckIcon,
  target: TargetIcon,
  arrowLeft: ArrowLeftIcon,
  scale: ScaleIcon,
  landmark: LandmarkIcon,
  book: BookIcon,
  compass: CompassIcon,
  eye: EyeIcon,
  layers: LayersIcon,
} as const satisfies Record<string, IconComponent>;

export type IconName = keyof typeof ICON_BY_NAME;

export const TAB_ICON_BY_PATH: Readonly<Record<string, IconComponent>> = {
  '/': HomeIcon,
  '/practice': PracticeIcon,
  '/me': MeIcon,
};

export interface BookEmblemMeta {
  readonly tone: BookEmblemTone;
  readonly icon: IconName;
}

export const BOOK_EMBLEM_META: Readonly<Record<string, BookEmblemMeta>> = {
  '01-trial': { tone: 'accent', icon: 'sparkle' },
  '02-law': { tone: 'rev', icon: 'scale' },
  '03-politics-economy': { tone: 'streak', icon: 'landmark' },
  '04-history-culture': { tone: 'accent', icon: 'book' },
  '05-geo-tech': { tone: 'streak', icon: 'compass' },
};

const DEFAULT_BOOK_EMBLEM: BookEmblemMeta = {
  tone: 'accent',
  icon: 'sparkle',
};

const BOOK_EMBLEM_FALLBACK: readonly BookEmblemMeta[] = [
  DEFAULT_BOOK_EMBLEM,
  { tone: 'rev', icon: 'scale' },
  { tone: 'streak', icon: 'landmark' },
  { tone: 'accent', icon: 'book' },
  { tone: 'streak', icon: 'compass' },
];

export interface ModeEmblemMeta {
  readonly tone: EmblemTone;
  readonly icon: IconName;
}

export const MODE_ICON_BY_ID: Readonly<Record<PracticeModeId, ModeEmblemMeta>> =
  {
    quiz: { tone: 'accent', icon: 'target' },
    skim: { tone: 'rev', icon: 'eye' },
    mistakes: { tone: 'streak', icon: 'flame' },
    recall: { tone: 'info', icon: 'layers' },
  };

function joinClasses(...parts: readonly (string | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export interface TabIconProps extends IconProps {
  readonly to: string;
}

export function TabIcon({ to, className, size = 20 }: TabIconProps): ReactElement {
  const Icon = TAB_ICON_BY_PATH[to] ?? HomeIcon;
  return <Icon className={className} size={size} />;
}

export interface BookEmblemProps {
  readonly bookId: string;
  readonly sort?: number;
  readonly className?: string;
  readonly size?: number;
}

export function BookEmblem({
  bookId,
  sort = 0,
  className,
  size = 20,
}: BookEmblemProps): ReactElement {
  const fallbackIndex = ((sort % 5) + 5) % 5;
  const meta =
    BOOK_EMBLEM_META[bookId] ??
    BOOK_EMBLEM_FALLBACK[fallbackIndex] ??
    DEFAULT_BOOK_EMBLEM;
  const Icon = ICON_BY_NAME[meta.icon];
  return (
    <span
      className={joinClasses('icon-emblem', `icon-emblem--${meta.tone}`, className)}
      aria-hidden="true"
    >
      <Icon size={size} />
    </span>
  );
}

export interface ModeEmblemProps {
  readonly modeId: PracticeModeId;
  readonly className?: string;
  readonly size?: number;
}

export function ModeEmblem({
  modeId,
  className,
  size = 20,
}: ModeEmblemProps): ReactElement {
  const meta = MODE_ICON_BY_ID[modeId];
  const Icon = ICON_BY_NAME[meta.icon];
  return (
    <span
      className={joinClasses('icon-emblem', `icon-emblem--${meta.tone}`, className)}
      aria-hidden="true"
    >
      <Icon size={size} />
    </span>
  );
}
