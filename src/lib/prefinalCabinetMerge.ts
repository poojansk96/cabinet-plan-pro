export interface ExtractedCabinetPassItem {
  sku?: string;
  room?: string;
  quantity?: number;
  type?: string;
  [key: string]: unknown;
}

export interface PositionedPdfTextItem {
  str?: string;
  transform?: number[];
}

// Includes legacy/manufacturer SKUs: OC oven cabinets, RW, SCB, SCW, FSH, BP12WP,
// TEP/TEPF panels, UF/BEP/WEP/DP/SP/PNL/TKB.
const SKU_PATTERN = /(?:(?<![0-9])[2-5]DB|\b(?:TP|WR|BER|PFTE|PWF|BP|DB|SB|VSB|VSD|VS|VF|BEPF|PBP|SCB|SCW|CB|EB|OC|LS|LSB|RW|W|WDC|UB|WC|OH|BLB|BLW|BRW|TEPF|TEP|T|TF|UT|TC|PT|PTC|UC|V|VB|VD|VDB|VDC|FIL|BF|WF|FSH|BFFIL|WFFIL|TK|TKB|TKRUN|CM|LR|EP|FP|DWR|HA|HAV|HAVDB|HAUC|HALC|HAL|HAB|HADB|HABLB|HAOC|HASB|HACB|HAEB|HALS|HALSB|HAWDC|HAW|SA|SV|APPRON|UREP|REP|HCOC|HCUC|HCYC|HCDB|HCLS|HCBMW|HCBM|HCB|HC|HWSB|HWS|HW|HSS|HS|UF|BEP|WEP|DP|SP|PNL|B))\d[\w.\-\/]*(?:\((?:SPLIT|O|OPEN|C|CLOSED)\)|\[(?:SPLIT)\]|_SPLIT|-\((?:O|OPEN|C|CLOSED)\))?/gi;
const SPACED_SKU_PATTERN = /\b(BP|SCB|SCW|RW|FSH|TEPF|TEP|TF|W|B|SB|BF|WF)\s+(\d[\w.\-\/]*)\b/gi;
// Generic cabinet/accessory fallback for unknown prefixes: 1-6 letters + a 2+ digit dimension
// cluster + a trailing letter suffix (e.g. SCW244213R, B24R, W334213BD). Requiring a trailing
// letter avoids capturing architectural sheet numbers (A101, S200). Appliances are still
// excluded downstream by APPLIANCE_RE inside isValidSku.
const GENERIC_SKU_PATTERN = /\b[A-Z]{1,6}\d{2,}[\w.\-\/]*[A-Z]\b/gi;
// Any label printed on a 2020/ProKitchen plan: 2+ letters then a 2+ digit size, whatever the
// manufacturer prefix (VSB303421, PBP96, FDB36, TBC309613). Appliances and sheet/unit words
// are rejected downstream; single-letter codes (A2, B1, A401) are type/sheet numbers.
const PRINTED_LABEL_PATTERN = /(?<![A-Z0-9.])[A-Z]{2,8}\d{2,}[\w.\-]*/gi;
const NON_LABEL_WORD_RE = /^(UNIT|TYPE|BLDG|BUILDING|APT|STE|SUITE|RM|ROOM|FLR|FLOOR|LVL|LEVEL|ELEV|REV|DWG|SHT|SHEET|PG|PAGE|PH|JOB|PO|LOT|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC|TOIL|TUB|SHWR|LAV|HVAC)\d/i;
const APPLIANCE_RE = /^(REF|REFRIG|REFRIGERATOR|DW(?!R)|DDW|DISHWASHER|DISHW|RANGE|HOOD|MICRO|OTR|OVEN|COOK|STOVE|MW|WM|WASHER|DRYER|FREEZER|WINE|ICE|TRASH|COMPACT|SINK|FAN|VENT|DISP|CKT)/i;
// "3DB12" = 3-drawer base 12": a real SKU that starts with its drawer count.
const SKU_PREFIX_RE = /^(?:[2-5](?=DB\d))?[A-Z]{1,8}\d/i;
const NO_DIGIT_OK = /^(BP|SCRIBE|UC|APNL?-(?:DF|SDR)|DWR[LR])$/i;

type SkuOccurrence = {
  sku: string;
  x: number;
  y: number;
};

export function normalizePrefinalSkuLabel(value: unknown): string {
  return String(value || '')
    .toUpperCase()
    .trim()
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, '')
    // Strip optional open/closed marker suffixes used by some legacy catalogs:
    //   W3024WCM-(O), W3024WCM(O), W3024WCM-(OPEN), W3024WCM(C), etc.
    // These should collapse to the base SKU so AI labels and text-layer labels match.
    .replace(/-?\((?:O|OPEN|C|CLOSED)\)$/i, '')
    .replace(/-+$/g, '');
}

function isValidSku(value: string): boolean {
  const upper = normalizePrefinalSkuLabel(value);
  if (!upper || upper.length < 2) return false;
  if (NO_DIGIT_OK.test(upper)) return true;
  if (APPLIANCE_RE.test(upper)) return false;
  if (/^UNIT\b/i.test(upper) || /^ELEV/i.test(upper) || /^FLOOR/i.test(upper) || /^TYPE\s/i.test(upper)) return false;
  if (NON_LABEL_WORD_RE.test(upper)) return false;
  if (upper.includes('/') && !(/^(BLB|BLW|BRW|HABLB)\d/i.test(upper))) return false;
  if (/^X\d+$/i.test(upper)) return false;
  if (/^[A-Z]\d$/i.test(upper)) return false;
  return SKU_PREFIX_RE.test(upper);
}

export function extractSkuMatches(text: string): string[] {
  if (!text) return [];

  // Whitelist + generic fallback share digit-based tokens, so dedupe by character
  // position (longer/more-specific match wins) to avoid double-counting the same SKU.
  type Hit = { value: string; start: number; end: number };
  const digitHits: Hit[] = [];
  const pushHits = (pattern: RegExp) => {
    for (const m of text.matchAll(new RegExp(pattern.source, 'gi'))) {
      const start = m.index ?? 0;
      digitHits.push({ value: m[0], start, end: start + m[0].length });
    }
  };
  pushHits(SKU_PATTERN);
  pushHits(GENERIC_SKU_PATTERN);
  pushHits(PRINTED_LABEL_PATTERN);
  digitHits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const dedupedDigitMatches: string[] = [];
  let lastEnd = -1;
  for (const hit of digitHits) {
    if (hit.start >= lastEnd) {
      dedupedDigitMatches.push(hit.value);
      lastEnd = hit.end;
    }
  }

  const spacedMatches = Array.from(text.matchAll(SPACED_SKU_PATTERN), ([, prefix, suffix]) => `${prefix}${suffix}`);
  const noDigitMatches = text.match(/\b(BP(?!\s*\d)|SCRIBE|UC|APNL?-(?:DF|SDR)|DWR[LR])\b/gi) || [];
  const appronMatches: string[] = [];
  let appronMatch: RegExpExecArray | null;
  const appronPattern = /\bAPPRON\s+(\d+X\d+)\b/gi;
  while ((appronMatch = appronPattern.exec(text)) !== null) {
    appronMatches.push(`APPRON${appronMatch[1]}`);
  }

  return [...dedupedDigitMatches, ...spacedMatches, ...noDigitMatches, ...appronMatches]
    .map(normalizePrefinalSkuLabel)
    .filter((sku) => isValidSku(sku));
}

function countOccurrences(occurrences: SkuOccurrence[]): Record<string, number> {
  return occurrences.reduce<Record<string, number>>((acc, occurrence) => {
    acc[occurrence.sku] = (acc[occurrence.sku] ?? 0) + 1;
    return acc;
  }, {});
}

function getBounds(occurrences: SkuOccurrence[]) {
  const xs = occurrences.map(({ x }) => x);
  const ys = occurrences.map(({ y }) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  return {
    minX,
    maxX,
    minY,
    maxY,
    spanX: Math.max(1, maxX - minX),
    spanY: Math.max(1, maxY - minY),
  };
}

function pickPrimaryPlanCluster(occurrences: SkuOccurrence[]): SkuOccurrence[] {
  if (occurrences.length <= 2) return occurrences;

  const allBounds = getBounds(occurrences);
  const xThreshold = Math.max(40, allBounds.spanX * 0.18);
  const yThreshold = Math.max(40, allBounds.spanY * 0.18);
  const visited = new Set<number>();
  const components: SkuOccurrence[][] = [];

  for (let index = 0; index < occurrences.length; index += 1) {
    if (visited.has(index)) continue;

    const stack = [index];
    const component: SkuOccurrence[] = [];
    visited.add(index);

    while (stack.length > 0) {
      const current = stack.pop()!;
      const node = occurrences[current];
      component.push(node);

      for (let next = 0; next < occurrences.length; next += 1) {
        if (visited.has(next)) continue;
        const candidate = occurrences[next];
        if (Math.abs(node.x - candidate.x) <= xThreshold && Math.abs(node.y - candidate.y) <= yThreshold) {
          visited.add(next);
          stack.push(next);
        }
      }
    }

    components.push(component);
  }

  if (components.length <= 1) return occurrences;

  return components.sort((left, right) => {
    if (right.length !== left.length) return right.length - left.length;
    const rightUnique = new Set(right.map(({ sku }) => sku)).size;
    const leftUnique = new Set(left.map(({ sku }) => sku)).size;
    if (rightUnique !== leftUnique) return rightUnique - leftUnique;
    const rightBounds = getBounds(right);
    const leftBounds = getBounds(left);
    const rightArea = rightBounds.spanX * rightBounds.spanY;
    const leftArea = leftBounds.spanX * leftBounds.spanY;
    return rightArea - leftArea;
  })[0];
}

export function extractPlanSkuCountsFromTextItems(textItems: PositionedPdfTextItem[]): Record<string, number> {
  return countOccurrences(extractPlanSkuOccurrences(textItems));
}

/** Every label printed in the page's main plan area, with its position. */
function extractPlanSkuOccurrences(textItems: PositionedPdfTextItem[]): SkuOccurrence[] {
  return clusterPlanOccurrences(allSkuOccurrences(textItems));
}

/** Every label printed anywhere on the page, with its position. */
function allSkuOccurrences(textItems: PositionedPdfTextItem[]): SkuOccurrence[] {
  const occurrences: SkuOccurrence[] = [];

  for (const item of textItems) {
    const text = String(item?.str || '');
    if (!text.trim()) continue;

    const x = Array.isArray(item?.transform) ? Number(item.transform[4] ?? 0) : 0;
    const y = Array.isArray(item?.transform) ? Number(item.transform[5] ?? 0) : 0;

    for (const sku of extractSkuMatches(text)) {
      occurrences.push({ sku, x, y });
    }
  }

  return occurrences;
}

function clusterPlanOccurrences(occurrences: SkuOccurrence[]): SkuOccurrence[] {
  if (occurrences.length === 0) return [];

  const primaryCluster = pickPrimaryPlanCluster(occurrences);
  if (primaryCluster.length === occurrences.length) {
    return occurrences;
  }

  const bounds = getBounds(primaryCluster);
  const marginX = Math.max(24, bounds.spanX * 0.08);
  const marginY = Math.max(24, bounds.spanY * 0.08);
  const clusteredOccurrences = occurrences.filter(({ x, y }) =>
    x >= bounds.minX - marginX &&
    x <= bounds.maxX + marginX &&
    y >= bounds.minY - marginY &&
    y <= bounds.maxY + marginY,
  );

  if (clusteredOccurrences.length === 0) return primaryCluster;

  const clusteredSkus = new Set(clusteredOccurrences.map(({ sku }) => sku));
  const uniqueOutsideCluster = occurrences.filter(({ sku, x, y }) =>
    !clusteredSkus.has(sku) &&
    (x < bounds.minX - marginX || x > bounds.maxX + marginX || y < bounds.minY - marginY || y > bounds.maxY + marginY),
  );

  return [...clusteredOccurrences, ...uniqueOutsideCluster];
}

function isAmbiguousDirectionalUcSku(value: unknown): boolean {
  return /^UC\d+X\d+-[LR]$/i.test(String(value || '').trim());
}

function stripDirectionalSuffix(value: unknown): string {
  return normalizePrefinalSkuLabel(String(value || '')).replace(/-[LR]$/i, '');
}

export function mergePrefinalExtractionPasses(
  passes: ExtractedCabinetPassItem[][],
  planTextSkuCounts: Record<string, number> = {},
): ExtractedCabinetPassItem[] {
  if (!passes.length) return [];

  const map = new Map<string, ExtractedCabinetPassItem>();
  const unconfirmedFull = new Map<string, ExtractedCabinetPassItem>();
  const stripOnly = new Map<string, { item: ExtractedCabinetPassItem; support: number; maxQty: number }>();
  const stripStats = new Map<string, { support: number; maxQty: number }>();
  const qtyObservations = new Map<string, number[]>();

  const keyOf = (item: ExtractedCabinetPassItem) =>
    `${normalizePrefinalSkuLabel(item.sku)}|${String(item.room || 'Kitchen')}`;
  const isHavSku = (sku: string) => /^HAV\d|^HAVDB\d/i.test(normalizePrefinalSkuLabel(sku));
  const isRoomFragileManufacturerSku = (sku: string) => /^(?:HAV\d|HAVDB\d|HC|HS|HW)/i.test(normalizePrefinalSkuLabel(sku));
  const recordQtyObservation = (key: string, qty: number) => {
    const existing = qtyObservations.get(key) ?? [];
    existing.push(Math.max(1, qty || 1));
    qtyObservations.set(key, existing);
  };
  const roomPriorityForDirectionalCollapse = (room: string): number => {
    const normalized = String(room || '').trim().toLowerCase();
    if (normalized === 'kitchen') return 0;
    if (normalized === 'bath') return 1;
    if (normalized === 'laundry') return 2;
    if (normalized === 'pantry') return 3;
    if (normalized === 'other') return 4;
    return 5;
  };

  const findExistingSkuKeys = (sku: string): string[] => {
    const upper = normalizePrefinalSkuLabel(sku);
    if (!upper) return [];
    return Array.from(map.keys()).filter((existingKey) => existingKey.startsWith(`${upper}|`));
  };

  for (const item of passes[0] ?? []) {
    if (!item?.sku) continue;
    const key = keyOf(item);
    const normalizedSku = normalizePrefinalSkuLabel(item.sku);
    const directionalBase = isAmbiguousDirectionalUcSku(normalizedSku)
      ? stripDirectionalSuffix(normalizedSku)
      : '';
    const hasPlanTextEvidence = (planTextSkuCounts[normalizedSku] ?? 0) > 0
      || (directionalBase ? (planTextSkuCounts[directionalBase] ?? 0) > 0 : false);
    const hasAnyPlanTextEvidence = Object.keys(planTextSkuCounts).length > 0;

    // When the PDF has a usable embedded text layer, a full-page vision-only
    // token must be seen again in a detail crop before it enters the count.
    // This blocks fabricated labels made from nearby dimensions (DB6-91) while
    // still allowing genuinely visible OCR-only labels to be recovered by the
    // independent overlapping strip passes.
    if (hasAnyPlanTextEvidence && !hasPlanTextEvidence) {
      unconfirmedFull.set(key, { ...item });
      continue;
    }
    const existing = map.get(key);
    if (existing) {
      existing.quantity = Math.max(Number(existing.quantity) || 1, Number(item.quantity) || 1);
    } else {
      map.set(key, { ...item });
    }
  }

  for (const [key, item] of map.entries()) {
    recordQtyObservation(key, Number(item.quantity) || 1);
  }

  for (const items of passes.slice(1)) {
    const seenInThisStrip = new Set<string>();
    const passMaxQtyByKey = new Map<string, number>();

    for (const item of items) {
      if (!item?.sku) continue;
      const key = keyOf(item);
      const qty = Math.max(1, Number(item.quantity) || 1);
      const stats = stripStats.get(key) ?? { support: 0, maxQty: 0 };

      if (!seenInThisStrip.has(key)) {
        stats.support += 1;
      }
      stats.maxQty = Math.max(stats.maxQty, qty);
      stripStats.set(key, stats);
      passMaxQtyByKey.set(key, Math.max(passMaxQtyByKey.get(key) ?? 0, qty));

      const existing = map.get(key);
      if (existing) {
        existing.quantity = Math.max(Number(existing.quantity) || 1, qty);
        seenInThisStrip.add(key);
        continue;
      }

      const fullPageCandidate = unconfirmedFull.get(key);
      if (fullPageCandidate) {
        map.set(key, {
          ...fullPageCandidate,
          quantity: Math.max(Number(fullPageCandidate.quantity) || 1, qty),
        });
        unconfirmedFull.delete(key);
        seenInThisStrip.add(key);
        continue;
      }

      if (isHavSku(String(item.sku)) || isRoomFragileManufacturerSku(String(item.sku))) {
        const existingSkuKeys = findExistingSkuKeys(String(item.sku));
        if (existingSkuKeys.length === 1) {
          const existingSkuRow = map.get(existingSkuKeys[0]);
          if (existingSkuRow) {
            existingSkuRow.quantity = Math.max(Number(existingSkuRow.quantity) || 1, qty);
            seenInThisStrip.add(key);
            continue;
          }
        }
      }

      const candidate = stripOnly.get(key) ?? { item: { ...item }, support: 0, maxQty: 0 };
      if (!seenInThisStrip.has(key)) candidate.support += 1;
      candidate.maxQty = Math.max(candidate.maxQty, qty);
      stripOnly.set(key, candidate);
      seenInThisStrip.add(key);
    }

    for (const [key, qty] of passMaxQtyByKey.entries()) {
      recordQtyObservation(key, qty);
    }
  }

  const isStrongStripOnlySku = (sku: string): boolean => {
    const upper = String(sku || '').toUpperCase().trim();
    return /^(UC|BP|SCRIBE|APNL?-(?:DF|SDR))$/.test(upper)
      || /^(?:DWR|BF|FIL|CM|EP|FP|LR|RW|FSH|SCB|TEPF?|BP)\d(?:[A-Z0-9.\-\/]*)$/.test(upper)
      || /^(?:W|B|T|V|OC)\d{2,}[A-Z0-9.\-\/]*$/.test(upper)
      || /^[2-5]DB\d{2}[A-Z0-9\-]*$/.test(upper)
      // Filler-head base cabinets like B09FH, B06FH, B12FH, B15FH, B18FH —
      // very narrow rectangles drawn beside vanities; commonly only seen on a
      // single strip pass but always real when present.
      || /^B\d{1,2}FH$/.test(upper)
      || /^[A-Z]{2,8}\d[A-Z0-9\-\/]{2,}$/.test(upper);
  };

  const isShortAccessorySku = (sku: string): boolean => {
    const upper = String(sku || '').toUpperCase().trim();
    return /^(?:DWR|BF|WF|FIL|CM|EP|FP|LR|TK|TF|TEPF|APPRON|RW|FSH|SCB|BP)\d/i.test(upper)
      || /^APNL?-(?:DF|SDR)$/i.test(upper);
  };

  for (const [key, candidate] of stripOnly.entries()) {
    const sku = String(candidate.item?.sku || '');
    const accepted = candidate.support >= 2
      || (candidate.support >= 1 && isStrongStripOnlySku(sku))
      || (candidate.support >= 1 && isShortAccessorySku(sku));

    if (!accepted) continue;

    if (isHavSku(sku) || isRoomFragileManufacturerSku(sku)) {
      const existingSkuKeys = findExistingSkuKeys(sku);
      if (existingSkuKeys.length === 1) {
        const existingSkuRow = map.get(existingSkuKeys[0]);
        if (existingSkuRow) {
          existingSkuRow.quantity = Math.max(Number(existingSkuRow.quantity) || 1, candidate.maxQty);
          continue;
        }
      }
    }

    map.set(key, {
      ...candidate.item,
      quantity: Math.max(Number(candidate.item.quantity) || 1, candidate.maxQty),
    });
  }

  const keysBySku = new Map<string, string[]>();
  for (const [key, item] of map.entries()) {
    const normalizedSku = normalizePrefinalSkuLabel(item.sku);
    if (!normalizedSku) continue;
    const keys = keysBySku.get(normalizedSku) ?? [];
    keys.push(key);
    keysBySku.set(normalizedSku, keys);
  }

  for (const [sku, keys] of keysBySku.entries()) {
    if (keys.length !== 1) continue;

    const planTextCount = planTextSkuCounts[sku] ?? 0;
    if (planTextCount <= 0) continue;

    const key = keys[0];
    const existing = map.get(key);
    if (!existing) continue;

    const currentQty = Math.max(1, Number(existing.quantity) || 1);
    const support = stripStats.get(key)?.support ?? 0;
    const observedQtys = qtyObservations.get(key) ?? [currentQty];
    const reinforcingHighQtyPasses = observedQtys.filter((qty) => qty >= Math.max(2, currentQty - 1)).length;

    // Promote up: text layer shows one more than AI detected, with enough confidence
    const canPromoteByOne = planTextCount === currentQty + 1 && (currentQty >= 3 || support >= 3);
    if (canPromoteByOne) {
      existing.quantity = planTextCount;
    }

    // Cap down carefully:
    // - still trim obvious small overcounts (2 → 1)
    // - allow bigger quantities (3+) to survive ONLY when the higher count is reinforced
    //   by another pass at the same or nearly the same quantity
    // This blocks single-pass hallucinated qty=3 cases while preserving real repeated labels
    // like W2430B 3,2,1 where the plan-text cluster only saw one label.
    const hasReliableHighQtySupport = currentQty >= 3 && reinforcingHighQtyPasses >= 2;
    const shouldCapDown = currentQty > planTextCount
      && planTextCount >= 1
      && (currentQty <= 2 || !hasReliableHighQtySupport);
    if (shouldCapDown) {
      existing.quantity = planTextCount;
    }
  }

  const mergedRows = Array.from(map.values());
  const groupedDirectionalUc = new Map<string, ExtractedCabinetPassItem[]>();

  for (const row of mergedRows) {
    if (!isAmbiguousDirectionalUcSku(row.sku)) continue;
    const base = stripDirectionalSuffix(row.sku);
    const group = groupedDirectionalUc.get(base) ?? [];
    group.push(row);
    groupedDirectionalUc.set(base, group);
  }

  const collapsedBases = new Set<string>();
  const output: ExtractedCabinetPassItem[] = [];

  for (const row of mergedRows) {
    const normalizedSku = normalizePrefinalSkuLabel(row.sku);
    const base = stripDirectionalSuffix(row.sku);
    const group = groupedDirectionalUc.get(base) ?? [];

    if (isAmbiguousDirectionalUcSku(row.sku) && group.length >= 2) {
      const suffixes = new Set(group.map((item) => normalizePrefinalSkuLabel(item.sku).match(/-([LR])$/i)?.[1]));
      const hasLeftAndRight = suffixes.has('L') && suffixes.has('R');
      const qtysAreSingle = group.every((item) => Math.max(1, Number(item.quantity) || 1) === 1);
      const exactDirectionalCount = (planTextSkuCounts[`${base}-L`] ?? 0) + (planTextSkuCounts[`${base}-R`] ?? 0);
      const baseCount = planTextSkuCounts[base] ?? 0;
      const totalDirectionalEvidence = exactDirectionalCount + baseCount;

      if (hasLeftAndRight && qtysAreSingle && totalDirectionalEvidence <= 1) {
        if (!collapsedBases.has(base)) {
          const preferred = group.reduce((best, current) => {
            if (!best) return current;
            return roomPriorityForDirectionalCollapse(String(current.room || 'Kitchen')) < roomPriorityForDirectionalCollapse(String(best.room || 'Kitchen'))
              ? current
              : best;
          }, group[0]);

          output.push({
            ...preferred,
            sku: `${base}-`,
            quantity: Math.max(1, baseCount),
          });
          collapsedBases.add(base);
        }
        continue;
      }
    }

    if (!collapsedBases.has(base) || !isAmbiguousDirectionalUcSku(normalizedSku)) {
      output.push(row);
    }
  }

  return output;
}
// Cabinet family prefixes that can start a new label glued onto the previous one.
const GLUED_SKU_PREFIXES = 'WA|WDC|WC|WR|W|TP|P|BLW|BLB|BRW|BP|SCB|SB|DB|LSB|LS|CB|EB|OC|RW|B|UC|UB|TEP|TEPF|TF|TC|PT|UT|VSB|VSD|VDB|VDC|VB|VD|VS|V|BF|WF|FSH|FIL';
const GLUED_SPLIT_RE = new RegExp(`(?<=\\d|\\d[LR])(?=(?:${GLUED_SKU_PREFIXES})\\d)|(?<=[A-Z])(?=[2-5]DB\\d)`, 'g');

/**
 * Split labels that were read as one string, e.g. "W12361W183612WA24243612L"
 * → ["W12361", "W183612", "WA24243612L"]. A new label starts wherever a digit
 * is immediately followed by a cabinet prefix and another digit.
 */
export function splitGluedPrefinalSkus(sku: string): string[] {
  const value = String(sku || '').trim();
  if (!value || /[\s/]/.test(value)) return [value];
  // "TF2490.TF390" / "W3012,B18" — two labels joined by punctuation.
  const punct = value.split(/[.,;]+(?=[A-Z]{1,6}\d)/i).filter(Boolean);
  if (punct.length > 1) return punct.flatMap(splitGluedPrefinalSkus);
  const raw = value.split(GLUED_SPLIT_RE).filter(Boolean);
  // A leading piece with no letters is a multiplier/count (e.g. "3DB21"), not its own SKU.
  const parts: string[] = [];
  for (const piece of raw) {
    if (parts.length && !/[A-Z]/i.test(parts[parts.length - 1])) parts[parts.length - 1] += piece;
    else parts.push(piece);
  }
  return parts.length > 1 ? parts : [value];
}

export function expandGluedPrefinalItems<T extends { sku?: unknown }>(items: T[]): T[] {
  return items.flatMap((item) => splitGluedPrefinalSkus(String(item?.sku ?? '')).map((part, i, all) =>
    all.length > 1 ? { ...item, sku: part } : item));
}

// AI-added accessory lines that are never printed as plan labels.
const LOCK_EXEMPT_RE = /^(TK\d|TKB|TKRUN|CM\d|LR\d|SM\d|SCRIBE|TF3X96|APNL?-)/i;

/** Every label-like token printed on the page text layer (glued tokens split). */
export function collectPlanTextSkuTokens(pageText: string): Set<string> {
  const tokens = new Set<string>();
  const upper = String(pageText || '').toUpperCase();
  for (const m of upper.matchAll(/(?:\d(?=[A-Z]))?[A-Z]{1,8}\d[A-Z0-9.\-\/]*/g)) {
    for (const piece of splitGluedPrefinalSkus(m[0].replace(/[.\-]+$/, ''))) {
      const norm = normalizePrefinalSkuLabel(piece);
      if (norm.length >= 3 && !APPLIANCE_RE.test(norm)) tokens.add(norm);
    }
  }
  return tokens;
}

/**
 * When the page has a real text layer, every cabinet label must exist on it.
 * Glued labels are split, a truncated/partial label snaps to the ONE printed
 * label that contains it (P249024 → TP249024, W12361 → W123612L), and labels
 * with no printed match (W12, W18, TF2490) are dropped.
 */
export function lockPrefinalItemsToPlanText<T extends ExtractedCabinetPassItem>(items: T[], pageText: string): T[] {
  const expanded = expandGluedPrefinalItems(items);
  const tokens = collectPlanTextSkuTokens(pageText);
  if (tokens.size < 3) return expanded;
  const tokenList = Array.from(tokens);
  const out = new Map<string, T>();
  for (const item of expanded) {
    const sku = normalizePrefinalSkuLabel(item?.sku);
    if (!sku) continue;
    let resolved: string | null = null;
    if (tokens.has(sku) || LOCK_EXEMPT_RE.test(sku)) resolved = sku;
    else if (sku.length >= 5 && /\d{3,}/.test(sku)) {
      const candidates = tokenList.filter((t) => t !== sku && (t.startsWith(sku) || t.endsWith(sku)));
      if (candidates.length === 1) resolved = candidates[0];
    }
    if (!resolved) continue;
    const key = `${resolved}|${String(item.room || 'Kitchen')}`;
    const prev = out.get(key);
    if (prev) prev.quantity = Math.max(Number(prev.quantity) || 1, Number(item.quantity) || 1);
    else out.set(key, { ...item, sku: resolved });
  }
  return Array.from(out.values());
}

/** Wall / Base / Tall / Vanity / Accessory from the label's family prefix. */
export function classifyPrefinalSkuLabel(value: unknown): string {
  const sku = normalizePrefinalSkuLabel(value);
  if (!sku) return 'Base';
  if (/^(BLW|BRW)/.test(sku)) return 'Wall';
  if (/^(RW|WR|W|WDC|UB|WC|OH|SCW)\d/.test(sku)) return 'Wall';
  if (/^(HAW|HAWDC)\d/.test(sku)) return 'Wall';
  if (/^HCW\d/.test(sku)) return 'Wall';
  if (/^HW\d/.test(sku)) return 'Wall';
  // Tall PANELS print a height only (TP90) or a near-zero width (TP019024); a tall cabinet
  // prints a real width first (TP249024). Panels must not add width to toe kick.
  if (/^TP(?:\d{2,3}|0[01]\d{4})$/.test(sku)) return 'Accessory';
  if (/^TP\d{4,}/.test(sku)) return 'Tall';
  if (/^(T|UT|TC|PT|PTC|UC)(\d|$)/.test(sku)) return 'Tall';
  if (/^OC\d/.test(sku)) return 'Tall';
  if (/^(HALC|HAUC|HCUC|HCYC)\d/.test(sku)) return 'Tall';
  if (/^(VF|VFIL)\d/.test(sku)) return 'Accessory';
  if (/^(V|VB|VD|VDB|VDC|VSB|VSD|VS|VBD|VC|VSBFD)\d/.test(sku)) return 'Vanity';
  if (/^(HAV|HAVDB)\d/.test(sku)) return 'Vanity';
  if (/^(BP|SCRIBE|DWR[LR])$/.test(sku)) return 'Accessory';
  if (/^(FIL|BF|WF|BFFIL|WFFIL|TK|TKRUN|CM|LR|EP|FP|DWR|TF|APPRON|UREP|REP|FSH|TEPF|TEP|PBP|BEPF|BEP|WEP)\d/.test(sku)) return 'Accessory';
  return 'Base';
}

/**
 * The page's own printed labels are the minimum count. On a page with a real text layer,
 * every label printed in the plan area must appear at least as many times as it is printed:
 * a label read once but printed twice becomes 2, and a printed label the reader skipped is
 * added. Counts are never lowered here (a "3x" multiplier label prints once). A new or
 * raised row takes the room of the nearest label whose room is already known.
 */
/** Without printed text to check against, the same label reported in two rooms is one cabinet read twice. */
function collapseRoomDuplicates<T extends ExtractedCabinetPassItem>(items: T[]): T[] {
  const best = new Map<string, T>();
  for (const item of items) {
    const sku = normalizePrefinalSkuLabel(item?.sku);
    const prev = best.get(sku);
    if (!prev || (Number(item.quantity) || 1) > (Number(prev.quantity) || 1)) best.set(sku, item);
  }
  return items.filter(item => best.get(normalizePrefinalSkuLabel(item?.sku)) === item);
}

export function reconcilePrefinalItemsWithPlanText<T extends ExtractedCabinetPassItem>(items: T[], textItems: PositionedPdfTextItem[]): T[] {
  if (!items.length) return items; // fixture-only pages stay empty
  // A plain floor plan prints each cabinet once, so every printed label counts, including
  // a bathroom drawn apart from the kitchen. When most labels are printed twice or more the
  // sheet repeats its views (plan + elevations), and only the main plan area is counted.
  const all = allSkuOccurrences(textItems);
  const printed = countOccurrences(all);
  const distinct = Object.keys(printed);
  if (distinct.length < 3) return collapseRoomDuplicates(items);
  const repeated = distinct.filter(sku => printed[sku] >= 2).length;
  const repeatsViews = distinct.length >= 6 && repeated / distinct.length >= 0.7;
  const occurrences = repeatsViews ? clusterPlanOccurrences(all) : all;

  const out: T[] = items.map(item => ({ ...item }));
  const rowsBySku = new Map<string, T[]>();
  for (const row of out) {
    const sku = normalizePrefinalSkuLabel(row.sku);
    if (!sku) continue;
    rowsBySku.set(sku, [...(rowsBySku.get(sku) ?? []), row]);
  }
  const roomOf = (row: T) => String(row.room || 'Kitchen');
  const anchors: Array<SkuOccurrence & { room: string }> = [];
  for (const o of occurrences) {
    const rooms = new Set((rowsBySku.get(o.sku) ?? []).map(roomOf));
    if (rooms.size === 1) anchors.push({ ...o, room: [...rooms][0] });
  }
  const inferRoom = (o: SkuOccurrence): string => {
    let best: { room: string; d: number } | null = null;
    for (const a of anchors) {
      if (a.sku === o.sku) continue;
      const d = (a.x - o.x) ** 2 + (a.y - o.y) ** 2;
      if (!best || d < best.d) best = { room: a.room, d };
    }
    const isVanity = classifyPrefinalSkuLabel(o.sku) === 'Vanity';
    // A vanity is never a kitchen cabinet, whatever label happens to sit nearest.
    if (best && !(isVanity && best.room === 'Kitchen')) return best.room;
    return isVanity ? 'Bath' : 'Kitchen';
  };

  const bySku = new Map<string, SkuOccurrence[]>();
  for (const o of occurrences) bySku.set(o.sku, [...(bySku.get(o.sku) ?? []), o]);

  // Vanities first: once placed, they tell the fillers and panels beside them which room they are in.
  const ordered = [...bySku.entries()].sort(([a], [b]) =>
    Number(classifyPrefinalSkuLabel(b) === 'Vanity') - Number(classifyPrefinalSkuLabel(a) === 'Vanity'));
  for (const [sku, occs] of ordered) {
    const rows = rowsBySku.get(sku) ?? [];
    const wasMissing = rows.length === 0;
    const existing = rows.reduce((sum, r) => sum + Math.max(1, Number(r.quantity) || 1), 0);
    let deficit = occs.length - existing;
    if (deficit < 0 && rows.length > 1) {
      // Reported in several rooms but printed fewer times: one label read into two rooms.
      const top = rows.reduce((m, r) => Math.max(m, Math.max(1, Number(r.quantity) || 1)), 0);
      if (top > occs.length) {
        // A multiplier label ("3x") prints once: keep the row that carries it.
        const keep = rows.find(r => Math.max(1, Number(r.quantity) || 1) === top);
        for (const r of rows) if (r !== keep) r.quantity = 0;
      } else {
        const byRoom = new Map<string, number>();
        for (const o of occs) byRoom.set(inferRoom(o), (byRoom.get(inferRoom(o)) ?? 0) + 1);
        for (const r of rows) { r.quantity = byRoom.get(roomOf(r)) ?? 0; byRoom.delete(roomOf(r)); }
        const first = rows.find(r => Number(r.quantity) > 0) ?? rows[0];
        for (const n of byRoom.values()) first.quantity = Number(first.quantity) + n;
      }
      continue;
    }
    if (deficit <= 0) continue;

    const printedByRoom = new Map<string, number>();
    for (const o of occs) {
      const room = inferRoom(o);
      printedByRoom.set(room, (printedByRoom.get(room) ?? 0) + 1);
    }
    const gaps = [...printedByRoom.entries()]
      .map(([room, printed]) => {
        const row = rows.find(r => roomOf(r) === room);
        return { room, row, gap: printed - (row ? Math.max(1, Number(row.quantity) || 1) : 0) };
      })
      .filter(g => g.gap > 0)
      .sort((a, b) => b.gap - a.gap);
    const raise = (room: string, row: T | undefined, by: number) => {
      if (row) row.quantity = Math.max(1, Number(row.quantity) || 1) + by;
      else {
        const created = { sku, type: classifyPrefinalSkuLabel(sku), room, quantity: by } as unknown as T;
        out.push(created);
        rows.push(created);
        rowsBySku.set(sku, rows);
      }
    };
    for (const g of gaps) {
      if (deficit <= 0) break;
      const by = Math.min(g.gap, deficit);
      raise(g.room, g.row ?? rows.find(r => roomOf(r) === g.room), by);
      deficit -= by;
    }
    if (deficit > 0) raise(rows[0] ? roomOf(rows[0]) : inferRoom(occs[0]), rows[0], deficit);
    if (wasMissing) {
      const rooms = new Set(rows.map(roomOf));
      if (rooms.size === 1) for (const o of occs) anchors.push({ ...o, room: [...rooms][0] });
    }
  }
  // Labels that are not printed (added toe kick, crown) still collapse a two-room repeat.
  const unprinted = collapseRoomDuplicates(out.filter(r => !bySku.has(normalizePrefinalSkuLabel(r.sku))));
  return out.filter(r => Number(r.quantity) > 0 && (bySku.has(normalizePrefinalSkuLabel(r.sku)) || unprinted.includes(r)));
}
