// @vitest-environment node
import { describe, expect, it } from 'vitest';
import items from './fixtures/prefinalWestFrontTextItems.json';
import pages from './fixtures/prefinalWestFrontPages.json';
import {
  classifyPrefinalSkuLabel,
  extractSkuMatches,
  reconcilePrefinalItemsWithPlanText,
  type ExtractedCabinetPassItem,
} from '@/lib/prefinalCabinetMerge';

const textItems = (page: number) =>
  ((items as unknown as Record<string, Array<[string, number, number]>>)[String(page)] ?? [])
    .map(([str, x, y]) => ({ str, transform: [1, 0, 0, 1, x, y] }));
const unitsOf = (cover: string) =>
  (cover.split('UNIT#')[1] || '').split('DATE')[0].split(',').filter(x => x.trim()).length;

/** What the reader returned before this rule: every label once, panels/fillers skipped. */
const weakReading = (page: number): ExtractedCabinetPassItem[] => {
  const seen = new Set<string>();
  const out: ExtractedCabinetPassItem[] = [];
  for (const t of textItems(page)) for (const sku of extractSkuMatches(t.str)) {
    if (seen.has(sku) || /^(TP|DWR|VF|PBP|BEP)/.test(sku) || sku === 'VSB30') continue;
    seen.add(sku);
    out.push({ sku, type: classifyPrefinalSkuLabel(sku), room: /^V/.test(sku) ? 'Bath' : 'Kitchen', quantity: 1 });
  }
  return out;
};
const qty = (rows: ExtractedCabinetPassItem[], sku: string) =>
  rows.filter(r => r.sku === sku).reduce((s, r) => s + Number(r.quantity), 0);
const fixed = (page: number) => reconcilePrefinalItemsWithPlanText(weakReading(page), textItems(page));

describe('Prefinal Cabinet Count: printed labels are the minimum count', () => {
  // Corrections from the shop-drawing review of 611 West Front (per unit).
  const corrections: Array<[number, Record<string, number>]> = [
    [6, { BF3: 2 }], [8, { BF3: 2 }], [10, { B33: 2, WB2436R: 2, WF3X36: 2 }], [24, { W1836R: 2 }],
    [30, { B33: 2, WF3X36: 2 }], [32, { B33: 2, WF3X36: 2 }], [36, { BF3: 2 }], [42, { VSB30: 1, BF3: 2 }],
    [44, { B33: 2, WB2436R: 2, WF3X36: 2 }], [52, { B24R: 2, BF6: 2 }], [58, { WF3X36: 2 }], [64, { BF3: 2 }],
  ];
  for (const [page, expected] of corrections) {
    it(`page ${page}: ${JSON.stringify(expected)}`, () => {
      const rows = fixed(page);
      for (const [sku, n] of Object.entries(expected)) expect(qty(rows, sku)).toBe(n);
    });
  }

  it('adds the accessory labels the reader skipped, at the reviewed job totals', () => {
    const totals: Record<string, number> = {};
    for (const pg of pages as Array<{ page: number; cover: string }>) {
      const units = unitsOf(pg.cover);
      for (const row of fixed(pg.page)) totals[String(row.sku)] = (totals[String(row.sku)] || 0) + Number(row.quantity) * units;
    }
    expect(totals.TP90).toBe(983);
    expect(totals.DWRL).toBe(270);
    expect(totals.VF3).toBe(254);
    expect(totals.PBP96).toBe(247);
    expect(totals.DWRR).toBe(13);
    expect(totals.BEP013424).toBe(4);
    expect(totals.TP019024).toBe(2);
  });

  it('never adds appliances, fixtures or title text', () => {
    for (const pg of pages as Array<{ page: number }>) {
      for (const row of fixed(pg.page)) expect(String(row.sku)).not.toMatch(/^(DISHW|REF|RANGE|MW|HOOD|TOIL|UNIT|TYPE|KITCHEN|BATH)/);
    }
  });

  it('puts an added vanity filler in the bath beside its vanity', () => {
    const vf = fixed(42).find(r => r.sku === 'VF3');
    expect(vf?.room).toBe('Bath');
    expect(vf?.type).toBe('Accessory');
    expect(fixed(42).find(r => r.sku === 'VSB30')?.type).toBe('Vanity');
  });

  it('never lowers a count (a "3x" label prints once)', () => {
    const rows = reconcilePrefinalItemsWithPlanText(
      [...weakReading(6).filter(r => r.sku !== 'B15R'), { sku: 'B15R', type: 'Base', room: 'Kitchen', quantity: 3 }],
      textItems(6),
    );
    expect(qty(rows, 'B15R')).toBe(3);
  });

  it('leaves a page with no cabinets (fixture-only room) empty', () => {
    expect(reconcilePrefinalItemsWithPlanText([], textItems(6))).toEqual([]);
  });

  it('counts only the main plan area when the sheet repeats its views', () => {
    const plan = ['W3030', 'W2430', 'B24', 'B36', 'SB36', 'W1830', 'B18', 'W3618'];
    const sheet = [
      ...plan.map((str, i) => ({ str, transform: [1, 0, 0, 1, 100 + i * 20, 100 + (i % 3) * 20] })),
      ...plan.map((str, i) => ({ str, transform: [1, 0, 0, 1, 2000 + i * 300, 2000] })),
    ];
    const rows = reconcilePrefinalItemsWithPlanText(plan.map(sku => ({ sku, type: 'Base', room: 'Kitchen', quantity: 1 })), sheet);
    for (const sku of plan) expect(qty(rows, sku)).toBe(1);
  });

  it('recognises printed labels from other jobs whatever the prefix', () => {
    const found = extractSkuMatches('VSB303421 VSB27 PBP96 FDB36 TBC309613 BEPF6-34 VSBFD243221 DWRL VF3 DISHW24 HOOD30-3 RANGE1.30 A401 A3-11 B1 BLDG12 UNIT12');
    for (const sku of ['VSB303421', 'VSB27', 'PBP96', 'FDB36', 'TBC309613', 'BEPF6-34', 'VSBFD243221', 'DWRL', 'VF3']) expect(found).toContain(sku);
    for (const junk of ['DISHW24', 'HOOD30-3', 'RANGE1.30', 'A401', 'A3-11', 'B1', 'BLDG12', 'UNIT12']) expect(found).not.toContain(junk);
  });

  it('a label read into two rooms but printed once per room adds up, not doubles', () => {
    // Page 32 prints BF3 four times: two in the kitchen, two in the baths.
    const split = reconcilePrefinalItemsWithPlanText(
      [...weakReading(32).filter(r => r.sku !== 'BF3'),
        { sku: 'BF3', type: 'Accessory', room: 'Kitchen', quantity: 2 }, { sku: 'BF3', type: 'Accessory', room: 'Bath', quantity: 2 }],
      textItems(32),
    );
    expect(qty(split, 'BF3')).toBe(4);
    // Page 6 prints SB36 once: the same cabinet reported in Kitchen and Bath is one cabinet.
    const dup = reconcilePrefinalItemsWithPlanText(
      [...weakReading(6).filter(r => r.sku !== 'SB36'),
        { sku: 'SB36', type: 'Base', room: 'Kitchen', quantity: 1 }, { sku: 'SB36', type: 'Base', room: 'Bath', quantity: 1 }],
      textItems(6),
    );
    expect(qty(dup, 'SB36')).toBe(1);
  });

  it('on a scanned page (no printed text) a two-room repeat stays one cabinet', () => {
    const rows = reconcilePrefinalItemsWithPlanText(
      [{ sku: 'V3021', type: 'Vanity', room: 'Bath', quantity: 1 }, { sku: 'V3021', type: 'Vanity', room: 'Kitchen', quantity: 1 }, { sku: 'B24', type: 'Base', room: 'Kitchen', quantity: 2 }],
      [],
    );
    expect(qty(rows, 'V3021')).toBe(1);
    expect(qty(rows, 'B24')).toBe(2);
  });

  it('classifies tall panels as accessories and tall cabinets as tall', () => {
    expect(classifyPrefinalSkuLabel('TP90')).toBe('Accessory');
    expect(classifyPrefinalSkuLabel('TP019024')).toBe('Accessory');
    expect(classifyPrefinalSkuLabel('TP249024')).toBe('Tall');
    expect(classifyPrefinalSkuLabel('VSB303421')).toBe('Vanity');
    expect(classifyPrefinalSkuLabel('WR361824')).toBe('Wall');
    expect(classifyPrefinalSkuLabel('3DB12')).toBe('Base');
  });
});
