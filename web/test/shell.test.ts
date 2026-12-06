import { describe, expect, it } from 'vitest';
import { ChangshiDb, DEXIE_TABLE_NAMES } from '../src/db/dexie';
import { PRIMARY_TABS, ROUTES } from '../src/routes';

describe('web shell skeleton', () => {
  it('declares all v1 Dexie tables', () => {
    const db = new ChangshiDb('changshi-test');
    const actualTables = db.tables.map((table) => table.name).sort();
    const expectedTables = [...DEXIE_TABLE_NAMES].sort();

    expect(actualTables).toEqual(expectedTables);
  });

  it('defines canonical routes and 3 bottom tabs without an unlock tab', () => {
    expect(ROUTES).toEqual({
      home: '/',
      practice: '/practice',
      me: '/me',
      quiz: '/quiz',
      summary: '/summary',
      skim: '/skim',
      unlock: '/unlock',
    });

    expect(PRIMARY_TABS.map((tab) => tab.to)).toEqual(['/', '/practice', '/me']);
    expect(PRIMARY_TABS.some((tab) => tab.to === ROUTES.unlock)).toBe(false);
  });
});
