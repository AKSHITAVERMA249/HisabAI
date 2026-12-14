const HONORIFIC_TOKENS = new Set([
  'ji',
  'jee',
  'bhai',
  'bhaiya',
  'bhaiyya',
  'sahab',
  'saheb',
  'saab',
  'sir',
  'madam',
  'maam',
  'didi',
  'kaka',
  'chacha',
  'mama',
  'dada',
  'uncle',
  'aunty',
  'shri',
  'smt',
  'mr',
  'mrs',
  'ms',
]);

// India Standard Time (Asia/Kolkata) is fixed at UTC+05:30 with no DST.
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeCustomerName(rawName: string): string {
  const cleaned = rawName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim();

  if (!cleaned) {
    return '';
  }

  const tokens = cleaned.split(/\s+/).filter(Boolean);
  const withoutHonorifics = tokens.filter((token) => !HONORIFIC_TOKENS.has(token));
  const finalTokens = withoutHonorifics.length > 0 ? withoutHonorifics : tokens;

  return finalTokens.join(' ');
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  if (a.length === 0) {
    return b.length;
  }
  if (b.length === 0) {
    return a.length;
  }

  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1).fill(0);

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    for (let j = 0; j <= b.length; j += 1) {
      prev[j] = curr[j] ?? 0;
    }
  }

  return prev[b.length] ?? 0;
}

export function scoreCustomerMatch(
  normalizedTarget: string,
  normalizedQuery: string,
): number | null {
  if (!normalizedQuery) {
    return 0;
  }
  if (normalizedTarget === normalizedQuery) {
    return 0;
  }
  if (normalizedTarget.startsWith(normalizedQuery)) {
    return 1;
  }
  if (normalizedTarget.includes(normalizedQuery)) {
    return 2;
  }

  const queryTokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const targetTokens = normalizedTarget.split(/\s+/).filter(Boolean);

  const allQueryTokensMatch = queryTokens.every((qt) => {
    const maxDist = qt.length >= 7 ? 2 : qt.length >= 4 ? 1 : 0;
    return targetTokens.some(
      (tt) => tt.startsWith(qt) || (maxDist > 0 && levenshteinDistance(tt, qt) <= maxDist),
    );
  });

  if (allQueryTokensMatch) {
    return 3;
  }

  const fullMaxDist = normalizedQuery.length >= 7 ? 2 : normalizedQuery.length >= 4 ? 1 : 0;
  if (fullMaxDist > 0 && levenshteinDistance(normalizedTarget, normalizedQuery) <= fullMaxDist) {
    return 4;
  }

  return null;
}

export function getIstDateString(date: Date = new Date()): string {
  const istShifted = new Date(date.getTime() + IST_OFFSET_MS);
  const year = istShifted.getUTCFullYear();
  const month = String(istShifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(istShifted.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getIstDayRangeUtc(dateStr: string): { startUtc: string; endUtc: string } {
  const [year, month, day] = dateStr.split('-').map(Number);
  const startMs = Date.UTC(year!, month! - 1, day!, 0, 0, 0, 0) - IST_OFFSET_MS;
  const endMs = startMs + DAY_MS;
  return {
    startUtc: new Date(startMs).toISOString(),
    endUtc: new Date(endMs).toISOString(),
  };
}
