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

function customerMatchDistance(query: string): number {
  return query.length >= 7 ? 2 : query.length >= 4 ? 1 : 0;
}

export function customerSearchAnchors(query: string): string[] {
  if (!query) return [];
  const firstToken = query.split(' ')[0]!;
  // A match within k edits must preserve at least one of k+1 disjoint chunks.
  return [
    ...new Set(
      [firstToken, query].flatMap((text) => {
        const characters = Array.from(text);
        const count = customerMatchDistance(text) + 1;
        return Array.from({ length: count }, (_, i) =>
          characters
            .slice(
              Math.floor((i * characters.length) / count),
              Math.floor(((i + 1) * characters.length) / count),
            )
            .join(''),
        );
      }),
    ),
  ];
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
    const maxDist = customerMatchDistance(qt);
    return targetTokens.some(
      (tt) => tt.startsWith(qt) || (maxDist > 0 && levenshteinDistance(tt, qt) <= maxDist),
    );
  });

  if (allQueryTokensMatch) {
    return 3;
  }

  const fullMaxDist = customerMatchDistance(normalizedQuery);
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

export function getIstMonthString(date: Date = new Date()): string {
  return getIstDateString(date).slice(0, 7);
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

export function getIstMonthRangeUtc(monthStr: string): {
  startUtc: string;
  endUtc: string;
  daysInMonth: number;
  dates: string[];
} {
  const [year, month] = monthStr.split('-').map(Number);
  const startMs = Date.UTC(year!, month! - 1, 1, 0, 0, 0, 0) - IST_OFFSET_MS;
  const nextMonthStartMs = Date.UTC(year!, month!, 1, 0, 0, 0, 0) - IST_OFFSET_MS;
  const daysInMonth = Math.round((nextMonthStartMs - startMs) / DAY_MS);
  const dates: string[] = [];
  for (let day = 1; day <= daysInMonth; day += 1) {
    dates.push(`${monthStr}-${String(day).padStart(2, '0')}`);
  }
  return {
    startUtc: new Date(startMs).toISOString(),
    endUtc: new Date(nextMonthStartMs).toISOString(),
    daysInMonth,
    dates,
  };
}

export function getRecentIstDates(count: number, endDate: Date = new Date()): string[] {
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    result.push(getIstDateString(new Date(endDate.getTime() - i * DAY_MS)));
  }
  return result;
}

export function getRecentIstMonths(count: number, endDate: Date = new Date()): string[] {
  const istShifted = new Date(endDate.getTime() + IST_OFFSET_MS);
  const endYear = istShifted.getUTCFullYear();
  const endMonthIndex = istShifted.getUTCMonth();
  const months: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const dt = new Date(Date.UTC(endYear, endMonthIndex - i, 1));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    months.push(`${y}-${m}`);
  }
  return months;
}

export function formatIstDateTime(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  const istShifted = new Date(parsed.getTime() + IST_OFFSET_MS);
  const yyyy = istShifted.getUTCFullYear();
  const mm = String(istShifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(istShifted.getUTCDate()).padStart(2, '0');
  const hh = String(istShifted.getUTCHours()).padStart(2, '0');
  const min = String(istShifted.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min} IST`;
}
