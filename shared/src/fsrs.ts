import { DefaultScheduler, Rating, type Grade } from 'ts-fsrs';
import type { ReviewRating } from './schemas.js';

export const FSRS_DESIRED_RETENTION = 0.9;

export const FSRS_DEFAULT_OPTIONS = {
  desiredRetention: FSRS_DESIRED_RETENTION,
} as const;

export const TWO_GRADE_RATING_MAP = {
  1: Rating.Again,
  3: Rating.Good,
} as const satisfies Record<ReviewRating, Grade>;

export function toFsrsGrade(rating: ReviewRating): Grade {
  return TWO_GRADE_RATING_MAP[rating];
}

export function createFsrsScheduler() {
  return DefaultScheduler(FSRS_DEFAULT_OPTIONS);
}
