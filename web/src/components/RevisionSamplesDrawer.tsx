import { useEffect, useId, useRef, type MouseEvent } from 'react';
import { useRevisionSamples } from '../hooks/useBooks';
import { RevisionDiffBlock } from './RevisionDiffBlock';

export interface RevisionSamplesDrawerProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function RevisionSamplesDrawer({
  open,
  onClose,
}: RevisionSamplesDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const titleId = useId();
  const { samples, verifiedCount, revisedCount, isLoading, isError, refetch } =
    useRevisionSamples(open);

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
              2027 考情法条修订样本
            </h1>
            {!isLoading && !isError ? (
              <p className="dialog-subtitle">
                已核对 {verifiedCount} 题 · 已修订 {revisedCount} 题
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="dialog-close"
            onClick={() => dialogRef.current?.close()}
            aria-label="关闭修订样本抽屉"
          >
            关闭
          </button>
        </header>

        <div className="dialog-body">
          {isLoading ? (
            <p className="dialog-state-text">正在加载修订样本…</p>
          ) : isError ? (
            <div className="dialog-state-box">
              <p className="dialog-state-text">修订样本加载失败，请稍后重试。</p>
              <button
                type="button"
                className="link-pill"
                onClick={() => void refetch()}
              >
                重新加载
              </button>
            </div>
          ) : samples.length === 0 ? (
            <p className="dialog-state-text">暂无修订样本记录。</p>
          ) : (
            <ol className="revision-samples-list">
              {samples.map((sample) => (
                <li key={sample.revision.id} className="revision-sample-card">
                  <div className="revision-sample-card__meta">
                    <span className="revision-sample-card__book">
                      {sample.bookName}
                    </span>
                    {sample.sourceRef ? (
                      <span className="revision-sample-card__ref">
                        {sample.sourceRef}
                      </span>
                    ) : null}
                  </div>
                  <p className="revision-sample-card__stem">{sample.stem}</p>
                  <RevisionDiffBlock revision={sample.revision} compact />
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </dialog>
  );
}

export default RevisionSamplesDrawer;
