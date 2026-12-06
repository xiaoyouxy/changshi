export type ScoringLimit =
  | { readonly kind: 'per_question_daily'; readonly maxPerQuestionPerDay: 1 }
  | { readonly kind: 'daily_points'; readonly maxPointsPerDay: number }
  | { readonly kind: 'daily_count'; readonly maxCountPerDay: number };

export interface ScoringRuleDefinition {
  readonly points: number;
  readonly limit: ScoringLimit;
}

export const SCORING_RULES = {
  due_good: {
    points: 3,
    limit: { kind: 'per_question_daily', maxPerQuestionPerDay: 1 },
  },
  due_again: {
    points: 1,
    limit: { kind: 'per_question_daily', maxPerQuestionPerDay: 1 },
  },
  new_good: {
    points: 1,
    limit: { kind: 'daily_points', maxPointsPerDay: 30 },
  },
  complete_daily: {
    points: 10,
    limit: { kind: 'daily_count', maxCountPerDay: 1 },
  },
  pk_win: {
    points: 15,
    limit: { kind: 'daily_count', maxCountPerDay: 5 },
  },
  pk_join: {
    points: 3,
    limit: { kind: 'daily_count', maxCountPerDay: 5 },
  },
} as const satisfies Record<string, ScoringRuleDefinition>;

export type ScoringReason = keyof typeof SCORING_RULES;
export type ScoringRule = (typeof SCORING_RULES)[ScoringReason];
