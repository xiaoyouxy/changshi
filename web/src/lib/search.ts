import type {
  Question,
  QuestionRevision,
  QuestionRevisionValue,
} from '@changshi/shared/schemas';
import type { ChangshiDb } from '../db/dexie';

export const HOT_SEARCH_TOPICS = [
  '公司法',
  '刑法',
  '民法典',
  '宪法',
  '珠峰',
  '清明上河图',
] as const;

export type SearchMatchField =
  | 'stem'
  | 'options'
  | 'answer'
  | 'explanation'
  | 'sourceRef'
  | 'revision';

export interface SearchResultItem {
  readonly question: Question;
  readonly bookName: string;
  readonly answerText: string;
  readonly hasRevision: boolean;
  readonly matchedFields: readonly SearchMatchField[];
  readonly snippet: string;
  readonly score: number;
}

export interface SearchQuestionsOptions {
  readonly bookNamesById?: ReadonlyMap<string, string>;
  readonly limit?: number;
}

export function formatRevisionValueText(
  value: QuestionRevisionValue,
  options?: readonly string[] | null,
): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? '对' : '错';
  }
  if (typeof value === 'number') {
    const option = options?.[value];
    return option !== undefined ? option : String(value);
  }
  return value.map((index) => options?.[index] ?? String(index)).join('、');
}

export function getRevisionTextPair(
  revision: Pick<
    QuestionRevision,
    'before' | 'after' | 'beforeText' | 'afterText'
  >,
  options?: readonly string[] | null,
): { readonly beforeText: string; readonly afterText: string } {
  return {
    beforeText:
      revision.beforeText ?? formatRevisionValueText(revision.before, options),
    afterText:
      revision.afterText ?? formatRevisionValueText(revision.after, options),
  };
}

export function getQuestionOptions(
  question: Question,
): readonly string[] | null {
  if (question.type === 'recall') {
    return null;
  }
  return question.options;
}

export function formatQuestionAnswerText(question: Question): string {
  if (question.type === 'single') {
    return question.options[question.answer] ?? '';
  }
  if (question.type === 'judge') {
    return question.answer ? '对' : '错';
  }
  if (question.type === 'recall') {
    return question.answer;
  }
  return question.answer
    .map((index) => question.options[index] ?? '')
    .filter((text) => text.length > 0)
    .join('、');
}

function buildSnippet(source: string, token: string, maxLength = 88): string {
  const trimmed = source.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  const lowerSource = trimmed.toLowerCase();
  const idx = lowerSource.indexOf(token);
  if (idx < 0) {
    return `${trimmed.slice(0, maxLength - 1)}…`;
  }
  const half = Math.floor((maxLength - token.length) / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(trimmed.length, start + maxLength);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < trimmed.length ? '…' : '';
  return `${prefix}${trimmed.slice(start, end)}${suffix}`;
}

export interface SearchIndexEntry {
  readonly question: Question;
  readonly bookName: string;
  readonly answerText: string;
  readonly hasRevision: boolean;
  readonly stemLower: string;
  readonly optionsText: string;
  readonly optionsLower: string;
  readonly answerLower: string;
  readonly explanationText: string;
  readonly explanationLower: string;
  readonly sourceRefText: string;
  readonly sourceRefLower: string;
  readonly revisionText: string;
  readonly revisionLower: string;
  readonly combinedLower: string;
}

export function buildSearchIndex(
  questions: readonly Question[],
  bookNamesById?: ReadonlyMap<string, string>,
): SearchIndexEntry[] {
  return questions.map((question) => {
    const options = getQuestionOptions(question);
    const optionsText = options ? options.join(' ') : '';
    const answerText = formatQuestionAnswerText(question);
    const explanationText = question.explanation ?? '';
    const sourceRefText = question.sourceRef ?? '';

    const revisionParts: string[] = [];
    const revisions = question.revisions ?? [];
    let hasRevision = false;
    for (const rev of revisions) {
      if (rev.kind !== 'verified') {
        hasRevision = true;
      }
      const { beforeText, afterText } = getRevisionTextPair(rev, options);
      revisionParts.push(beforeText, afterText, rev.reason, rev.basis);
    }
    const revisionText = revisionParts.join(' ');

    const stemLower = question.stem.toLowerCase();
    const optionsLower = optionsText.toLowerCase();
    const answerLower = answerText.toLowerCase();
    const explanationLower = explanationText.toLowerCase();
    const sourceRefLower = sourceRefText.toLowerCase();
    const revisionLower = revisionText.toLowerCase();

    return {
      question,
      bookName: bookNamesById?.get(question.bookId) ?? question.bookId,
      answerText,
      hasRevision,
      stemLower,
      optionsText,
      optionsLower,
      answerLower,
      explanationText,
      explanationLower,
      sourceRefText,
      sourceRefLower,
      revisionText,
      revisionLower,
      combinedLower: `${stemLower}\n${optionsLower}\n${answerLower}\n${explanationLower}\n${sourceRefLower}\n${revisionLower}`,
    };
  });
}

export function searchIndexedQuestions(
  index: readonly SearchIndexEntry[],
  rawQuery: string,
  limit = 50,
): SearchResultItem[] {
  const normalized = rawQuery.trim().toLowerCase();
  if (!normalized) {
    return [];
  }

  const tokens = normalized.split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return [];
  }

  const primaryToken = tokens[0]!;
  const singleToken = tokens.length === 1;
  const results: SearchResultItem[] = [];

  for (let i = 0; i < index.length; i += 1) {
    const entry = index[i]!;
    if (singleToken) {
      if (!entry.combinedLower.includes(primaryToken)) {
        continue;
      }
    } else {
      let allMatched = true;
      for (let t = 0; t < tokens.length; t += 1) {
        if (!entry.combinedLower.includes(tokens[t]!)) {
          allMatched = false;
          break;
        }
      }
      if (!allMatched) {
        continue;
      }
    }

    const matchedFields: SearchMatchField[] = [];
    let score = 0;
    let snippetSource = entry.question.stem;

    const matchesAny = (haystack: string) => {
      if (singleToken) {
        return haystack.includes(primaryToken);
      }
      for (let t = 0; t < tokens.length; t += 1) {
        if (haystack.includes(tokens[t]!)) {
          return true;
        }
      }
      return false;
    };

    if (matchesAny(entry.stemLower)) {
      matchedFields.push('stem');
      score += 100;
      snippetSource = entry.question.stem;
    }
    if (matchesAny(entry.answerLower)) {
      matchedFields.push('answer');
      score += 65;
      if (matchedFields.length === 1) {
        snippetSource = entry.answerText;
      }
    }
    if (entry.optionsLower && matchesAny(entry.optionsLower)) {
      matchedFields.push('options');
      score += 45;
      if (matchedFields.length === 1) {
        snippetSource = entry.optionsText;
      }
    }
    if (entry.revisionLower && matchesAny(entry.revisionLower)) {
      matchedFields.push('revision');
      score += 40;
      if (matchedFields.length === 1) {
        snippetSource = entry.revisionText;
      }
    }
    if (entry.explanationLower && matchesAny(entry.explanationLower)) {
      matchedFields.push('explanation');
      score += 25;
      if (matchedFields.length === 1) {
        snippetSource = entry.explanationText;
      }
    }
    if (entry.sourceRefLower && matchesAny(entry.sourceRefLower)) {
      matchedFields.push('sourceRef');
      score += 15;
      if (matchedFields.length === 1) {
        snippetSource = entry.sourceRefText;
      }
    }

    if (entry.hasRevision) {
      score += 5;
    }

    results.push({
      question: entry.question,
      bookName: entry.bookName,
      answerText: entry.answerText,
      hasRevision: entry.hasRevision,
      matchedFields,
      snippet: buildSnippet(snippetSource, primaryToken),
      score,
    });
  }

  results.sort((a, b) => {
    if (a.score !== b.score) {
      return b.score - a.score;
    }
    return a.question.id < b.question.id
      ? -1
      : a.question.id > b.question.id
        ? 1
        : 0;
  });

  return limit > 0 ? results.slice(0, limit) : results;
}

export function searchQuestions(
  questions: readonly Question[],
  rawQuery: string,
  options: SearchQuestionsOptions = {},
): SearchResultItem[] {
  const index = buildSearchIndex(questions, options.bookNamesById);
  return searchIndexedQuestions(index, rawQuery, options.limit ?? 50);
}

export async function searchCachedQuestions(
  rawQuery: string,
  options: { readonly limit?: number; readonly database?: ChangshiDb } = {},
): Promise<SearchResultItem[]> {
  if (!rawQuery.trim()) {
    return [];
  }
  const repo = await import('../db/repository');
  const [books, questions] = await Promise.all([
    repo.getCachedBooks(options.database),
    repo.getAllCachedQuestionsWithRevisions(options.database),
  ]);
  const bookNamesById = new Map<string, string>();
  for (const book of books) {
    bookNamesById.set(book.id, book.name);
  }
  return searchQuestions(questions, rawQuery, {
    bookNamesById,
    limit: options.limit,
  });
}
