// @vitest-environment node
import { describe, expect, it } from 'vitest';
import pages from './fixtures/prefinalWestFrontPages.json';
import { applyPrefinalCoverType, matchPrefinalCabinetUnitType, prefinalCommonAreaPageLabel, resolvePrefinalCabinetTypeForPage } from '@/lib/prefinalCabinetPageLabels';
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
  describe('title page names the floor plan that cannot name itself', () => {
    const saved = pages.map(p => p.type);
    const withCover = (text: string, cover: string | undefined, known = saved) =>
      applyPrefinalCoverType(resolvePrefinalCabinetTypeForPage(text, 'KITCHEN', known), text, cover, known);
    for (const page of pages) {
      it(`page ${page.page} with its title page: ${page.type}`, () => {
        expect(withCover(page.text, page.cover)).toBe(page.type);
      });
    }
    it('TYPE-39 and TYPE-1 take North/South from their own title pages', () => {
      expect(withCover(pages.find(p => p.page === 32)!.text, pages.find(p => p.page === 32)!.cover)).toBe('NORTH TYPE 39');
      expect(withCover(pages.find(p => p.page === 42)!.text, pages.find(p => p.page === 42)!.cover)).toBe('SOUTH TYPE 1/2/34/35/36/37');
    });
    it('ignores a title page whose type does not own the code printed on the floor plan', () => {
      expect(withCover(pages.find(p => p.page === 32)!.text, pages.find(p => p.page === 4)!.cover)).toBe('Unassigned');
    });
    it('a floor plan that names itself never changes to the title page name', () => {
      expect(withCover(pages.find(p => p.page === 4)!.text, pages.find(p => p.page === 2)!.cover)).toBe('NORTH TYPE 27');
    });
    it('a common-area page keeps its own name instead of an earlier title page', () => {
      const residential = saved.filter(t => !/KITCHENETTE/.test(t));
      expect(withCover(pages.find(p => p.page === 40)!.text, pages.find(p => p.page === 38)!.cover, residential)).toBe('Management Kitchenette');
    });
    it('works for lettered jobs: a plan with no label takes its title page type', () => {
      const known = ['TYPE - UNIT A-1/A-6', 'TYPE - UNIT B4/B5', 'TYPE A2'];
      expect(withCover('W3030 B24 SB36 KITCHEN', 'ARBORS SHOP DRAWINGS TYPE - UNIT B4/B5 UNIT# 101, 102', known)).toBe('TYPE - UNIT B4/B5');
      expect(withCover('W3030 B24 SB36 KITCHEN', 'SHOP DRAWINGS UNIT-A2 UNIT# 201', known)).toBe('TYPE A2');
      expect(withCover('W3030 B24 SB36 KITCHEN', 'SHOP DRAWINGS GENERAL NOTES', known)).toBe('Unassigned');
      expect(withCover('W3030 B24 SB36 KITCHEN', undefined, known)).toBe('Unassigned');
    });
  });
});
