// @vitest-environment node
import { describe, expect, it } from 'vitest';
import pages from './fixtures/prefinalWestFrontPages.json';
import { matchPrefinalCabinetUnitType, prefinalCommonAreaPageLabel, resolvePrefinalCabinetTypeForPage } from '@/lib/prefinalCabinetPageLabels';
const types = ['North Type 27','North Type 26','North Type 28','North Type 31','North Type 39','North Type 44','South Type 39','South Type 1/2/34/35/36/37','South Type 5/6/32','South Type 22','Management Kitchenette'];
describe('West Front numeric cabinet type names', () => {
  for (const page of pages) {
    it(`actual floor-plan page ${page.page}: ${page.type}`, () => {
      const expected = [32, 42].includes(page.page) ? 'Unassigned' : page.type;
      expect(resolvePrefinalCabinetTypeForPage(page.text, 'KITCHEN', pages.map(p => p.type))).toBe(expected);
    });
  }
  for (const code of [27,26,28,31,44,22]) {
    it(`matches complete numeric type ${code} to its unique saved name`, () => {
      expect(resolvePrefinalCabinetTypeForPage(`W2436 U N IT TYPE- ${code} BATHROOM-1 UNIT TYPE- ${code}`, 'KITCHEN', types)).toBe(types.find(t=>t.endsWith(` ${code}`)));
    });
  }
  it('matches grouped kitchen labels', () => {
    expect(resolvePrefinalCabinetTypeForPage('UNIT TYPE- 5/6/32 KITCHEN ADA BATH TYPE-7 BATH TYPE-5','KITCHEN',types)).toBe('South Type 5/6/32');
    expect(resolvePrefinalCabinetTypeForPage('TYPE-1 BATHROOM TYPE-1 KITCHEN','KITCHEN',types)).toBe('South Type 1/2/34/35/36/37');
  });
  it('does not guess North versus South 39', () => {
    expect(resolvePrefinalCabinetTypeForPage('UNIT TYPE-39','North Type 39',types)).toBe('Unassigned');
  });
  it('preserves an explicit region', () => {
    expect(resolvePrefinalCabinetTypeForPage('UNIT-South Type 39','KITCHEN',types)).toBe('South Type 39');
  });
  it('matches the full common-area name, not kitchen alone', () => {
    expect(resolvePrefinalCabinetTypeForPage('W3336 Management Kitchenette','KITCHEN',types)).toBe('Management Kitchenette');
    expect(resolvePrefinalCabinetTypeForPage('W3336 KITCHEN','KITCHEN',types)).toBe('Unassigned');
  });
  it('does not treat a bath type as an apartment type', () => {
    expect(resolvePrefinalCabinetTypeForPage('ADA BATH TYPE-22','KITCHEN',types)).toBe('Unassigned');
  });
  it('does not match numeric prefixes', () => {
    expect(matchPrefinalCabinetUnitType('TYPE 2',['North Type 22'])).toBeNull();
  });
  it('keeps Management Kitchenette as its own column when Unit Count has no row for it', () => {
    const text = pages.find(p => p.page === 40)!.text;
    const residential = pages.map(p => p.type).filter(t => !/KITCHENETTE/.test(t));
    expect(resolvePrefinalCabinetTypeForPage(text, 'Kitchenette', residential)).toBe('Management Kitchenette');
    expect(resolvePrefinalCabinetTypeForPage(text, 'Kitchenette', [...residential, 'Management Kitchenette (S-C01)'])).toBe('Management Kitchenette (S-C01)');
  });
  it('never turns a residential floor plan or bare room word into a common-area column', () => {
    for (const page of pages.filter(p => p.page !== 40)) expect(prefinalCommonAreaPageLabel(page.text)).toBeNull();
    expect(prefinalCommonAreaPageLabel('W3336 KITCHEN MASTER BATH')).toBeNull();
    expect(prefinalCommonAreaPageLabel('UNIT TYPE- 27 Management Kitchenette')).toBeNull();
  });
});
