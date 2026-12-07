import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from 'react';
import {
  buildSearchIndex,
  getQuestionOptions,
  HOT_SEARCH_TOPICS,
  searchIndexedQuestions,
  type SearchIndexEntry,
  type SearchResultItem,
} from '../lib/search';
import { RevisionDiffBlock } from './RevisionDiffBlock';

export interface SearchOverlayProps {
  readonly open: boolean;
  readonly initialQuery?: string;
  readonly onClose: () => void;
  readonly onSelectQuestion?: (item: SearchResultItem) => void;
}

function getLatestNonVerifiedRevision(
  revisions: SearchResultItem['question']['revisions'],
) {
  for (let i = revisions.length - 1; i >= 0; i -= 1) {
    const rev = revisions[i];
    if (rev && rev.kind !== 'verified') {
      return rev;
    }
  }
  return null;
}

export function SearchOverlay({
  open,
  initialQuery = '',
  onClose,
  onSelectQuestion,
}: SearchOverlayProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState<SearchIndexEntry[]>([]);
  const [isLoadingIndex, setIsLoadingIndex] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      setQuery(initialQuery);
      queueMicrotask(() => {
        inputRef.current?.focus();
      });
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setIsLoadingIndex(true);
    void import('../db/repository')
      .then(async (repo) => {
        const [books, questions] = await Promise.all([
          repo.getCachedBooks(),
          repo.getAllCachedQuestionsWithRevisions(),
        ]);
        if (cancelled) {
          return;
        }
        const bookNamesById = new Map<string, string>();
        for (const book of books) {
          bookNamesById.set(book.id, book.name);
        }
        setIndex(buildSearchIndex(questions, bookNamesById));
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingIndex(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const results = useMemo(() => {
    if (!query.trim()) {
      return [];
    }
    return searchIndexedQuestions(index, query, 50);
  }, [index, query]);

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

  function handleTopicClick(topic: string) {
    setQuery(topic);
    inputRef.current?.focus();
  }

  function handleSelect(item: SearchResultItem) {
    onSelectQuestion?.(item);
    dialogRef.current?.close();
  }

  const trimmedQuery = query.trim();

  return (
    <dialog
      ref={dialogRef}
      className="app-dialog app-dialog--fullscreen"
      aria-labelledby={titleId}
      onClose={handleDialogClose}
      onClick={handleBackdropClick}
      {...({ closedby: 'any' } as Record<string, unknown>)}
    >
      <div className="dialog-surface dialog-surface--fullscreen">
        <header className="search-overlay__header">
          <h1 id={titleId} className="sr-only">
            本地全库考点速查
          </h1>
          <div className="search-overlay__input-wrap">
            <input
              ref={inputRef}
              type="text"
              role="searchbox"
              enterKeyHint="search"
              className="search-overlay__input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜关键词：公司法、刑法、民法典、珠峰…"
              aria-label="搜索本地缓存题库"
              autoFocus
            />
            {query ? (
              <button
                type="button"
                className="search-overlay__clear"
                onClick={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
                aria-label="清空搜索词"
              >
                清空
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="dialog-close"
            onClick={() => dialogRef.current?.close()}
          >
            关闭
          </button>
        </header>

        <div className="dialog-body">
          {!trimmedQuery ? (
            <section className="search-overlay__hot" aria-label="热门易混考点">
              <p className="search-overlay__section-title">高频易混考点直查</p>
              <div className="search-overlay__topics">
                {HOT_SEARCH_TOPICS.map((topic) => (
                  <button
                    key={topic}
                    type="button"
                    className="topic-chip"
                    onClick={() => handleTopicClick(topic)}
                  >
                    {topic}
                  </button>
                ))}
              </div>
              <p className="search-overlay__hint">
                {isLoadingIndex
                  ? '正在读取本地题库索引…'
                  : `已索引本地缓存 ${index.length} 题，输入关键词即可毫秒级检索。`}
              </p>
            </section>
          ) : (
            <section aria-label="搜索结果">
              <p className="search-overlay__count" aria-live="polite">
                共 {results.length} 条匹配
              </p>
              {results.length === 0 ? (
                <p className="dialog-state-text">
                  未在本地已缓存题库中找到「{trimmedQuery}」相关考点。
                </p>
              ) : (
                <ul className="search-results-list">
                  {results.map((item) => {
                    const latestRevision = getLatestNonVerifiedRevision(
                      item.question.revisions,
                    );
                    return (
                      <li key={item.question.id} className="search-result-card">
                        <button
                          type="button"
                          className="search-result-card__trigger"
                          onClick={() => handleSelect(item)}
                        >
                          <div className="search-result-card__meta">
                            <span className="search-result-card__book">
                              {item.bookName}
                            </span>
                            {item.hasRevision ? (
                              <span className="search-result-card__rev-badge">
                                已修订
                              </span>
                            ) : null}
                          </div>
                          <p className="search-result-card__stem">
                            {item.question.stem}
                          </p>
                          <p className="search-result-card__answer">
                            答案：{item.answerText}
                          </p>
                          {item.snippet !== item.question.stem ? (
                            <p className="search-result-card__snippet">
                              {item.snippet}
                            </p>
                          ) : null}
                        </button>
                        {latestRevision ? (
                          <RevisionDiffBlock
                            revision={latestRevision}
                            options={getQuestionOptions(item.question)}
                            compact
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>
    </dialog>
  );
}

export default SearchOverlay;
