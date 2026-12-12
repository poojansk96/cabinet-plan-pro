import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// ── AI Call Helper (supports structured JSON output) ──

async function callGemini(
  apiKey: string,
  model: string,
  pageImage: string,
  prompt: string,
  temperature = 0.1,
  maxTokens = 8192,
  responseSchema?: any,
): Promise<any> {
  // Model fallback: try primary model 3 times, then fallback model 3 times
  const MODELS = [model, "gemini-3.1-flash-lite-preview"];
  const MAX_RETRIES = 3;
  let response: Response | null = null;

  const genConfig: any = { temperature, maxOutputTokens: maxTokens };
  if (responseSchema) {
    genConfig.responseMimeType = "application/json";
    genConfig.responseSchema = responseSchema;
  }

  for (const currentModel of MODELS) {
    let modelSucceeded = false;

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${currentModel}:generateContent?key=${apiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [
                { inlineData: { mimeType: "image/jpeg", data: pageImage } },
                { text: prompt },
              ]}],
              generationConfig: genConfig,
            }),
          },
        );
      } catch (fetchErr) {
        console.error(`AI fetch error [${currentModel}] (attempt ${attempt + 1}):`, fetchErr);
        if (attempt < MAX_RETRIES - 1) { await new Promise(r => setTimeout(r, 2000 * (attempt + 1))); continue; }
        break; // Try next model
      }

      if (response.status === 429) {
        console.warn(`AI rate limited (429) [${currentModel}], attempt ${attempt + 1}/${MAX_RETRIES}`);
        response = null;
        if (attempt < MAX_RETRIES - 1) { await new Promise(r => setTimeout(r, 8000 * (attempt + 1))); continue; }
        throw new Error("rate_limit"); // Rate limit affects all models, don't fallback
      }
      if (response.status === 503 || response.status === 500) {
        console.warn(`AI unavailable (${response.status}) [${currentModel}], attempt ${attempt + 1}/${MAX_RETRIES}`);
        response = null;
        if (attempt < MAX_RETRIES - 1) { await new Promise(r => setTimeout(r, 3000 * (attempt + 1))); continue; }
        console.log(`${currentModel} failed after ${MAX_RETRIES} retries, trying fallback...`);
        break; // Try next model
      }
      modelSucceeded = true;
      break;
    }

    if (modelSucceeded && response) break;
  }

  if (!response) throw new Error("AI model temporarily unavailable");
  if (response.status === 402) throw new Error("credits");
  if (!response.ok) {
    const errText = await response.text();
    console.error("AI gateway error:", response.status, errText);
    throw new Error(`AI error: ${response.status}`);
  }

  const aiData = await response.json();
  const text = aiData.candidates?.[0]?.content?.parts?.[0]?.text ?? "";

  // If structured output was requested, parse directly
  if (responseSchema) {
    try { return JSON.parse(text); } catch {
      // Fallback: strip markdown fences
      const cleaned = text.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();
      try { return JSON.parse(cleaned); } catch {
        console.warn("Structured output parse failed, attempting truncated JSON recovery...");
        // ── Truncated JSON recovery ──
        // The AI sometimes returns truncated JSON. Try to recover complete item objects.
        const itemRegex = /\{\s*"sku"\s*:\s*"([^"]+)"\s*,\s*"type"\s*:\s*"([^"]+)"\s*,\s*"room"\s*:\s*"([^"]+)"\s*,\s*"quantity"\s*:\s*(\d+)\s*\}/g;
        const recoveredItems: any[] = [];
        let match;
        while ((match = itemRegex.exec(text)) !== null) {
          recoveredItems.push({ sku: match[1], type: match[2], room: match[3], quantity: parseInt(match[4]) });
        }
        if (recoveredItems.length > 0) {
          console.log(`Recovered ${recoveredItems.length} items from truncated response`);
          // Also try to extract unitTypeName if present
          const unitTypeMatch = text.match(/"unitTypeName"\s*:\s*"([^"]+)"/);
          return { items: recoveredItems, unitTypeName: unitTypeMatch ? unitTypeMatch[1] : null };
        }
        console.error("No items recovered from truncated response:", text.slice(0, 300));
        return {};
      }
    }
  }

  return text;
}

// ── Dialagram (Qwen) helper — returns parsed JSON when expectStructured=true ──
const DIALAGRAM_BASE_URL = "https://www.dialagram.me/router/v1";

async function callDialagram(
  apiKey: string,
  model: string,
  pageImage: string,
  prompt: string,
  temperature = 0.2,
  maxTokens = 8192,
  expectStructured = false,
): Promise<any> {
  const MAX_RETRIES = 3;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    let response: Response | null = null;
    try {
      response = await fetch(`${DIALAGRAM_BASE_URL}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json", "Authorization": `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature,
          max_tokens: maxTokens,
          stream: false,
          messages: [
            { role: "system", content: "You are a vision AI that analyzes 2020 Design shop drawings provided as images. Always inspect the attached image. Never claim no image was uploaded — the image is always attached. When asked for JSON output, respond with ONLY valid JSON, no markdown fences." },
            { role: "user", content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: `data:image/jpeg;base64,${pageImage}` } },
            ]},
          ],
        }),
      });
    } catch (fetchErr) {
      console.error(`Dialagram fetch error (attempt ${attempt + 1}):`, fetchErr);
      if (attempt < MAX_RETRIES - 1) { await new Promise(r => setTimeout(r, 2000 * (attempt + 1))); continue; }
      throw new Error("AI model temporarily unavailable");
    }
    if (response.status === 429) throw new Error("rate_limit");
    if (response.status === 402) throw new Error("credits");
    if ((response.status === 503 || response.status === 500) && attempt < MAX_RETRIES - 1) {
      await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    if (!response.ok) {
      const errText = await response.text();
      console.error("Dialagram error:", response.status, errText.slice(0, 300));
      throw new Error(`AI error: ${response.status}`);
    }
    const raw = await response.text();
    const trimmed = raw.trim();
    let text = "";
    if (trimmed.startsWith("{")) {
      try {
        const data = JSON.parse(trimmed);
        text = data.choices?.[0]?.message?.content ?? "";
      } catch {
        throw new Error("Dialagram parse failed");
      }
    } else if (trimmed.startsWith("data:")) {
      for (const line of raw.split("\n")) {
        const l = line.trim();
        if (!l.startsWith("data:")) continue;
        const payload = l.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const chunk = JSON.parse(payload);
          text += chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content ?? "";
        } catch {}
      }
    }
    if (!text) throw new Error("Dialagram empty response");

    if (!expectStructured) return text;

    const cleaned = text.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();
    try { return JSON.parse(cleaned); } catch {
      const itemRegex = /\{\s*"sku"\s*:\s*"([^"]+)"\s*,\s*"type"\s*:\s*"([^"]+)"\s*,\s*"room"\s*:\s*"([^"]+)"\s*,\s*"quantity"\s*:\s*(\d+)\s*\}/g;
      const recoveredItems: any[] = [];
      let match;
      while ((match = itemRegex.exec(text)) !== null) {
        recoveredItems.push({ sku: match[1], type: match[2], room: match[3], quantity: parseInt(match[4]) });
      }
      const unitTypeMatch = text.match(/"unitTypeName"\s*:\s*"([^"]+)"/);
      if (recoveredItems.length > 0) {
        return { items: recoveredItems, unitTypeName: unitTypeMatch ? unitTypeMatch[1] : null };
      }
      console.error("Dialagram JSON parse failed, raw:", text.slice(0, 300));
      return { items: [] };
    }
  }
  throw new Error("AI model temporarily unavailable");
}

// ── OpenAI (GPT-5.6 Sol) direct API ──
async function callOpenAI(
  apiKey: string,
  model: string,
  pageImage: string,
  prompt: string,
  maxTokens = 8192,
  expectStructured = false,
  reasoningEffort: "none" | "medium" = "none",
): Promise<any> {
  const MAX_RETRIES = 2;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    let response: Response | null = null;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 75_000);
    try {
      response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          // GPT-5 family: no temperature / max_tokens allowed
          max_completion_tokens: maxTokens,
          reasoning_effort: reasoningEffort,
          ...(expectStructured ? { response_format: { type: "json_object" } } : {}),
          messages: [
            { role: "system", content: "You are a vision AI that analyzes 2020 Design / ProKitchen shop drawings provided as images. Always inspect the attached image. When asked for JSON output, respond with ONLY valid json, no markdown fences." },
            { role: "user", content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: `data:image/jpeg;base64,${pageImage}` } },
            ]},
          ],
        }),
      });
    } catch (fetchErr) {
      console.error(`OpenAI fetch error (attempt ${attempt + 1}):`, fetchErr);
      if (fetchErr instanceof DOMException && fetchErr.name === "AbortError") {
        throw new Error("AI request timed out");
      }
      if (attempt < MAX_RETRIES - 1) { await new Promise(r => setTimeout(r, 2000 * (attempt + 1))); continue; }
      throw new Error("AI model temporarily unavailable");
    } finally {
      clearTimeout(timeoutId);
    }
    if (response.status === 429) throw new Error("rate_limit");
    if (response.status === 402) throw new Error("credits");
    if (response.status >= 500 && attempt < MAX_RETRIES - 1) {
      await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    if (!response.ok) {
      const errText = await response.text();
      console.error("OpenAI API error:", response.status, errText.slice(0, 400));
      throw new Error(`AI error: ${response.status}`);
    }
    const data = await response.json();
    const text: string = data.choices?.[0]?.message?.content ?? "";
    if (!text) throw new Error("OpenAI empty response");
    if (!expectStructured) return text;
    const cleaned = text.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```\s*$/i, "").trim();
    try { return JSON.parse(cleaned); } catch {
      console.error("OpenAI JSON parse failed, raw:", text.slice(0, 300));
      return { items: [] };
    }
  }
  throw new Error("AI model temporarily unavailable");
}

// ── AI router ──
async function callAI(
  provider: "gemini" | "dialagram" | "openai",
  geminiKey: string | undefined,
  dialagramKey: string | undefined,
  geminiModel: string,
  qwenModel: string,
  pageImage: string,
  prompt: string,
  temperature: number,
  maxTokens: number,
  responseSchema?: any,
  openaiKey?: string,
  openaiModel = "gpt-5.6-sol",
  openaiReasoningEffort: "none" | "medium" = "none",
): Promise<any> {
  if (provider === "dialagram") {
    if (!dialagramKey) throw new Error("DIALAGRAM_API_KEY not configured");
    return callDialagram(dialagramKey, qwenModel, pageImage, prompt, temperature, maxTokens, !!responseSchema);
  }
  if (provider === "openai") {
    if (!openaiKey) throw new Error("OPENAI_API_KEY not configured");
    return callOpenAI(openaiKey, openaiModel, pageImage, prompt, maxTokens, !!responseSchema, openaiReasoningEffort);
  }
  if (!geminiKey) throw new Error("GEMINI_API_KEY not configured");
  return callGemini(geminiKey, geminiModel, pageImage, prompt, temperature, maxTokens, responseSchema);
}


// ── SKU Helpers ──

const SKU_PATTERN = /(?:(?<![0-9])[2-5]DB|\b(?:WR|BP|DB|SB|SCB|SCW|CB|EB|OC|LS|LSB|RW|W|WDC|UB|WC|OH|BLB|BLW|BRW|TEPF|TEP|T|TF|UT|TC|PT|PTC|UC|VSB|VSD|VS|V|VB|VD|VDB|VDC|FIL|BF|WF|FSH|BFFIL|WFFIL|TK|TKRUN|CM|LR|EP|FP|DWR|HA|HAV|HAVDB|HAUC|HALC|HAL|HAB|HADB|HABLB|HAOC|HASB|HACB|HAEB|HALS|HALSB|HAWDC|HAW|SA|SV|APPRON|UREP|REP|HCOC|HCUC|HCYC|HCDB|HCLS|HCBMW|HCBM|HCB|HC|HWSB|HWS|HW|HSS|HS|F|B))\d[\w.\-\/]*(?:\((?:SPLIT)\)|\[(?:SPLIT)\]|_SPLIT)?/gi;
const SPACED_SKU_PATTERN = /\b(BP|SCB|SCW|RW|FSH|TEPF|TEP|TF|W|B|SB|BF|WF)\s+(\d[\w.\-\/]*)\b/gi;
// Generic cabinet/accessory fallback for unknown prefixes: 1-6 letters + a 2+ digit dimension
// cluster + a trailing letter suffix (e.g. SCW244213R, B24R, W334213BD). Requiring a trailing
// letter avoids capturing architectural sheet numbers (A101, S200). Appliances stay excluded by APPLIANCE_RE.
const GENERIC_SKU_PATTERN = /\b[A-Z]{1,6}\d{2,}[\w.\-\/]*[A-Z]\b/gi;
// Secondary pattern for APPRON with space before dimensions (e.g. "APPRON 59X21")
const APPRON_DIM_PATTERN = /\bAPPRON\s+(\d+X\d+)\b/gi;
const APPLIANCE_RE = /^(REF|REFRIG|REFRIGERATOR|DW(?!R)|DDW|DISHWASHER|DISHW|RANGE|HOOD|MICRO|OTR|OVEN|COOK|STOVE|MW|WM|WASHER|DRYER|FREEZER|WINE|ICE|TRASH|COMPACT|SINK|FAN|VENT|DISP|CKT)/i;
// Relaxed: accept any 1-8 letter prefix followed by a digit (catches manufacturer-specific SKUs like HAV, HALC)
// "3DB12" = 3-drawer base 12" — a real SKU that starts with its drawer count.
const SKU_PREFIX_RE = /^(?:[2-5](?=DB\d))?[A-Z]{1,8}\d/i;
const NO_DIGIT_OK = /^(BP|SCRIBE|UC|APNL?-(?:DF|SDR)|DWR[LR])$/i;
const SHORT_ACCESSORY_STRIP_SKU_RE = /^(?:DWR|BF|FIL|CM|EP|FP|LR|RW|FSH|SCB|TEPF?|BP)\d(?:[A-Z0-9.\-\/]*)$/i;
const STRONG_STRIP_SKU_RE = /^(?:UC|BP|SCRIBE|APNL?-(?:DF|SDR)|APPRON|UREP|REP|(?:DWR|BF|FIL|CM|EP|FP|LR|RW|FSH|SCB|TEPF?|BP)\d(?:[A-Z0-9.\-\/]*)|(?:W|B|T|V|OC)\d{2,}[A-Z0-9.\-\/]*|[A-Z]{2,8}\d[A-Z0-9.\-\/]{2,})$/i;
const SPLIT_SUFFIX_RE = /(?:\((?:SPLIT)\)|\[(?:SPLIT)\]|_SPLIT)$/i;

function normalizeSkuLabel(value: string): string {
  return String(value || '')
    .toUpperCase()
    .trim()
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, '')
    .replace(/-+$/, ''); // Strip trailing hyphens (truncated/hidden labels)
}

function stripSplitSuffix(value: string): string {
  return normalizeSkuLabel(value).replace(SPLIT_SUFFIX_RE, '');
}

function isDirectionalVariantSku(value: string): boolean {
  return /-[LR]$/i.test(normalizeSkuLabel(value));
}

function stripDirectionalSuffix(value: string): string {
  return normalizeSkuLabel(value).replace(/-[LR]$/i, '');
}

function isDimensionUcSku(value: string): boolean {
  return /^UC\d+X\d+(?:-[LR])?$/i.test(normalizeSkuLabel(value));
}

function isValidSku(s: string): boolean {
  const upper = s.toUpperCase().trim();
  if (!upper || upper.length < 2) return false;
  if (APPLIANCE_RE.test(upper)) return false;
  if (/^UNIT\b/i.test(upper) || /^ELEV/i.test(upper) || /^FLOOR/i.test(upper) || /^TYPE\s/i.test(upper)) return false;
  if (upper.includes('/') && !(/^(BLB|BLW|BRW|HABLB)\d/i.test(upper))) return false;
  // Reject bare dimension suffixes like "X84", "X96" — these are WxH tails, not real SKUs
  if (/^X\d+$/i.test(upper)) return false;
  // Reject 2-char single-letter-prefix + single-digit SKUs (e.g. "B1", "W1", "T1", "V1")
  // These are almost always type codes from title blocks (e.g. "2BR TYPE B1"), not real cabinet SKUs.
  // Real cabinet SKUs have at least 2 digits after the prefix (B09, B12, W12, etc.) or multi-letter prefixes (BF3, DWR1).
  if (/^[A-Z]\d$/i.test(upper)) return false;
  return SKU_PREFIX_RE.test(upper);
}

// Returns whitelist + generic-fallback SKU tokens, deduped by character position so the same
// substring isn't counted twice (longer/more-specific match wins on overlap).
function digitSkuTokens(pageText: string): string[] {
  const hits: { value: string; start: number; end: number }[] = [];
  for (const pattern of [SKU_PATTERN, GENERIC_SKU_PATTERN]) {
    for (const m of pageText.matchAll(new RegExp(pattern.source, 'gi'))) {
      const start = m.index ?? 0;
      hits.push({ value: m[0], start, end: start + m[0].length });
    }
  }
  hits.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const out: string[] = [];
  let lastEnd = -1;
  for (const hit of hits) {
    if (hit.start >= lastEnd) {
      out.push(...splitGluedTextToken(hit.value));
      lastEnd = hit.end;
    }
  }
  return out;
}

// Labels printed touching each other ("B12-R3DB12", "3DB12B09-R", "W1236LW3036") split
// where a new cabinet prefix + digit starts. A leading digit-only piece stays attached
// ("3" + "DB12" -> "3DB12", the 3-drawer base).
const GLUED_TEXT_PREFIXES = 'WA|WDC|WC|WR|W|TP|BLW|BLB|BRW|BP|SCB|SB|DB|LSB|LS|CB|EB|OC|RW|B|UC|UB|TEPF|TEP|TF|TC|PT|UT|VSB|VSD|VDB|VDC|VB|VD|VS|V|BF|WF|FSH|FIL';
const GLUED_TEXT_SPLIT_RE = new RegExp(`(?<=\\d|\\d[LR])(?=(?:${GLUED_TEXT_PREFIXES})\\d)|(?<=[A-Z])(?=[2-5]DB\\d)`, 'gi');
function splitGluedTextToken(value: string): string[] {
  const raw = value.split(GLUED_TEXT_SPLIT_RE).filter(Boolean);
  const parts: string[] = [];
  for (const piece of raw) {
    if (parts.length && !/[A-Z]/i.test(parts[parts.length - 1])) parts[parts.length - 1] += piece;
    else parts.push(piece);
  }
  return parts.length > 1 ? parts : [value];
}

function extractSkusFromText(pageText: string): string[] {
  if (!pageText) return [];
  const matches = digitSkuTokens(pageText);
  const spacedMatches = Array.from(pageText.matchAll(SPACED_SKU_PATTERN), ([, prefix, suffix]) => `${prefix}${suffix}`);
  const noDigitMatches = pageText.match(/\b(BP(?!\s*\d)|SCRIBE|UC|APNL?-(?:DF|SDR))\b/gi) || [];
  // Catch APPRON with space before dimensions (e.g. "APPRON 59X21")
  const appronMatches: string[] = [];
  let appM: RegExpExecArray | null;
  const appRe = /\bAPPRON\s+(\d+X\d+)\b/gi;
  while ((appM = appRe.exec(pageText)) !== null) {
    appronMatches.push(`APPRON${appM[1]}`); // normalize to no-space form
  }
  const skus = new Set<string>();

  for (const m of [...matches, ...spacedMatches, ...noDigitMatches, ...appronMatches]) {
    const upper = normalizeSkuLabel(m);
    if (APPLIANCE_RE.test(upper)) continue;
    if (/^UNIT\b/i.test(upper) || /^ELEV/i.test(upper) || /^FLOOR/i.test(upper) || /^TYPE\s/i.test(upper)) continue;
    if (!isValidSku(upper) && !NO_DIGIT_OK.test(upper)) continue;
    skus.add(upper);
  }

  return [...skus];
}

function countSkusFromText(pageText: string): Record<string, number> {
  const counts: Record<string, number> = {};
  if (!pageText) return counts;

  const matches = digitSkuTokens(pageText);
  const spacedMatches = Array.from(pageText.matchAll(SPACED_SKU_PATTERN), ([, prefix, suffix]) => `${prefix}${suffix}`);
  const noDigitMatches = pageText.match(/\b(BP(?!\s*\d)|SCRIBE|UC|APNL?-(?:DF|SDR))\b/gi) || [];
  // Catch APPRON with space before dimensions
  const appronMatches: string[] = [];
  let appM2: RegExpExecArray | null;
  const appRe2 = /\bAPPRON\s+(\d+X\d+)\b/gi;
  while ((appM2 = appRe2.exec(pageText)) !== null) {
    appronMatches.push(`APPRON${appM2[1]}`);
  }

  for (const m of [...matches, ...spacedMatches, ...noDigitMatches, ...appronMatches]) {
    const upper = normalizeSkuLabel(m);
    if (APPLIANCE_RE.test(upper)) continue;
    if (/^UNIT\b/i.test(upper) || /^ELEV/i.test(upper) || /^FLOOR/i.test(upper) || /^TYPE\s/i.test(upper)) continue;
    if (!isValidSku(upper) && !NO_DIGIT_OK.test(upper)) continue;
    counts[upper] = (counts[upper] ?? 0) + 1;
  }

  return counts;
}

function classifySku(sku: string): string {
  const normalizedSku = normalizeSkuLabel(sku);
  if (/^(BLB|BLW|BRW)/i.test(normalizedSku)) return "Wall";
  if (/^(RW|WR|W|WDC|UB|WC|OH|SCW)\d/i.test(normalizedSku)) return "Wall";
  if (/^(HAW|HAWDC)\d/i.test(normalizedSku)) return "Wall";
  if (/^HCW\d/i.test(normalizedSku)) return "Wall";
  if (/^HW\d/i.test(normalizedSku)) return "Wall";
  if (/^(T|UT|TC|PT|PTC|UC)(\d|$)/i.test(normalizedSku)) return "Tall";
  if (/^OC\d/i.test(normalizedSku)) return "Tall";
  if (/^(HALC|HAUC|HCUC|HCYC)\d/i.test(normalizedSku)) return "Tall";
  if (/^(VSB|VSD|VS|V|VB|VD|VDB|VDC)\d/i.test(normalizedSku)) return "Vanity";
  if (/^(HAV|HAVDB)\d/i.test(normalizedSku)) return "Vanity";
  if (/^F\d+[A-Z]?$/i.test(normalizedSku)) return "Accessory"; // filler tags like F3, F34, F342 (3" x 42")
  if (/^(BP|SCRIBE|UC|APNL?-(?:DF|SDR))$/i.test(normalizedSku)) return "Accessory";
  if (/^(FIL|BF|WF|FSH|BFFIL|WFFIL|TK|TKRUN|CM|LR|EP|FP|DWR|TF|TEPF|APPRON|UREP|REP|BP)\d/i.test(normalizedSku)) return "Accessory";
  if (/^(SCB|HABLB|HAB|HADB|HAOC|HASB|HACB|HAEB|HALS|HALSB|HCDB|HCLS|HWSB|HWS)\d/i.test(normalizedSku)) return "Base";
  return "Base";
}

// Dimension-pattern SKU: prefix + digits + X + digits (e.g., UC15X84, TF3X96, HCUC15X8)
const DIMENSION_SKU_RE = /^[A-Z]{1,8}\d+X\d+/i;

function trySplitConcatenatedSku(rawSku: string, knownTextSkus: string[] = []): string[] | null {
  const sku = normalizeSkuLabel(rawSku);
  if (!sku) return null;

  // Never split dimension-pattern SKUs like UC15X84, TF3X96
  if (DIMENSION_SKU_RE.test(sku)) return null;

  const known = [...new Set(knownTextSkus.map(normalizeSkuLabel).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  const knownSet = new Set(known);

  if (knownSet.has(sku)) return null;

  const memo = new Map<number, string[] | null>();
  const segmentWithKnown = (start: number): string[] | null => {
    if (start === sku.length) return [];
    if (memo.has(start)) return memo.get(start)!;

    for (const candidate of known) {
      if (!candidate || !sku.startsWith(candidate, start)) continue;
      const rest = segmentWithKnown(start + candidate.length);
      if (rest) {
        const found = [candidate, ...rest];
        memo.set(start, found);
        return found;
      }
    }

    memo.set(start, null);
    return null;
  };

  const exactSegments = segmentWithKnown(0);
  if (exactSegments && exactSegments.length >= 2) return exactSegments;

  // No fallback heuristic splitting — only split when both parts are confirmed
  // in the text layer. This prevents false splits of compound SKUs like HWSB30PSX23H.
  return null;
}

// Known cabinet SKU prefixes for boundary detection (ordered longest-first to match greedily)
const CABINET_PREFIXES = [
  'HAWDC','HAVDB','HABLB','HALSB','HADB','HAOC','HASB','HACB','HAEB','HALS','HALC','HAUC',
  'HCBMW','HCBM','HCOC','HCUC','HCYC','HCDB','HCLS','HWSB','HWS',
  'BFFIL','WFFIL','TKRUN',
  'HAB','HAW','HAV','HAL','HCB','HSS',
  'BLB','BLW','BRW','WDC','PTC','VDC','TEPF',
  'DB','SB','SCB','CB','EB','OC','LS','LSB','RW','WR','WC','UB','OH','BF','WF','FSH','TF','TEP','TK','UC','VB','VD','FIL','CM','LR','EP','FP','DWR','HC','HW','HS','HA','SA','SV','PT','TC','UT','BP',
  'APPRON','UREP','REP',
  'B','W','T','V',
];

// Pre-split: detect directional suffix (-L, -R, -S) immediately followed by a cabinet prefix
// e.g. "HAB15-LHAB18FH-L" → "HAB15-L" + "HAB18FH-L"
function preSplitSuffixBoundary(sku: string): string[] | null {
  // Build a regex that finds: (suffix letter)(cabinet prefix + digit)
  // Pattern: -[LRS] immediately followed by a known prefix + digit
  const prefixAlt = CABINET_PREFIXES.map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`(-[LRSD])(?=(${prefixAlt})\\d)`, 'gi');
  
  // Find all split points
  const splitPoints: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(sku)) !== null) {
    splitPoints.push(m.index + m[1].length); // position right after the suffix letter
  }
  
  if (splitPoints.length === 0) return null;
  
  const parts: string[] = [];
  let prev = 0;
  for (const sp of splitPoints) {
    parts.push(sku.slice(prev, sp));
    prev = sp;
  }
  parts.push(sku.slice(prev));
  
  // Validate all parts are real SKUs
  if (parts.every(p => isValidSku(p))) {
    return parts;
  }
  return null;
}

// Split merged/touching SKUs conservatively:
// 0) pre-split directional suffix boundaries (e.g. HAB15-LHAB18FH-L)
// 1) explicit hyphen boundaries where both sides are valid SKUs
// 2) text-layer-guided concatenations like HCUC15X8HCOC3082D or W1230VDC2430
function splitMergedSkus(items: any[], knownTextSkus: string[] = []): any[] {
  const result: any[] = [];
  for (const item of items) {
    const sku = String(item?.sku ?? '').toUpperCase().trim();
    if (!sku) { result.push(item); continue; }

    let wasSplit = false;

    // Step 0: Pre-split on suffix-then-prefix boundaries
    const preSplit = preSplitSuffixBoundary(sku);
    if (preSplit && preSplit.length >= 2) {
      console.log(`Pre-split suffix boundary: "${sku}" → ${preSplit.join(' + ')}`);
      for (const part of preSplit) {
        result.push({ ...item, sku: part, type: classifySku(part), quantity: Number(item.quantity) || 1 });
      }
      wasSplit = true;
    }

    // Step 1: Hyphen boundaries
    if (!wasSplit) {
      const hyphenParts = sku.split('-');
      if (hyphenParts.length >= 2) {
        for (let i = 1; i < hyphenParts.length; i++) {
          const left = hyphenParts.slice(0, i).join('-');
          const right = hyphenParts.slice(i).join('-');
          if (isValidSku(left) && isValidSku(right)) {
            console.log(`Split merged SKU: "${sku}" → "${left}" + "${right}"`);
            result.push({ ...item, sku: left, type: classifySku(left), quantity: Number(item.quantity) || 1 });
            result.push({ ...item, sku: right, type: classifySku(right), quantity: Number(item.quantity) || 1 });
            wasSplit = true;
            break;
          }
        }
      }
    }

    // Step 2: Text-layer-guided concatenation splits
    if (!wasSplit) {
      const concatenated = trySplitConcatenatedSku(sku, knownTextSkus);
      if (concatenated && concatenated.length >= 2) {
        console.log(`Split touching SKU labels: "${sku}" → ${concatenated.join(' + ')}`);
        for (const part of concatenated) {
          result.push({ ...item, sku: part, type: classifySku(part), quantity: Number(item.quantity) || 1 });
        }
        wasSplit = true;
      }
    }

    if (!wasSplit) result.push(item);
  }
  return result;
}

/**
 * Fix AI-merged adjacent labels using the text layer as ground truth.
 * E.g., AI returns "RW1230" but text layer has "W1230" → use "W1230".
 * The leading chars belonged to a different adjacent cabinet label.
 * Only corrects when the text layer confirms the shorter SKU exists.
 */
function fixMergedAdjacentLabel(sku: string, textLayerSkuSet: Set<string>): string {
  const upper = sku.toUpperCase();
  if (textLayerSkuSet.has(upper)) return upper; // Already exact match

  // Try removing 1-3 leading characters and check if result is in text layer
  for (let strip = 1; strip <= 3 && strip < upper.length - 2; strip++) {
    const candidate = upper.slice(strip);
    if (textLayerSkuSet.has(candidate) && isValidSku(candidate)) {
      console.log(`Fixed merged adjacent label: "${sku}" → "${candidate}" (text layer match)`);
      return candidate;
    }
    // Also check suffix variants (e.g., text has "W1230-L" but AI returned "RW1230-L")
    for (const tlSku of textLayerSkuSet) {
      if (tlSku.startsWith(candidate + '-') || candidate.startsWith(tlSku)) {
        if (isValidSku(candidate)) {
          console.log(`Fixed merged adjacent label: "${sku}" → "${candidate}" (text layer prefix match)`);
          return candidate;
        }
      }
    }
  }

  return upper;
}

// ── Structured Output Schemas (Gemini native JSON mode) ──

const CLASSIFY_SCHEMA = {
  type: "OBJECT",
  properties: {
    pageType: { type: "STRING" },
    unitTypeName: { type: "STRING", nullable: true },
    isCommonArea: { type: "BOOLEAN" },
  },
  required: ["pageType", "isCommonArea"],
};

const EXTRACT_SCHEMA = {
  type: "OBJECT",
  properties: {
    unitTypeName: { type: "STRING", nullable: true },
    isTitlePage: { type: "BOOLEAN", nullable: true },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          sku: { type: "STRING" },
          type: { type: "STRING" },
          room: { type: "STRING" },
          quantity: { type: "INTEGER" },
        },
        required: ["sku", "type", "room", "quantity"],
      },
    },
  },
  required: ["items"],
};

// ── Main Handler ──

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");
    const DIALAGRAM_API_KEY = Deno.env.get("DIALAGRAM_API_KEY");
    const OPENAI_API_KEY = Deno.env.get("OPENAI_API_KEY");

    const { pageImage, pageImageRotated180, unitType, pageText, speedMode, classificationOverride, isStrip, skipClassify, aiModel, aiProvider, dialagramModel, geminiModelOverride, catalog, catalogSkus } = await req.json();
    const provider: "gemini" | "dialagram" | "openai" =
      aiProvider === "dialagram" ? "dialagram" : aiProvider === "openai" ? "openai" : "gemini";
    // GPT-5.6 Sol with medium thinking (Estimate – ProKitchen cabinet count toggle)
    const openaiModel = "gpt-5.6-sol";
    const qwenModel: string = dialagramModel || "qwen-3.6-plus";
    if (provider === "gemini" && !GEMINI_API_KEY) throw new Error("GEMINI_API_KEY not configured");
    if (provider === "dialagram" && !DIALAGRAM_API_KEY) throw new Error("DIALAGRAM_API_KEY not configured");
    if (provider === "openai" && !OPENAI_API_KEY) throw new Error("OPENAI_API_KEY not configured");

    if (!pageImage || typeof pageImage !== "string") {
      return new Response(JSON.stringify({ error: "pageImage (base64 string) required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Extract SKUs from PDF text layer (instant, no AI needed)
    const textLayerSkus = extractSkusFromText(pageText ?? "");
    const textLayerSkuSet = new Set(textLayerSkus.map((s) => normalizeSkuLabel(s)));
    const textLayerSkuCounts = countSkusFromText(pageText ?? "");
    const textLayerSplitByBase = new Map<string, string>();
    for (const sku of textLayerSkuSet) {
      if (!SPLIT_SUFFIX_RE.test(sku)) continue;
      const base = stripSplitSuffix(sku);
      if (base && !textLayerSplitByBase.has(base)) textLayerSplitByBase.set(base, sku);
    }
    const findNearTextLayerSku = (rawSku: string): string | null => {
      const normalized = normalizeSkuLabel(rawSku);
      if (!normalized) return null;

      const candidates = textLayerSkus
        .map((sku) => normalizeSkuLabel(sku))
        .filter(Boolean)
        .map((candidate) => {
          if (candidate === normalized) return { candidate, tailSize: 0, exact: true };

          const longer = candidate.length >= normalized.length ? candidate : normalized;
          const shorter = candidate.length >= normalized.length ? normalized : candidate;
          if (!longer.startsWith(shorter)) return null;

          const tail = longer.slice(shorter.length).replace(/[^A-Z0-9]/gi, '');
          if (!tail || tail.length > 2) return null;

          return {
            candidate,
            tailSize: tail.length,
            exact: false,
          };
        })
        .filter((entry): entry is { candidate: string; tailSize: number; exact: boolean } => Boolean(entry))
        .sort((a, b) => {
          if (a.exact !== b.exact) return a.exact ? -1 : 1;
          if (a.tailSize !== b.tailSize) return a.tailSize - b.tailSize;
          return b.candidate.length - a.candidate.length;
        });

      return candidates[0]?.candidate ?? null;
    };
    const canonicalizeSkuWithText = (rawSku: string): string => {
      const normalized = normalizeSkuLabel(rawSku);
      if (!normalized) return normalized;

      const base = stripSplitSuffix(normalized);
      if (SPLIT_SUFFIX_RE.test(normalized)) {
        if (textLayerSkuSet.has(normalized)) return normalized; // SPLIT is explicitly in the plan text
        if (textLayerSkuSet.has(base)) return base; // AI artifact suffix, collapse to base label
        return normalized;
      }

      const splitVariant = textLayerSplitByBase.get(base);
      if (splitVariant) return splitVariant;
      if (textLayerSkuSet.has(normalized)) return normalized;

      // OCR misread: AI commonly reads "L" suffix as "I" (e.g. UC18X84-L → UC18X84-I).
      // "-I" is NEVER a valid cabinet suffix. If the same base with -L exists in text layer,
      // canonicalize to -L. Otherwise, strip the bogus -I suffix.
      const iSuffixMatch = normalized.match(/^(.+?)-I$/);
      if (iSuffixMatch) {
        const baseWithoutI = iSuffixMatch[1];
        const lVariant = `${baseWithoutI}-L`;
        const rVariant = `${baseWithoutI}-R`;
        if (textLayerSkuSet.has(lVariant)) {
          console.log(`Canonicalized OCR misread: "${normalized}" → "${lVariant}" (-I read as -L)`);
          return lVariant;
        }
        if (textLayerSkuSet.has(rVariant)) {
          console.log(`Canonicalized OCR misread: "${normalized}" → "${rVariant}" (-I read as -R)`);
          return rVariant;
        }
        if (textLayerSkuSet.has(baseWithoutI)) {
          console.log(`Stripped bogus -I suffix: "${normalized}" → "${baseWithoutI}"`);
          return baseWithoutI;
        }
        // No match — strip bogus -I suffix anyway since it's never a real cabinet code
        console.log(`Stripped invalid -I suffix (no text-layer match): "${normalized}" → "${baseWithoutI}"`);
        return baseWithoutI;
      }

      const fuzzyTextMatch = findNearTextLayerSku(normalized);

      if (fuzzyTextMatch && fuzzyTextMatch !== normalized) {
        console.log(`Canonicalized near-match SKU: "${normalized}" → "${fuzzyTextMatch}"`);
        return fuzzyTextMatch;
      }

      return normalized;
    };

    if (textLayerSkus.length > 0) {
      console.log(`Text layer found ${textLayerSkus.length} SKUs: ${textLayerSkus.join(', ')}`);
    }

    // ═══════════════════════════════════════════════════════════
    // STEP 1: CLASSIFY THE PAGE (skipped when skipClassify=true)
    // Pre-Final always sends plan views, so classification is unnecessary.
    // ═══════════════════════════════════════════════════════════

    let rawPageType = "plan_view";
    let detectedUnitType: string | null = null;
    let isCommonArea = false;

    if (skipClassify) {
      // Skip classification entirely — assume plan_view, detect unit type from extraction
      console.log("Skipping classification (skipClassify=true, assuming plan_view)");
      rawPageType = "plan_view";
      // Detect common area from text hints
      const commonAreaPattern = /\b(LAUNDRY|MAIL\s*ROOM|RESTROOM|TOILET|LOBBY|CLUBHOUSE|FITNESS|LEASING|BUSINESS\s*CENTER|POOL\s*BATH|TRASH|MAINTENANCE|MODEL|STORAGE|GARAGE|CORRIDOR|MECHANICAL|COMMUNITY|BREAK\s*ROOM|RECEPTION|OFFICE|KITCHEN\s*\(COMMON\)|COMMON\s*KITCHEN|LIBRARY|SALOON|SALON|LOUNGE|GAME\s*ROOM|THEAT(?:RE|ER)|MEDIA\s*ROOM|CARD\s*ROOM|CRAFT\s*ROOM|ACTIVITY\s*ROOM|CONFERENCE\s*ROOM|DINING|CAFE|COFFEE\s*BAR|BAR|PUB|HAIR\s*SALON|WELLNESS|SPA|YOGA|MULTI[-\s]?PURPOSE|COMPUTER\s*ROOM|HOBBY\s*ROOM|MUSIC\s*ROOM)\b/i;
      isCommonArea = commonAreaPattern.test(pageText || '');
    } else if (classificationOverride) {
      const co = classificationOverride;
      rawPageType = String(co.pageType ?? "plan_view").toLowerCase().replace(/[\s_-]+/g, '_');
      detectedUnitType = co.unitTypeName ?? null;
      isCommonArea = co.isCommonArea ?? false;
      console.log("Using classification override (strip pass)");
    } else {
      const classifyPrompt = `Classify this 2020 Design shop drawing page.

PAGE TYPES (return one of these exact strings for pageType):
- "plan_view": Top-down bird's-eye view showing room layout with cabinet outlines and SKU labels on or near cabinet shapes. Walls appear as thick lines. You see the room from ABOVE. MIRRORED plan views (horizontally flipped) are STILL "plan_view".
- "elevation": Front/side view of cabinets. You see cabinet doors and drawers as tall rectangles. Dimension lines show heights (e.g. 32 7/8", 65 3/4"). Base cabinets sit on bottom, wall cabinets hang at top.
- "title_page": Cover page or title page with project info, unit type name, unit numbers list. No cabinet drawings visible.

COMMON AREAS (set isCommonArea to true for ANY of these):
Laundry, Mail Room, Restroom, Toilet, Bathroom (common), Lobby, Clubhouse, Fitness Center, Leasing Office, Business Center, Pool Bath, Trash Room, Maintenance, Model, Storage, Garage, Corridor, Mechanical, Community Room, Break Room, Kitchen (Common), Reception, Office, Library, Saloon, Salon, Lounge, Game Room, Theater, Theatre, Media Room, Card Room, Craft Room, Activity Room, Conference Room, Dining Room, Cafe, Coffee Bar, Bar, Pub, Hair Salon, Wellness, Spa, Yoga, Multi-Purpose Room, Multipurpose, Computer Room, Hobby Room, Music Room, any non-residential / amenity / common-building space (including any room with "ROOM", "AREA", "CENTER", "HALL", "BAR", "LOUNGE" in the title that isn't clearly a residential unit).
COMMON AREA VARIANTS: If a common area page has a variant suffix like "RESTROOM-AS", "RESTROOM-MIRROR", "RESTROOM (AS)", "TOILET-AS", "TOILET - AS", include the FULL variant in unitTypeName (e.g., return "TOILET-AS" not just "TOILET"). Same for Reception, Laundry, Library, Saloon, etc.
IMPORTANT: When in doubt about whether a page is residential vs common area, prefer COMMON AREA (isCommonArea=true) UNLESS the title clearly contains a residential indicator like "Type 1/2/3", "Unit A/B/C", "1BR", "2BR", "3BR", "Studio", "Bed", or a numbered apartment/floor plan reference. Pages labeled with single descriptive room names (TOILET, SALOON, LIBRARY, LOUNGE, GAME ROOM, etc.) followed by an optional "-AS"/"-MIRROR" variant and a UNIT # are ALWAYS common areas.

RESIDENTIAL (set isCommonArea to false):
Type 1, Type 2, Type 3, Studio, 1 Bed, 2 Bed, 1BR, 2BR, Unit A, Unit B, any numbered/lettered residential unit type including AS and MIRROR variants.

UNIT TYPE NAME: Look in the title block, header, sheet title, or prominent labels on this page.
Common formats: "3BR TYPE C-MIRROR", "2BR TYPE B1", "TYPE 1 - AS", "TYPE 1 - MIRROR", "TYPE 2 - ADA", "TYPE 3 - AS", "TYPE B1", "TYPE C2", "1BR-A.2", "1BR-A.1", "Laundry", "Mail Room", etc.
IMPORTANT: Return the FULL type name exactly as written, INCLUDING bedroom-count prefixes like "1BR", "2BR", "3BR", "STUDIO".
  Example: "2BR TYPE B1" → return "2BR TYPE B1". "3BR TYPE C-MIRROR" → return "3BR TYPE C-MIRROR".
  Example: "1BR TYPE A.2" → return "1BR TYPE A.2" (preserve the dot/period in the type code).
  Example: "1BR-A / TYPE A-AS" → this page has TWO types: "1BR-A" and the AS variant. Return the FULL name including variant.
IMPORTANT: "TYPE B1" and "TYPE B" are DIFFERENT types. Do NOT drop trailing digits or dot-suffixes.
IMPORTANT: If the title block shows "TYPE A-AS" or "TYPE A-MIRROR", return that FULL variant name including "-AS" or "-MIRROR". Do NOT drop the variant suffix.
Return null for unitTypeName ONLY if you truly cannot find any unit type identifier.
${unitType ? `\nContext: current unit type is "${unitType}"` : ""}`;

      let classification: any = { pageType: "plan_view", unitTypeName: null, isCommonArea: false };
      try {
        classification = await callAI(provider, GEMINI_API_KEY, DIALAGRAM_API_KEY, "gemini-3.5-flash-lite", qwenModel, pageImage, classifyPrompt, 0.1, 1024, CLASSIFY_SCHEMA, OPENAI_API_KEY, openaiModel);
      } catch (e: any) {
        if (e.message === "rate_limit") return new Response(JSON.stringify({ error: "rate_limit" }), { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        if (e.message === "credits") return new Response(JSON.stringify({ error: "credits" }), { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        console.error("Step 1 classification error:", e.message);
      }
      rawPageType = String(classification.pageType ?? "plan_view").toLowerCase().replace(/[\s_-]+/g, '_');
      detectedUnitType = classification.unitTypeName ?? null;
      isCommonArea = classification.isCommonArea ?? false;
    }

    console.log(`Classification: pageType=${rawPageType}, unitType=${detectedUnitType}, isCommonArea=${isCommonArea}, skipClassify=${!!skipClassify}`);

    // ═══════════════════════════════════════════════════════════
    // DECISION: Extract SKUs only from plan views and common area elevations
    // ═══════════════════════════════════════════════════════════

    const isPlanView = rawPageType.includes("plan");
    const isElevation = rawPageType.includes("elev");

    // Safety net: amenity / common-area pages (TOILET, SALOON, LIBRARY, LOUNGE, GAME ROOM,
    // THEATER, CAFE, BAR, etc.) are sometimes misclassified as residential elevations.
    // If the page text or detected unit-type name clearly matches an amenity room name,
    // force isCommonArea=true so the page still gets extracted.
    const AMENITY_ROOM_RE = /\b(TOILET|SALOON|SALON|LIBRARY|LOUNGE|GAME\s*ROOM|THEAT(?:RE|ER)|MEDIA\s*ROOM|CARD\s*ROOM|CRAFT\s*ROOM|ACTIVITY\s*ROOM|CONFERENCE\s*ROOM|DINING\s*(?:ROOM|HALL)|CAFE|COFFEE\s*BAR|BAR|PUB|HAIR\s*SALON|WELLNESS|SPA|YOGA|MULTI[-\s]?PURPOSE|COMPUTER\s*ROOM|HOBBY\s*ROOM|MUSIC\s*ROOM|CLUBHOUSE|FITNESS|RECEPTION|LEASING|BUSINESS\s*CENTER|COMMUNITY\s*ROOM|BREAK\s*ROOM|MAIL\s*ROOM)\b/i;
    const amenityHint = AMENITY_ROOM_RE.test(detectedUnitType ?? '') || AMENITY_ROOM_RE.test(pageText ?? '');
    if (amenityHint && !isCommonArea) {
      console.log(`Amenity-room override: forcing isCommonArea=true (matched "${(detectedUnitType ?? pageText ?? '').match(AMENITY_ROOM_RE)?.[0]}")`);
      isCommonArea = true;
    }

    // User-uploaded prefinal cabinet pages are intentional source pages. If the
    // PDF text layer contains valid cabinet SKUs, extract the page even when the
    // title/type wording is odd or the classifier names it something unexpected.
    const RESIDENTIAL_TYPE_RE = /\b(TYPE\s*\d|UNIT\s*[A-Z]\b|\d\s*BR\b|STUDIO|BED(?:ROOM)?|APARTMENT|APT)\b/i;
    const looksResidential = RESIDENTIAL_TYPE_RE.test(detectedUnitType ?? '');
    const elevationWithTextSkus = isElevation && !looksResidential && textLayerSkus.length > 0;
    const uploadedPageWithTextSkus = textLayerSkus.length > 0;

    const shouldExtract = isPlanView || (isElevation && isCommonArea) || elevationWithTextSkus || uploadedPageWithTextSkus;

    if (!shouldExtract) {
      console.log(`Skipping extraction: pageType=${rawPageType}, isCommonArea=${isCommonArea}`);
      return new Response(JSON.stringify({ items: [], unitTypeName: detectedUnitType, pageType: rawPageType, isCommonArea }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Common area sub-types that are fixture-only (no cabinets expected)
    const FIXTURE_ONLY_COMMON_AREAS = /\b(RESTROOM|LOBBY|CORRIDOR|MECHANICAL|GARAGE|STORAGE|TRASH|POOL\s*BATH|FITNESS|OFFICE)\b/i;
    const isFixtureOnlyCommonArea = isCommonArea && FIXTURE_ONLY_COMMON_AREAS.test(detectedUnitType ?? pageText ?? '');

    // ═══════════════════════════════════════════════════════════
    // STEP 2: EXTRACT CABINET SKUs (focused, single-pass)
    // ═══════════════════════════════════════════════════════════

    const unitTypeDetectInstructions = skipClassify && !isStrip ? `
UNIT TYPE NAME: Also detect the unit type name from the title block, header, or prominent text on this page.
Look for formats like: "3BR TYPE C-MIRROR", "2BR TYPE B1", "TYPE 1 - AS", "TYPE A - MIRROR", "TYPE 2 - ADA", "TYPE B1", "TYPE C2", "1BR-A.2", "1BR-A.1", "1BR-A / TYPE A-AS", "Laundry", "Mail Room", "Office", etc.
IMPORTANT: Return the FULL type name exactly as written, INCLUDING bedroom-count prefixes like "1BR", "2BR", "3BR", "STUDIO".
  Example: If the title says "2BR TYPE B1" → return "2BR TYPE B1" (NOT just "TYPE B1").
  Example: If the title says "3BR TYPE C-MIRROR" → return "3BR TYPE C-MIRROR".
  Example: If the title says "STUDIO TYPE S1" → return "TYPE S1".
  Example: If the title says "1BR TYPE A.2" → return "1BR TYPE A.2" (preserve dot/period).
  Example: If the title says "TYPE A-AS" → return "TYPE A-AS" (preserve variant suffix).
  Example: If the title says "TYPE A-MIRROR" → return "TYPE A-MIRROR" (preserve variant suffix).
IMPORTANT: "TYPE B1" and "TYPE B" are DIFFERENT types. Do NOT drop trailing digits or dot-suffixes.
IMPORTANT: If the title block shows a variant like "-AS" or "-MIRROR", you MUST include it in the returned type name.
Return it as "unitTypeName" in your response. Return null if no unit type is found.
` : '';

    // ═══════════════════════════════════════════════════════════
    // US CABINET DEPOT CATALOG MODE (Estimate – ProKitchen)
    // Gives the model an expert-estimator persona plus the real
    // USCD SKU vocabulary so misread labels snap to valid codes.
    // ═══════════════════════════════════════════════════════════
    const isUscdCatalog = String(catalog || '').toLowerCase() === 'uscd';
    const catalogList: string[] = isUscdCatalog && Array.isArray(catalogSkus)
      ? catalogSkus.map((s: unknown) => String(s || '').toUpperCase().trim()).filter(Boolean)
      : [];
    const catalogSet = new Set(catalogList);

    const editDistanceAtMostOne = (a: string, b: string): boolean => {
      if (a === b) return true;
      if (Math.abs(a.length - b.length) > 1) return false;
      let i = 0, j = 0, edits = 0;
      while (i < a.length && j < b.length) {
        if (a[i] === b[j]) { i++; j++; continue; }
        edits++;
        if (edits > 1) return false;
        if (a.length === b.length) { i++; j++; }
        else if (a.length > b.length) i++;
        else j++;
      }
      if (i < a.length || j < b.length) edits++;
      return edits <= 1;
    };

    // Snap a reported SKU to the closest real USCD code when it is an obvious misread.
    const snapToCatalog = (sku: string): string => {
      if (!catalogSet.size) return sku;
      const upper = sku.toUpperCase().trim();
      if (!upper || catalogSet.has(upper)) return upper;
      // Handed suffixes are legitimate variants of a catalog base code.
      const handed = upper.match(/^(.+?)(-(?:L|R))$/);
      if (handed && catalogSet.has(handed[1])) return upper;
      const matches = catalogList.filter((candidate) => editDistanceAtMostOne(upper, candidate));
      if (matches.length === 1) {
        console.log(`USCD catalog snap: "${upper}" → "${matches[0]}"`);
        return matches[0];
      }
      return upper;
    };

    const uscdCatalogBlock = isUscdCatalog ? `
YOU ARE A SENIOR USA CABINET ESTIMATOR (US CABINET DEPOT / ProKitchen).
THINK LIKE A HUMAN ESTIMATOR DOING A REAL TAKEOFF, NOT LIKE AN OCR ENGINE:
- Walk the plan room by room, wall by wall, exactly as an estimator would: start at one corner, follow the run left→right, and account for EVERY rectangle drawn. If a cabinet box is drawn, it HAS a label — find it (it may be rotated, tiny, faint, or placed outside the box with a leader line).
- Before you answer, check your own list against the drawing: every drawn cabinet/vanity/filler/panel box must map to exactly one reported SKU. If a box has no SKU in your list, go back and read its label again.
- Never invent a code, and never "clean up" a code. Report what is printed, then rely on the catalog below to confirm it is a real product.
- Accessories are part of the takeoff and are the most commonly missed items: fillers (BF/WF/FIL/F##), toe kick (TK/TKRUN), crown (CM), light rail (LR), scribe, end/finished panels (EP/FP/BP/APN/APNL/TEP/TEPF/TF), dishwasher return panels (DWRL/DWRR), refrigerator/tall panels (TP90, TP019024), base end panels (BEP013424), back panels (PBP96), vanity fillers (VF3), drawer stacks (DWR), apron fronts (APPRON). Count each printed label: a label printed twice on the plan is quantity 2.
- USCD naming logic (use it to sanity-check what you read): letters = product family, digits = width then height (then depth if a third pair), trailing letters = options, -L/-R = hinge/hand. A code must be dimensionally sensible (e.g. W3030 = 30" wide 30" high wall; B24 = 24" base). If your reading is not dimensionally sensible, re-read the digits (common confusions: 3↔8, 5↔6, 0↔8, 1↔7, B↔8, S↔5, O↔0, I/l↔1).
${catalogList.length ? `
VALID US CABINET DEPOT SKU VOCABULARY (${catalogList.length} codes). A label you read SHOULD match one of these (a "-L"/"-R" hand suffix may be added):
${catalogList.join(', ')}
RULE: If your reading differs from a vocabulary code by one character, the vocabulary code is the correct SKU — report the vocabulary code. If your reading is NOT in the vocabulary at all and no close match exists, still report it verbatim (special/custom items exist) — do NOT drop it.
` : ''}` : '';

    const extractPrompt = `Extract ALL cabinet SKU labels from this 2020 Design shop drawing plan view.

PAGE CHECK FIRST: The user uploads 2 pages per unit type — a TITLE PAGE (unit type name + list of unit numbers, project info, no drawn cabinet layout) and a FLOOR PLAN page (drawn cabinets). If THIS page is the title/cover page with no drawn cabinet layout, set "isTitlePage": true and return "items": []. Otherwise set "isTitlePage": false. Cabinets are taken ONLY from floor plan pages.

SCOPE: Report ONLY cabinets and cabinet-related accessories (fillers, panels, end panels, toe kick, crown, light rail, scribe, drawer stacks, apron fronts, roll-out trays and similar cabinet parts). Do NOT report appliances, plumbing fixtures, sinks, faucets, countertops, backsplashes, hardware, lighting, doors, windows, furniture, room names, notes or any other non-cabinet items.
${uscdCatalogBlock}
${unitTypeDetectInstructions}
For each cabinet found, provide:
1. sku: The SKU label exactly as written (e.g. B24, W3036, DB15, OC339624, RW4818BD, BP12WP, TF1.52496L, APNL-DF, SCB33R, FSH4210S, BF3, WF6X30, LS36-L, BLW36/3930-L, B09FH, APPRON59X21, DWR1). For APPRON labels with dimensions like "APPRON 59X21", combine into one string without spaces: "APPRON59X21".
2. type: Classify by prefix:
   - "Base" → B, DB, SB, CB, EB, LS, LSB, HCDB, HCLS, HWS, HWSB, HAB, HABLB, HADB, HAOC, HASB, HACB, HAEB (but NOT BLB/BLW/BRW — those are Wall, NOT HAV — those are Vanity)
    - "Wall" → W, WDC, UB, WC, OH, BLB, BLW, BRW, HAW, HAWDC, HCW, HW (ONLY when the prefix is exactly HW followed immediately by digits; HWS/HWSB are Base)
     - "Tall" → T, UT, TC, PT, PTC, UC, OC, HALC, HAUC, HCUC, HCYC (OC339624 is an oven cabinet and MUST be counted as Tall)
     - "Vanity" → V, VB, VD, VDB, VDC, HAV, HAVDB (HAV/HAVDB = Vanity, NOT Base. VDB15/VDB18 = drawer-base vanity, often appears under a vanity top — DO NOT skip)
   - "Accessory" → FIL, BF, WF, BFFIL, WFFIL, TK, TKRUN, CM, LR, EP, FP, DWR, TF, APPRON
3. room: From room labels on the plan (Kitchen, Bath, Laundry, Pantry — capitalize first letter only)
4. quantity: Count EVERY separate label occurrence of this SKU on this page

COUNTING — CRITICAL:
- If "DB15" label appears in TWO different spots → quantity 2
- If "BF3" label appears once → quantity 1. If "BF3" appears in TWO different spots → quantity 2. Do NOT skip small accessories.
- ACCESSORIES MATTER: BF3, BF6, WF3X30, WF6X30, DWR1, DWR3, DWR6, FIL3, APPRON — count EVERY single one. Scan the ENTIRE drawing including corners, edges, and narrow gaps between cabinets. These labels often appear on BOTH sides of a kitchen run — check LEFT side AND RIGHT side of counter runs. DWR labels are often ROTATED VERTICALLY — look for vertically oriented text.
- BF (Base Filler) labels commonly appear in PAIRS — one on each end of a cabinet run. Scan every end-of-run and corner transition for BF labels.
- FILLER-HEAD CABINETS: B09FH, B06FH, B12FH, B15FH, B18FH — these are VERY NARROW rectangles (6"-18" wide). They appear as thin slivers between larger cabinets or at the end of a run. ACTIVELY LOOK FOR THESE — they are commonly missed.
- VANITY-ADJACENT FILLER-HEAD: In bathroom elevations, a B##FH (e.g. B09FH, B12FH) is OFTEN drawn directly NEXT TO a vanity SKU like V3021B, VB30, VD24, VDB18. The label is tiny and vertical/rotated. WHENEVER you see a vanity (V/VB/VD/VDB/VDC) cabinet, scan the BOTH sides of it for a narrow B##FH sliver — this is the single most commonly missed cabinet on bath elevations. If found, classify the B##FH as "Base" with room "Bath".
- Corner cabinets (LS, LSB) at wall junction = count ONCE even if label appears at junction of two wall runs.
- Look for "xN" or "(2)" multiplier notation next to labels. A label written as "3xDB24" (with an x) means SKU DB24 with quantity 3 — return sku "DB24", quantity 3. A label like "3DB12" / "3DB21" with NO x is a 3-DRAWER BASE cabinet SKU — return it verbatim as sku "3DB12", type Base, quantity 1 per printed label.
- REPORT EVERY CABINET/VANITY/FILLER LABEL EVEN IF THE PREFIX IS UNFAMILIAR. Examples seen on bath plans: "VS30S" (vanity sink base), "F342" (3"x42" filler), "DB24", "3xDB24", "VSB36". Do NOT omit a label just because its prefix is not in the list above — report it verbatim and classify by best guess.
- DO NOT report plumbing/fixture tags that are just item numbers such as "DB6-01", "VSH-03", "VSM-01", "CB-01-R" (letters + 1-2 digits + dash + 2 digits). Those are fixture callouts, not cabinets.
- PROCESS THIS PAGE INDEPENDENTLY. Never borrow a room title, orientation, SKU, or count from another PDF page.
- BATHROOM PAGES: MASTER BATH, M BATH, BATH #1, POWDER ROOM, and PWD are valid cabinet pages. Scan every vanity run and count all rotated/vertical labels; do not return an empty list merely because the page has only one short vanity run.
- ROTATED LABELS: mentally rotate text printed vertically, upside-down, or along a cabinet edge. For example OC339624 must remain OC339624, not be dropped because it is vertical.

HAV / HAVDB PREFIX = VANITY (NOT Base):
- Any SKU starting with "HAV" or "HAVDB" (e.g. HAV3621BFH-REM, HAVDB12, HAVDB18) is a VANITY cabinet. Classify as type "Vanity", NOT "Base".
- HAVDB12, HAVDB18, HAVDB15 are drawer-base vanity cabinets — they are REAL cabinet SKUs. Do NOT skip them.
- Do NOT duplicate HAV/HAVDB items — report each HAV/HAVDB label exactly ONCE with the correct type "Vanity".

STACKED / ADJACENT LABELS — MOST COMMON ERROR:
- Two or more SKU labels near the same location are ALWAYS SEPARATE cabinets. NEVER merge them into one string.
- "W1836-R" stacked above or near "WDC2436-R" → TWO separate entries: W1836-R (qty 1) AND WDC2436-R (qty 1). NOT one combined entry.
- "W1536-L" near "W1836-L" → TWO separate entries: W1536-L (qty 1) AND W1836-L (qty 1). They are DIFFERENT sizes (15" vs 18").
- "W1230" on one line and "VDC2430" below it → TWO separate entries: W1230 (qty 1) AND VDC2430 (qty 1). NOT "W1230VDC2430".
- "W1530" near "BLW24/2730-R" → TWO separate entries. NOT "W1530-BLW24/2730-R".
- If two labels visually touch or OCR reads them with NO separator, split them into separate SKUs when both parts are valid labels.
- Example: "HCUC15X8HCOC3082D" means TWO entries: "HCUC15X8" and "HCOC3082D".
- Example: "W1230VDC2430" means TWO entries: "W1230" and "VDC2430".
- CRITICAL: Even when two wall cabinet labels (e.g., W1836-R and WDC2436-R) are physically next to each other in the drawing, they are SEPARATE cabinets. Different prefix/dimensions = different cabinet.

PRESERVE FULL SKU LABELS — CRITICAL:
- Report the COMPLETE label exactly as printed on the drawing, including ALL suffixes.
- "W1230-L" → report "W1230-L" (NOT "W1230")
- "W1230-R" → report "W1230-R" (NOT "W1230")
- "SB33-1D-REM" → report "SB33-1D-REM" (NOT "SB33")
- "LS36-L" → report "LS36-L" (NOT "LS36")
- "HAV3621BFH-REM" → report "HAV3621BFH-REM" (NOT "HAV3621")
- "W3324B-FB" → report "W3324B-FB" (NOT "W3324" or "W3324B")
- "W3030B" → report "W3030B" exactly as written
- Do NOT strip trailing letters, "-1D", "-2D", "-REM", "-L", "-R", "-FB" or any other suffix.
- Each unique label on the drawing = one unique SKU entry. Do NOT report both a truncated and full version.
- VALID SUFFIX LETTERS: only "-L" (Left) or "-R" (Right) for handed cabinets. NEVER use "-I" — that letter does NOT exist as a cabinet suffix. If a label looks like "-I", it is actually "-L" (the lowercase L misread). Report it as "-L".
- IMPORTANT: If a cabinet label is partially hidden, faint, or you cannot clearly determine the -L or -R suffix, report the BARE SKU without any suffix (e.g. "UC18X84") rather than guessing or fabricating "-I". Do NOT add a suffix you cannot read clearly.

SKIP THESE — NOT CABINET SKUs:
- Appliances: REF, REFRIG, DW, DISHWASHER, RANGE, HOOD, MICRO, OTR, OVEN, VENT, DISP, CKT
- Sheet/callout references: B1/A4-403, A404, A3-201, B2/A5-100 (contain "/" or don't match cabinet prefix)
- Non-SKU text: unit numbers, elevation titles, dimension text, page numbers
- NEVER construct a SKU by joining a cabinet prefix/width to nearby dimension text. For example, do not invent "DB6-91" from a DB6 fragment beside a 91-inch dimension. If the complete token is not visibly printed as one label, omit it.

VALID SKU PREFIXES (a label must start with letters followed by a digit; the only exception is drawer bases like 3DB12 / 3DB21 / 4DB18 that start with the drawer count):
B, BP, DB, 3DB, WR (wall refrigerator cabinet, e.g. WR361824), SB, SCB, CB, EB, OC, LS, LSB, RW, W, WDC, UB, WC, OH, BLB, BLW, BRW, T, TF, TEP, TEPF, UT, TC, PT, PTC, UC, V, VB, VD, VDC, FIL, BF, WF, FSH, BFFIL, WFFIL, TK, TKRUN, CM, LR, EP, FP, DWR, APPRON
Also accept manufacturer-specific longer prefixes (e.g. HA, HAV, HAVDB, HALC, HAUC, SA, SV) followed by digits.

VALID NO-DIGIT SKUS:
UC, SCRIBE, BP, APN-DF, APNL-DF, APN-SDR, APNL-SDR

FINAL SWEEP: After your initial scan, go back and specifically look for: 3DB12 / 3DB15 / 3DB21 drawer bases (often printed touching a neighbouring label, e.g. "B12-R3DB12" = B12-R + 3DB12), WR361824 wall cabinets above the refrigerator, OC339624 / other OC oven cabinets, RW4818BD / RW4812BD / other RW labels, TF1.52496L or TEPF-style tall end panels, BP12WP, W181813R, APNL-DF / APN-DF, FSH4210S, SCB33R, B09FH, B06FH, B12FH, B15FH, B18FH (filler-head base — VERY commonly missed when adjacent to vanity SKUs like V3021B, VB30, VD24 in bath elevations — ALWAYS scan beside every vanity cabinet for a narrow B##FH sliver), BF3, BF6, WF3X30, WF6X30, TF3X96, DWR1, DWR3, DWR6, CM8, TK, TKRUN, EP, LR, UC, SCRIBE, BP, HAVDB12, HAVDB18, HAVDB15, VDB12, VDB15, VDB18 (vanity drawer-base — small narrow rectangles under vanity tops, very commonly missed), APPRON (with dimensions like "APPRON 59X21" — report as "APPRON59X21" without the space). These appear as very small labels on narrow shapes. DWR and OC labels may be rotated vertically — scan rotated text carefully.
${isStrip ? '\nNOTE: This image shows a CROPPED SECTION of a larger drawing page. Extract all cabinet labels visible in this cropped section.\n' : ''}${textLayerSkus.length > 0 ? `\nTEXT LAYER CROSS-REFERENCE — the PDF text layer detected these SKUs on this page:\n${textLayerSkus.join(', ')}\nMake sure ALL of these appear in your results if they are visible as labels on the drawing. If any are missing from your results, look harder for them.\n` : ''}${unitType ? `\nUnit type context: ${unitType}` : ""}
If no cabinet SKUs are found, return {"items":[]}`;

    // ── Step 2a: Initial extraction ──
    const useAccuModel = aiModel === 'accu';
    // Pre-Final cabinet count uses the fast (non-accu) Gemini path.
    // Estimate – ProKitchen sends geminiModelOverride to run a different Gemini model.
    const overrideModel = typeof geminiModelOverride === 'string' && /^gemini-[\w.\-]+$/.test(geminiModelOverride)
      ? geminiModelOverride
      : null;
    const extractionModel = overrideModel ?? (useAccuModel ? "gemini-3-flash-preview" : "gemini-3.5-flash-lite");
    console.log(`Using provider: ${provider}, geminiModel: ${extractionModel}, qwenModel: ${qwenModel} (aiModel=${aiModel})`);
    let extracted: any = { items: [] };
    try {
      // Keep the requested medium reasoning on the full-page Estimate pass.
      // Crop/detail passes use no reasoning so six parallel requests cannot stall the job.
      extracted = await callAI(provider, GEMINI_API_KEY, DIALAGRAM_API_KEY, extractionModel, qwenModel, pageImage, extractPrompt, 0.2, 8192, EXTRACT_SCHEMA, OPENAI_API_KEY, openaiModel, isStrip ? "none" : "medium");
    } catch (e: any) {
      if (e.message === "rate_limit") return new Response(JSON.stringify({ error: "rate_limit" }), { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      if (e.message === "credits") return new Response(JSON.stringify({ error: "credits" }), { status: 402, headers: { ...corsHeaders, "Content-Type": "application/json" } });
      console.error("Step 2a extraction error:", e.message);
    }

    const rawItems = extracted.items ?? [];
    // When skipClassify, the extraction also returns unitTypeName
    if (skipClassify && !isStrip && extracted.unitTypeName) {
      detectedUnitType = extracted.unitTypeName;
    }
    if (!isStrip && extracted.isTitlePage === true) {
      console.log("Title page detected — cabinets are taken only from floor plan pages, skipping.");
      return new Response(JSON.stringify({ items: [], unitTypeName: null, pageType: "title_page", isCommonArea }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    let finalItems = splitMergedSkus(rawItems, textLayerSkus);
    console.log(`Step 2a (${useAccuModel ? 'accu' : 'lite'}): ${rawItems.length} raw → ${finalItems.length} after split`);

    // ── Step 2b: Verification pass (only for fast/lite model) ──
    // Skipped for accu model (gemini-3-flash is a thinking model, verification is redundant).
    // ── Step 2b: Verification pass (only for fast/lite Gemini model; skipped for Qwen and accu) ──
    if (!useAccuModel && provider === "gemini") {
      const liteSkuList = finalItems.map((i: any) => `${i.sku} (qty ${i.quantity}, ${i.room})`).join(', ');
      const verifyPrompt = `You are verifying cabinet SKU extraction results from a fast AI model on this 2020 Design shop drawing.

The fast model detected these SKUs:
${liteSkuList || '(none detected)'}

${textLayerSkus.length > 0 ? `The PDF text layer independently detected these SKUs on this page:\n${textLayerSkus.join(', ')}\n` : ''}

Your job:
1. REMOVE any SKU that does NOT actually appear as a label on this drawing. Common hallucinations include:
   - Fabricated dimension suffixes like "W1836X6" (real SKU would be "W1836" — the "X6" is garbage)
   - Merged adjacent labels like "W1230VDC2430" (should be two separate SKUs)
   - SKUs from title blocks, legends, or notes that aren't actual cabinet labels on the plan
2. ADD any cabinet SKU labels visible on the drawing that were MISSED by the fast model. Scan carefully for:
   - Small accessories: BF3, BF6, WF3X30, DWR1, DWR3, FIL3, CM8, TK, EP, LR, UC, SCRIBE, BP
   - Filler-head cabinets: B09FH, B06FH, B12FH, B15FH, B18FH (very narrow rectangles — ESPECIALLY common adjacent to vanity SKUs like V3021B/VB30/VD24 in bath elevations; always scan beside every vanity for a tiny B##FH sliver)
   - APPRON labels (report as "APPRON59X21" without space)
   - Cabinets in ALL rooms including kitchenette, laundry, bath — not just the main kitchen
3. CORRECT any wrong quantities — count each separate label occurrence on the drawing.
4. PRESERVE full SKU labels with all suffixes (-L, -R, -REM, -FB, -1D, etc.)

For each cabinet, provide: sku, type (Base/Wall/Tall/Vanity/Accessory), room, quantity.
${isStrip ? '\nNOTE: This is a CROPPED SECTION of a larger page. Only report what is visible.\n' : ''}${unitType ? `\nUnit type context: ${unitType}` : ""}
Return ALL valid cabinet SKUs (kept from original + newly found). If the original list was correct, return it unchanged.`;

      try {
        const verified: any = await callGemini(GEMINI_API_KEY!, extractionModel, pageImage, verifyPrompt, 0.1, 8192, EXTRACT_SCHEMA);
        const verifiedItems = verified.items ?? [];
        if (verifiedItems.length > 0) {
          // Use verification results but never let it drop count below 50% of original
          // (prevents catastrophic failures where verification model returns empty/minimal)
          if (verifiedItems.length >= finalItems.length * 0.5 || finalItems.length === 0) {
            console.log(`Step 2b (verify): ${finalItems.length} → ${verifiedItems.length} items after verification`);
            finalItems = splitMergedSkus(verifiedItems, textLayerSkus);
            // Capture unitTypeName from verification if not already detected
            if (skipClassify && !isStrip && verified.unitTypeName && !detectedUnitType) {
              detectedUnitType = verified.unitTypeName;
            }
          } else {
            console.log(`Step 2b (verify): verification returned only ${verifiedItems.length} vs ${finalItems.length} — keeping original`);
          }
        } else {
          console.log(`Step 2b (verify): verification returned empty — keeping original ${finalItems.length} items`);
        }
      } catch (e: any) {
        // Don't fail on verification errors — keep lite results
        console.warn(`Step 2b verification error (non-fatal): ${e.message}`);
      }
    }

    // ── Step 2c: Targeted recovery for text-layer SKUs still missing ──
    // Catches intermittent misses (especially kitchenette/common area pages)
    // by asking the same lite model specifically about the missing SKUs.
    if (textLayerSkuSet.size > 0 && finalItems.length > 0) {
      const extractedAfterVerify = new Set(finalItems.map((i: any) => normalizeSkuLabel(String(i.sku || ''))));
      const extractedBasesAfterVerify = new Set(finalItems.map((i: any) => normalizeSkuLabel(String(i.sku || '')).replace(/[-+][A-Z0-9]+$/i, '')));
      const missingFromText = textLayerSkus.filter(sku => {
        const normalized = normalizeSkuLabel(sku);
        if (!normalized || !isValidSku(normalized)) return false;
        if (APPLIANCE_RE.test(normalized)) return false;
        if (extractedAfterVerify.has(normalized)) return false;
        const bareForm = normalized.replace(/[-+][A-Z0-9]+$/i, '');
        if (extractedBasesAfterVerify.has(normalized)) return false;
        for (const es of extractedAfterVerify) {
          if (es.startsWith(normalized) || normalized.startsWith(es)) return false;
        }
        return true;
      });

      if (missingFromText.length > 0) {
        console.log(`Step 2c: ${missingFromText.length} text-layer SKUs still missing: ${missingFromText.join(', ')}`);
        const recoveryPrompt = `Look at this 2020 Design shop drawing carefully. Find these SPECIFIC cabinet SKU labels that should be visible on the drawing:
${missingFromText.join(', ')}

For EACH SKU that IS visible as a printed label on the drawing, provide:
- sku: exact label as printed
- type: Base/Wall/Tall/Vanity/Accessory (classify by prefix)
- room: Kitchen/Bath/Laundry/Pantry/Other
- quantity: count of separate label occurrences

IMPORTANT: Only include a SKU if you can actually SEE it as a printed label on the drawing. Do not guess or fabricate.
${isStrip ? '\nThis is a CROPPED SECTION of a larger page.\n' : ''}`;

        try {
          const recovery: any = await callAI(provider, GEMINI_API_KEY, DIALAGRAM_API_KEY, extractionModel, qwenModel, pageImage, recoveryPrompt, 0.3, 4096, EXTRACT_SCHEMA, OPENAI_API_KEY, openaiModel);
          const recoveredItems = (recovery.items ?? []).filter((item: any) => {
            const normalized = normalizeSkuLabel(String(item.sku || ''));
            return normalized && isValidSku(normalized) && !extractedAfterVerify.has(normalized);
          });
          if (recoveredItems.length > 0) {
            console.log(`Step 2c (recovery): found ${recoveredItems.length} previously missed SKUs`);
            for (const item of recoveredItems) {
              finalItems.push(item);
              extractedAfterVerify.add(normalizeSkuLabel(String(item.sku || '')));
            }
          } else {
            console.log(`Step 2c (recovery): no additional SKUs found`);
          }
        } catch (e: any) {
          console.warn(`Step 2c recovery error (non-fatal): ${e.message}`);
        }
      }
    }

    // ── STEP 2d: ROTATED / MIRRORED LABEL SWEEP ──
    // 2020/ProKitchen plan views print many labels sideways or upside-down along a
    // cabinet run (e.g. "3xDB24" between two vanity sinks, "F342" on a filler sliver).
    // The main pass regularly reads only the upright labels, so run one focused sweep
    // that looks ONLY for rotated text and merge anything new.
    if (!isStrip) {
      const alreadyFound = new Set(finalItems.map((i: any) => normalizeSkuLabel(String(i.sku || ''))));
      const sweepImage = (typeof pageImageRotated180 === 'string' && pageImageRotated180.length > 0) ? pageImageRotated180 : pageImage;
      const sweepIsFlipped = sweepImage !== pageImage;
      const rotatedSweepPrompt = `This is a 2020 Design / ProKitchen plan view${sweepIsFlipped ? ', shown ROTATED 180 DEGREES (upside-down) on purpose so that labels printed upside-down on the original page now read normally' : ''}. Many cabinet labels are printed SIDEWAYS (rotated 90 degrees), UPSIDE-DOWN (rotated 180 degrees), or MIRRORED along a cabinet run.

TASK: Find ONLY the cabinet/vanity/filler/accessory SKU labels whose text is NOT upright. Mentally rotate the page in every direction and read every label drawn along a wall, inside a cabinet rectangle, on a narrow filler sliver, or between two sinks.

Already found (do NOT repeat these): ${[...alreadyFound].join(', ') || 'none'}

For each additional rotated label you can actually SEE, return:
- sku: exact label as printed (e.g. VS30S, DB24, F342, W2442, B09FH). If the label reads "3xDB24" return sku "DB24" with quantity 3.
- type: Base/Wall/Tall/Vanity/Accessory
- room: Kitchen/Bath/Laundry/Pantry/Other
- quantity: number of separate occurrences

RULES:
- Do NOT return dimension text ("48\"", "28 3/4\""), room titles, or fixture callouts shaped like DB6-01 / VSH-03 / VSM-01 / CB-01-R.
- Do NOT invent labels. Only what is visibly printed.
- Return an empty list if every label is already upright and listed above.`;

      try {
        const sweep: any = await callAI(provider, GEMINI_API_KEY, DIALAGRAM_API_KEY, extractionModel, qwenModel, sweepImage, rotatedSweepPrompt, 0.2, 4096, EXTRACT_SCHEMA, OPENAI_API_KEY, openaiModel);
        let added = 0;
        for (const item of (sweep.items ?? [])) {
          const raw = String(item.sku || '');
          const multMatch = raw.trim().match(/^(\d{1,2})\s*[xX\u00d7vV*]\s*([A-Za-z]{1,6}\d[\w.\-\/]*)$/);
          const skuText = multMatch ? multMatch[2] : raw;
          const multiplier = multMatch ? parseInt(multMatch[1], 10) : 1;
          const normalized = normalizeSkuLabel(skuText);
          if (!normalized || !isValidSku(normalized)) continue;
          if (APPLIANCE_RE.test(normalized)) continue;
          if (alreadyFound.has(normalized)) continue;
          finalItems.push({
            sku: normalized,
            type: item.type || classifySku(normalized),
            room: item.room || 'Kitchen',
            quantity: Math.max(1, Number(item.quantity) || 1) * (Number.isFinite(multiplier) ? multiplier : 1),
          });
          alreadyFound.add(normalized);
          added++;
          console.log(`Rotated sweep added: ${normalized}`);
        }
        console.log(`Step 2d (rotated sweep): +${added} SKUs`);
      } catch (e: any) {
        console.warn(`Step 2d rotated sweep error (non-fatal): ${e.message}`);
      }
    }

    // ── RECOVERY: If extraction is empty but text layer has SKUs ──
    // This catches MIRROR pages and cases where the AI fails to read labels.
    // Seed with qty=1 each (text counts are unreliable due to legends/notes).
    // SKIP for fixture-only common areas (Restroom, Lobby, etc.) — empty is correct.
    if (!isStrip && finalItems.length === 0 && textLayerSkus.length > 0) {
      console.log(`Extraction empty but text layer has ${textLayerSkus.length} SKUs — seeding with qty=1`);
      for (const sku of textLayerSkus) {
        if (isValidSku(sku)) {
          finalItems.push({ sku, type: classifySku(sku), room: "Kitchen", quantity: 1 });
        }
      }
      console.log(`Text layer seed: ${finalItems.length} items`);
    }

    // ── GAP FILL: Add text-layer SKUs missed by AI vision ──
    // This catches individual labels the AI missed (common with MIRROR layouts
    // where adjacent vertical labels like W1230 next to WDC2430-R get concatenated
    // or simply overlooked by the vision model).
    // SKIP for fixture-only common areas — any AI-detected items on these pages
    // are likely hallucinations from dimension text, not real cabinet labels.
    if (!isStrip && finalItems.length > 0 && textLayerSkus.length > 0) {
      const extractedSkuSet = new Set(finalItems.map((i: any) => normalizeSkuLabel(String(i.sku || ''))));
      // Also track base SKUs (without -L/-R etc.) to avoid adding W1230 when W1230-L already exists
      const extractedBases = new Set(finalItems.map((i: any) => normalizeSkuLabel(String(i.sku || '')).replace(/[-+][A-Z0-9]+$/i, '')));
      // Determine majority room from extracted items for better room assignment
      const roomCounts: Record<string, number> = {};
      for (const item of finalItems) {
        const r = String(item.room || 'Kitchen');
        roomCounts[r] = (roomCounts[r] ?? 0) + 1;
      }
      const majorityRoom = Object.entries(roomCounts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Kitchen';

      let gapFilled = 0;
      for (const tlSku of textLayerSkus) {
        const normalized = normalizeSkuLabel(tlSku);
        if (!normalized || !isValidSku(normalized)) continue;
        if (APPLIANCE_RE.test(normalized)) continue;

        // Skip if already extracted (exact match)
        if (extractedSkuSet.has(normalized)) continue;
        // Skip if the bare form is already covered by a suffixed variant (e.g., W1230 covered by W1230-L)
        const bareForm = normalized.replace(/[-+][A-Z0-9]+$/i, '');
        if (bareForm !== normalized && extractedSkuSet.has(bareForm)) continue;
        // Skip if any extracted SKU is a suffix variant of this one
        if (extractedBases.has(normalized)) continue;
        // Check prefix overlap (e.g., W1230 vs W12300 or WDC2430 vs WDC2430-R)
        let covered = false;
        for (const es of extractedSkuSet) {
          if (es.startsWith(normalized) || normalized.startsWith(es)) { covered = true; break; }
        }
        if (covered) continue;

        // Determine room: use Bath for vanity SKUs, also use Bath for filler-head
        // base cabinets (B##FH) when ANY vanity SKU is present on this page —
        // these tiny fillers are almost always drawn next to a vanity in bath
        // elevations and were previously misrouted to Kitchen via majority room.
        const skuType = classifySku(normalized);
        const isFillerHeadBase = /^B\d{1,2}FH$/i.test(normalized);
        const pageHasVanity = finalItems.some((i: any) => classifySku(String(i.sku || '')) === 'Vanity');
        const room = skuType === 'Vanity'
          ? 'Bath'
          : (isFillerHeadBase && pageHasVanity ? 'Bath' : majorityRoom);

        finalItems.push({ sku: normalized, type: skuType, room, quantity: 1 });
        extractedSkuSet.add(normalized);
        extractedBases.add(bareForm);
        gapFilled++;
        console.log(`Gap-filled missing text-layer SKU: ${normalized} (room=${room})`);
      }
      if (gapFilled > 0) {
        console.log(`Gap-filled ${gapFilled} SKUs from text layer`);
      }
    }

    console.log(`Final: ${finalItems.length} items [${finalItems.map((i: any) => `${i.sku}x${i.quantity ?? 1}`).join(', ')}]`);

    // ── Common area hallucination guard ──
    // Fixture-only common areas (Restroom, Lobby, etc.) should never have cabinets.
    // If the AI found a small number of items, they're almost certainly hallucinated
    // from dimension text, reference markers, or fixture labels.
    if (isFixtureOnlyCommonArea && textLayerSkus.length === 0 && finalItems.length > 0 && finalItems.length <= 3) {
      console.log(`Fixture-only common area guard: clearing ${finalItems.length} likely-hallucinated items for ${detectedUnitType ?? 'unknown'}`);
      finalItems = [];
    }

    // ── Expand leading multiplier notation (e.g. "3xDB24" → DB24 qty 3) ──
    finalItems = finalItems.map((c: any) => {
      const raw = String(c.sku ?? '').trim();
      const m = raw.match(/^(\d{1,2})\s*[xX\u00d7vV*]\s*([A-Za-z]{1,6}\d[\w.\-\/]*)$/);
      if (!m) return c;
      const mult = parseInt(m[1], 10);
      if (!Number.isFinite(mult) || mult < 1 || mult > 20) return c;
      console.log(`Expanded multiplier label "${raw}" → ${m[2]} x${mult}`);
      return { ...c, sku: m[2], quantity: Math.max(1, Number(c.quantity) || 1) * mult };
    });

    // ── Normalize and filter ──
    let items = finalItems
      .filter((c: any) => c.sku && /^(?:[A-Za-z]|[2-5]DB\d)/i.test(c.sku) && (/\d/.test(c.sku) || NO_DIGIT_OK.test(String(c.sku).trim())))
      .filter((c: any) => {
        const upper = String(c.sku).toUpperCase().trim();
        if (APPLIANCE_RE.test(upper)) return false;
        if (/^UNIT\b/i.test(upper)) return false;
        if (/^ELEV/i.test(upper)) return false;
        if (/^FLOOR/i.test(upper)) return false;
        if (/^TYPE\s/i.test(upper)) return false;
        if (/^WALL\s+[A-Z]$/i.test(upper)) return false;
        if (/^[A-Z]\d?-[A-Z]/i.test(upper) && upper.length <= 4) return false;
        // Filter callout / sheet references containing "/"
        if (upper.includes('/') && !(/^(BLB|BLW|BRW|HABLB)\d/i.test(upper))) return false;
        // Must match a known cabinet prefix
        if (!SKU_PREFIX_RE.test(upper) && !NO_DIGIT_OK.test(upper)) return false;
        return true;
      })
      .map((c: any) => {
        let sku = canonicalizeSkuWithText(String(c.sku ?? ''));
        // Fix AI-merged adjacent labels using text layer (e.g. "RW1230" → "W1230")
        if (textLayerSkuSet.size > 0) {
          sku = fixMergedAdjacentLabel(sku, textLayerSkuSet);
        }
        if (isUscdCatalog) {
          sku = snapToCatalog(sku);
        }
        // Preserve full SKU labels exactly as written; collapse SPLIT only when not present in plan text.
        const normalizedType = classifySku(sku);
        const rawRoom = String(c.room ?? "Kitchen").trim();
        const normalizedRoom = rawRoom.charAt(0).toUpperCase() + rawRoom.slice(1).toLowerCase();
        return { sku, type: normalizedType, room: normalizedRoom, quantity: Number(c.quantity) || 1 };
      });

    // Strip passes: text layer helps validation, but must not suppress real SKUs missing from OCR text.
    if (isStrip && textLayerSkuSet.size > 0) {
      const before = items.length;
      let keptByStrongPattern = 0;
      items = items.filter((item) => {
        if (textLayerSkuSet.has(item.sku)) return true;

        // Prefix/suffix tolerant match (e.g. W3030 vs W3030B)
        for (const tlSku of textLayerSkuSet) {
          if (item.sku.startsWith(tlSku) || tlSku.startsWith(item.sku)) return true;
        }

        // OCR text layer can miss tiny labels (UC, TF3X96, narrow fillers).
        if (STRONG_STRIP_SKU_RE.test(item.sku) || SHORT_ACCESSORY_STRIP_SKU_RE.test(item.sku)) {
          keptByStrongPattern += 1;
          return true;
        }

        return false;
      });

      if (before !== items.length) {
        console.log(`Strip text-layer filter removed ${before - items.length} unsupported SKUs`);
      }
      if (keptByStrongPattern > 0) {
        console.log(`Strip validation kept ${keptByStrongPattern} OCR-missing strong SKUs`);
      }
    }

    // Reconcile under-counted small accessories using text-layer occurrence counts (conservative floor).
    const ACCESSORY_FLOOR_RE = /^(BF|WF|FSH|FIL|BFFIL|WFFIL|TK|TKRUN|CM|LR|EP|FP|DWR|TF|TEPF|BP)\d/i;
    items = items.map((item) => {
      const textCount = textLayerSkuCounts[item.sku] ?? 0;
      if (!ACCESSORY_FLOOR_RE.test(item.sku) || textCount < 2) return item;
      const nextQty = Math.min(Math.max(item.quantity, textCount), 6);
      if (nextQty !== item.quantity) {
        console.log(`Accessory qty floor from text layer: ${item.sku} ${item.quantity} → ${nextQty}`);
      }
      return { ...item, quantity: nextQty };
    });

    // Reconcile non-accessory quantities using text-layer occurrence counts.
    // The text layer count is used as both a FLOOR and a CAP for non-accessory
    // cabinet quantities. If W2430 appears 4 times in the PDF text but the AI
    // only counted 3, it gets bumped up to 4 (floor). If the AI counted 6 but
    // text says 4, it gets capped to 5 (text + 1 tolerance).
    items = items.map((item) => {
      if (ACCESSORY_FLOOR_RE.test(item.sku)) return item; // accessories handled above
      const exactCount = textLayerSkuCounts[item.sku] ?? 0;
      const baseSku = item.sku.replace(/-[A-Z]+$/i, '');
      const baseCount = baseSku !== item.sku ? (textLayerSkuCounts[baseSku] ?? 0) : 0;
      const textCount = Math.max(exactCount, baseCount);

      if (textCount <= 0) return item;

      // FLOOR: If text layer has more occurrences than AI detected, bump up
      if (item.quantity < textCount) {
        console.log(`Non-accessory qty floor: ${item.sku} ${item.quantity} → ${textCount} (text layer floor)`);
        return { ...item, quantity: textCount };
      }

      // CAP: For full-page scans, trust the text layer count strictly — it reads
      // the actual embedded PDF text and is highly reliable. For strip crops,
      // allow +1 tolerance since partial text may be cut off at crop edges.
      const capValue = isStrip ? textCount + 1 : textCount;
      if (item.quantity > capValue) {
        console.log(`Non-accessory qty cap: ${item.sku} ${item.quantity} → ${capValue} (text layer${isStrip ? ' + strip tolerance' : ' strict'})`);
        return { ...item, quantity: capValue };
      }
      return item;
    });

    // ── Reassemble split dimension SKUs ──
    // AI may return "UC15" and "X84" as separate items when the real SKU is "UC15X84".
    // Merge them back: if item N is a prefix SKU and item N+1 starts with "X" + digits,
    // combine into one dimension-pattern SKU.
    {
      const reassembled: typeof items = [];
      const consumed = new Set<number>();
      for (let i = 0; i < items.length; i++) {
        if (consumed.has(i)) continue;
        const cur = items[i];
        // Look for a following "X##" item (bare dimension suffix) in same room
        if (i + 1 < items.length && !consumed.has(i + 1)) {
          const next = items[i + 1];
          if (/^X\d+$/i.test(next.sku) && cur.room === next.room) {
            const merged = cur.sku + next.sku;
            console.log(`Reassembled dimension SKU: "${cur.sku}" + "${next.sku}" → "${merged}"`);
            reassembled.push({ ...cur, sku: merged });
            consumed.add(i + 1);
            continue;
          }
        }
        // Also check if current is "X##" and previous wasn't consumed — skip standalone X## entries
        if (/^X\d+$/i.test(cur.sku)) {
          console.log(`Filtered standalone dimension suffix: ${cur.sku}`);
          continue;
        }
        reassembled.push(cur);
      }
      items = reassembled;
    }

    const printedLabelTokens = new Set((String(pageText || '').toUpperCase().match(/[A-Z]{1,8}\d[A-Z0-9.\-]*/g) ?? []).map((t) => normalizeSkuLabel(t)));
    // Filter out SKUs that don't match any known cabinet prefix pattern
    // and are not confirmed by the text layer (prevents fabricated SKUs like PSX23H)
    items = items.filter((item) => {
      // A common vision error joins a short cabinet fragment to a nearby plan
      // dimension, producing tokens such as DB6-91. Keep an unusual numeric
      // suffix only when the embedded PDF text independently confirms it.
      if (/^[A-Z]{1,8}\d{1,2}-\d{2,}$/i.test(item.sku) && !textLayerSkuSet.has(item.sku)) {
        console.log(`Filtered dimension-joined SKU not confirmed by text: ${item.sku}`);
        return false;
      }
      if (SKU_PATTERN.test(item.sku)) { SKU_PATTERN.lastIndex = 0; return true; }
      SKU_PATTERN.lastIndex = 0;
      if (NO_DIGIT_OK.test(item.sku)) return true;
      if (textLayerSkuSet.has(item.sku)) return true;
      // A label printed verbatim on this page's own text layer is real whatever its
      // manufacturer prefix (TP90, PBP96, VF3, BEP013424); appliances are still excluded.
      if (printedLabelTokens.has(item.sku) && !APPLIANCE_RE.test(item.sku)) return true;
      // Check prefix match in text layer
      for (const tlSku of textLayerSkuSet) {
        if (item.sku.startsWith(tlSku) || tlSku.startsWith(item.sku)) return true;
      }
      // Scanned / raster-only pages (image-based PDFs) have NO text layer at all, so
      // text-layer confirmation is impossible. Dropping every unlisted prefix there
      // silently wiped whole rooms (e.g. MASTER BATH: VS30S, F342, DB24). Accept any
      // cabinet-shaped label (letters + digits, not an appliance) on those pages —
      // the dimension-joined guard above still rejects hallucinations like DB6-91.
      if (textLayerSkuSet.size === 0 && SKU_PREFIX_RE.test(item.sku) && !APPLIANCE_RE.test(item.sku)) {
        console.log(`Accepted unlisted-prefix SKU on text-layer-less page: ${item.sku}`);
        return true;
      }
      console.log(`Filtered unknown-prefix SKU not in text layer: ${item.sku}`);
      return false;
    });

    // ── Remove phantom substring SKUs ──
    // AI sometimes reads a substring of a longer SKU as a separate item.
    // E.g., UREP96 misread → EP96. If EP96 is a strict suffix of another extracted SKU
    // (like UREP96), and the text layer does NOT independently confirm EP96, remove it.
    {
      const allSkus = items.map(i => i.sku);
      items = items.filter((item) => {
        // Only filter qty=1 marginal detections
        if (item.quantity > 1) return true;
        // Check if this SKU is a strict suffix of any other extracted SKU
        const isSubstringOfOther = allSkus.some(
          other => other !== item.sku && other.length > item.sku.length && other.endsWith(item.sku)
        );
        if (!isSubstringOfOther) return true;
        // If text layer independently confirms this SKU, keep it
        if (textLayerSkuCounts[item.sku] && textLayerSkuCounts[item.sku] >= 1) return true;
        console.log(`Filtered phantom substring SKU: "${item.sku}" (suffix of another extracted SKU, not in text layer)`);
        return false;
      });
    }

    // ── Remove phantom suffixed variants ──
    // AI sometimes hallucinates a suffix (e.g., -REM, -L, -R) from a nearby label.
    // If a suffixed SKU is NOT in the text layer, but its bare base IS in the text layer
    // AND the bare base is already extracted, remove the phantom suffixed variant.
    {
      const extractedSkuSet2 = new Set(items.map(i => i.sku));
      items = items.filter((item) => {
        // Only check suffixed SKUs
        if (!/[-][A-Z0-9]+$/i.test(item.sku)) return true;
        const base = item.sku.replace(/-[A-Z0-9]+$/i, '');
        if (!base || base === item.sku) return true;
        // If this exact suffixed SKU is in text layer, keep it
        if (textLayerSkuSet.has(item.sku)) return true;
        // If the bare base is NOT in the text layer either, keep (both are vision-only)
        if (!textLayerSkuSet.has(base)) return true;
        // Bare base is in text layer AND already extracted → this suffix is phantom
        if (extractedSkuSet2.has(base)) {
          console.log(`Filtered phantom suffix variant: "${item.sku}" (bare "${base}" is text-confirmed and extracted)`);
          return false;
        }
        return true;
      });
    }

    // ── Merge truncated SKUs into suffixed variants ──
    // When a label is partially hidden (e.g., "W1230-L" cut off → "W1230"), the AI may
    // return both "W1230" (truncated) and "W1230-R" or "W1230-L" as separate entries.
    // Also handles "+" suffixes (e.g., HCDB18 absorbed into HCDB18+CE).
    // Absorb bare SKU into suffixed variant(s) across ALL rooms to prevent duplicates.
    const hasSuffix = (sku: string) => /[-+][A-Z0-9]+$/i.test(sku);
    const getBase = (sku: string) => sku.replace(/[-+][A-Z0-9]+$/i, '');
    const suffixed = items.filter(i => hasSuffix(i.sku));
    const bare = items.filter(i => !hasSuffix(i.sku));
    const absorbedBare = new Set<number>();
    for (let bi = 0; bi < bare.length; bi++) {
      const bareSku = bare[bi].sku;
      const bareQty = bare[bi].quantity;
      // Check if any suffixed variant starts with this bare SKU + separator
      const variants = suffixed.filter(s => getBase(s.sku) === bareSku);
      const bareConfirmedByText = textLayerSkuSet.has(bareSku);
      const textConfirmedVariant = variants.find((variant) => textLayerSkuSet.has(variant.sku));
      if (textConfirmedVariant && !bareConfirmedByText) {
        absorbedBare.add(bi);
        console.log(`Absorbed bare SKU "${bareSku}" into text-confirmed variant "${textConfirmedVariant.sku}"`);
      } else if (variants.length > 0 && bareQty <= 1) {
        absorbedBare.add(bi);
        console.log(`Merged truncated SKU "${bareSku}" (qty ${bareQty}) into suffixed variant(s) [${variants.map(v=>v.sku).join(',')}]`);
      }
    }
    // Also absorb misread suffixed variants into each other when they share the same base
    // e.g., HCDB18-S (misread) absorbed into HCDB18+CE (correct) if text layer confirms
    const absorbedSuffixed = new Set<number>();
    for (let si = 0; si < suffixed.length; si++) {
      if (absorbedSuffixed.has(si)) continue;
      const base = getBase(suffixed[si].sku);
      if (!base) continue;
      // If this suffixed SKU is NOT in the text layer but another variant with same base IS, absorb it
      const inTextLayer = textLayerSkuSet.has(suffixed[si].sku);
      if (inTextLayer) continue;
      const betterVariant = suffixed.find((s, idx) => idx !== si && !absorbedSuffixed.has(idx) && getBase(s.sku) === base && textLayerSkuSet.has(s.sku));
      if (betterVariant) {
        absorbedSuffixed.add(si);
        console.log(`Absorbed misread variant "${suffixed[si].sku}" into text-confirmed "${betterVariant.sku}"`);
      }
    }
    const mergedItems: typeof items = [];
    for (let bi = 0; bi < bare.length; bi++) {
      if (!absorbedBare.has(bi)) mergedItems.push(bare[bi]);
    }
    for (let si = 0; si < suffixed.length; si++) {
      if (!absorbedSuffixed.has(si)) mergedItems.push(suffixed[si]);
    }
    items = mergedItems;

    const getTextOccurrenceCap = (sku: string): number => {
      const exactCount = textLayerSkuCounts[sku] ?? 0;
      const baseSku = sku.replace(/[-+][A-Z0-9]+$/i, '');
      const baseCount = baseSku !== sku ? (textLayerSkuCounts[baseSku] ?? 0) : 0;
      return Math.max(exactCount, baseCount);
    };

    // ── Collapse ambiguous hidden-suffix UC tall cabinets ──
    // When the plan label is unclear, vision can produce both -L and -R for the same
    // single UC dimension cabinet. In these hidden-label cases, return one hidden-label
    // base SKU (trailing dash preserved) instead of two directional variants.
    {
      const groupedByBase = new Map<string, typeof items>();
      const roomPriorityForDirectionalCollapse = (room: string): number => {
        const normalized = String(room || '').trim().toLowerCase();
        if (normalized === 'kitchen') return 0;
        if (normalized === 'bath') return 1;
        if (normalized === 'laundry') return 2;
        if (normalized === 'pantry') return 3;
        if (normalized === 'other') return 4;
        return 5;
      };
      for (const item of items) {
        const base = stripDirectionalSuffix(item.sku);
        const group = groupedByBase.get(base) ?? [];
        group.push(item);
        groupedByBase.set(base, group);
      }

      const collapsedDirectionalUc = new Set<string>();
      const nextItems: typeof items = [];

      for (const item of items) {
        const base = stripDirectionalSuffix(item.sku);
        const group = groupedByBase.get(base) ?? [];

        if (
          isDimensionUcSku(item.sku)
          && isDirectionalVariantSku(item.sku)
          && group.length >= 2
          && group.every((entry) => isDimensionUcSku(entry.sku) && isDirectionalVariantSku(entry.sku))
        ) {
          if (collapsedDirectionalUc.has(base)) continue;

          const suffixes = new Set(group.map((entry) => normalizeSkuLabel(entry.sku).match(/-([LR])$/i)?.[1]));
          const hasLeftAndRight = suffixes.has('L') && suffixes.has('R');
          const qtysAreSingle = group.every((entry) => Math.max(1, entry.quantity || 1) === 1);
          const exactDirectionalCount = (textLayerSkuCounts[`${base}-L`] ?? 0) + (textLayerSkuCounts[`${base}-R`] ?? 0);
          const baseCount = textLayerSkuCounts[base] ?? 0;
          const totalDirectionalEvidence = exactDirectionalCount + baseCount;

          if (hasLeftAndRight && qtysAreSingle && totalDirectionalEvidence <= 1) {
            const preferred = group.reduce((best, current) => {
              if (!best) return current;
              if (current.quantity !== best.quantity) return current.quantity > best.quantity ? current : best;
              return roomPriorityForDirectionalCollapse(current.room) < roomPriorityForDirectionalCollapse(best.room) ? current : best;
            }, group[0]);

            nextItems.push({
              ...preferred,
              sku: `${base}-`,
              quantity: Math.max(1, baseCount),
            });
            collapsedDirectionalUc.add(base);
            console.log(`Collapsed ambiguous hidden-label UC variants: ${group.map((entry) => entry.sku).join(', ')} → ${base}-`);
            continue;
          }
        }

        if (!collapsedDirectionalUc.has(base)) {
          nextItems.push(item);
        }
      }

      items = nextItems;
    }

    // ── Deduplicate ──
    // For most SKUs, duplicate entries are summed (multiple distinct labels on page).
    // For corner units, HAV vanities, and manufacturer dimension SKUs, duplicate detections are usually
    // the same physical cabinet repeated across passes, so keep MAX instead of SUM.
    const isMaxDedupSku = (sku: string) => /^(LS|LSB|HAV|HAVDB)\d+/i.test(sku) || /^(HCUC|HCOC|HCDB)\d+X?\d*[A-Z0-9+\-]*$/i.test(sku);
    const deduped = new Map<string, { sku: string; type: string; room: string; quantity: number }>();
    for (const item of items) {
      const key = `${item.sku}|${item.room}`;
      const existing = deduped.get(key);
      if (existing) {
        if (isMaxDedupSku(item.sku)) {
          existing.quantity = Math.max(existing.quantity, item.quantity);
        } else {
          const textCap = getTextOccurrenceCap(item.sku);
          const nextQty = existing.quantity + item.quantity;
            // Full-page merge should trust text counts strictly; strip passes already got
            // their looser tolerance earlier in the pipeline.
            const capValue = textCap > 0 ? textCap : 0;
          existing.quantity = capValue > 0 ? Math.min(nextQty, capValue) : nextQty;
        }
      } else {
        deduped.set(key, { ...item });
      }
    }

    const roomPriority = (room: string): number => {
      const normalized = String(room || '').trim().toLowerCase();
      if (normalized === 'kitchen') return 0;
      if (normalized === 'bath') return 1;
      if (normalized === 'laundry') return 2;
      if (normalized === 'pantry') return 3;
      if (normalized === 'other') return 4;
      return 5;
    };

    const isRoomFragileSku = (sku: string) => /^(?:HAV\d|HAVDB\d|HC|HS|HW)/i.test(sku);
    const collapsed = new Map<string, { sku: string; type: string; room: string; quantity: number }>();
    for (const item of deduped.values()) {
      const textCap = getTextOccurrenceCap(item.sku);
      const collapseBySkuOnly = isRoomFragileSku(item.sku) && textCap > 0 && textCap <= 1;
      const key = collapseBySkuOnly ? item.sku : `${item.sku}|${item.room}`;
      const existing = collapsed.get(key);
      if (!existing) {
        collapsed.set(key, { ...item });
        continue;
      }

      if (collapseBySkuOnly) {
        const preferred = roomPriority(item.room) < roomPriority(existing.room) ? item : existing;
        collapsed.set(key, {
          ...preferred,
          quantity: Math.max(existing.quantity, item.quantity),
        });
      } else {
        existing.quantity = isMaxDedupSku(item.sku)
          ? Math.max(existing.quantity, item.quantity)
          : existing.quantity + item.quantity;
      }
    }

    return new Response(JSON.stringify({ items: Array.from(collapsed.values()), unitTypeName: detectedUnitType, pageType: rawPageType, isCommonArea }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("extract-pdf-labels error:", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
