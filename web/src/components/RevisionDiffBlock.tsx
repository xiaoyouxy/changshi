import type {
  QuestionRevision,
  QuestionRevisionKind,
} from '@changshi/shared/schemas';
import { getRevisionTextPair } from '../lib/search';

const KIND_LABELS: Readonly<Record<QuestionRevisionKind, string>> = {
  law: '法条修订',
  correct: '答案勘误',
  wording: '表述优化',
  dispute: '争议说明',
  verified: '已核对',
};

export interface RevisionDiffBlockProps {
  readonly revision: QuestionRevision;
  readonly options?: readonly string[] | null;
  readonly compact?: boolean;
  readonly className?: string;
}

export function RevisionDiffBlock({
  revision,
  options,
  compact = false,
  className,
}: RevisionDiffBlockProps) {
  const { beforeText, afterText } = getRevisionTextPair(revision, options);
  const kindLabel = KIND_LABELS[revision.kind] ?? '修订记录';
  const rootClassName = [
    'revision-diff',
    compact ? 'revision-diff--compact' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section className={rootClassName} aria-label="法条修订对照">
      <div className="revision-diff__header">
        <span className="revision-diff__badge">{kindLabel}</span>
        <span className="revision-diff__reason">{revision.reason}</span>
      </div>

      <div className="revision-diff__rows">
        <div className="revision-diff__row revision-diff__row--before">
          <span className="revision-diff__tag">旧答案</span>
          <del className="revision-diff__value">{beforeText}</del>
        </div>
        <div className="revision-diff__row revision-diff__row--after">
          <span className="revision-diff__tag">现答案</span>
          <ins className="revision-diff__value">{afterText}</ins>
        </div>
      </div>

      <footer className="revision-diff__basis">
        <span>依据：{revision.basis}</span>
        {revision.basisUrl ? (
          <a
            href={revision.basisUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="revision-diff__link"
          >
            查看原文
          </a>
        ) : null}
      </footer>
    </section>
  );
}
