const DEVANAGARI_DIGITS: Record<string, string> = {
  '०': '0',
  '१': '1',
  '२': '2',
  '३': '3',
  '४': '4',
  '५': '5',
  '६': '6',
  '७': '7',
  '८': '8',
  '९': '9',
};

const UNIT_WORDS: Record<string, number> = {
  ek: 1,
  do: 2,
  teen: 3,
  char: 4,
  chaar: 4,
  panch: 5,
  paanch: 5,
  chhe: 6,
  che: 6,
  saat: 7,
  aath: 8,
  ath: 8,
  nau: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
  terah: 13,
  chaudah: 14,
  pandrah: 15,
  solah: 16,
  satrah: 17,
  atharah: 18,
  unnis: 19,
  bees: 20,
  pachchees: 25,
  pachis: 25,
  tees: 30,
  chalis: 40,
  pachas: 50,
  pachaas: 50,
  saath: 60,
  sattar: 70,
  assi: 80,
  nabbe: 90,
};

const SCALE_WORDS: Record<string, number> = {
  sau: 100,
  so: 100,
  hazaar: 1000,
  hazar: 1000,
  lakh: 100000,
  lac: 100000,
};

// Hindi verb stems that frequently precede "do" ("likh do", "de do", "daal do", "kar do")
const HINDI_VERB_BEFORE_DO = new Set([
  'likh',
  'de',
  'daal',
  'dal',
  'kar',
  'bhej',
  'bata',
  'rakh',
  'sun',
  'bol',
  'chod',
  'jod',
]);

export function normalizeDevanagariDigits(text: string): string {
  return text.replace(/[०-९]/g, (digit) => DEVANAGARI_DIGITS[digit] ?? digit);
}

/**
 * Extracts the first contiguous numeric/Hindi number-word phrase from an utterance
 * (e.g. "paanch sau", "dhai hazaar", "do hazaar paanch sau", "dedh sau"), ignoring
 * trailing Hindi auxiliary verbs such as "likh do" / "de do".
 */
export function parseHindiNumberWords(phrase: string): number | null {
  const normalized = normalizeDevanagariDigits(phrase)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.]/gu, ' ')
    .trim();

  if (!normalized) {
    return null;
  }

  const tokens = normalized.split(/\s+/).filter(Boolean);
  let total = 0;
  let current = 0;
  let matchedAny = false;
  let modifier: 'sawa' | 'saadhe' | 'paune' | 'dedh' | 'dhai' | null = null;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    const prevToken = i > 0 ? tokens[i - 1] : undefined;

    if (token === 'do' && prevToken && HINDI_VERB_BEFORE_DO.has(prevToken)) {
      if (matchedAny) {
        break;
      }
      continue;
    }

    if (token === 'sawa' || token === 'savva') {
      modifier = 'sawa';
      matchedAny = true;
      continue;
    }
    if (token === 'saadhe' || token === 'sadhe') {
      modifier = 'saadhe';
      matchedAny = true;
      continue;
    }
    if (token === 'paune') {
      modifier = 'paune';
      matchedAny = true;
      continue;
    }
    if (token === 'dedh') {
      modifier = 'dedh';
      current = 1.5;
      matchedAny = true;
      continue;
    }
    if (token === 'dhai' || token === 'adhaai') {
      modifier = 'dhai';
      current = 2.5;
      matchedAny = true;
      continue;
    }

    if (/^\d+(?:\.\d+)?$/.test(token)) {
      current += Number(token);
      matchedAny = true;
      continue;
    }

    const unit = UNIT_WORDS[token];
    if (unit !== undefined) {
      if (modifier === 'sawa') {
        current += unit + 0.25;
      } else if (modifier === 'saadhe') {
        current += unit + 0.5;
      } else if (modifier === 'paune') {
        current += unit - 0.25;
      } else {
        current += unit;
      }
      modifier = null;
      matchedAny = true;
      continue;
    }

    const scale = SCALE_WORDS[token];
    if (scale !== undefined) {
      let factor = current;
      if (factor === 0) {
        if (modifier === 'sawa') {
          factor = 1.25;
        } else if (modifier === 'paune') {
          factor = 0.75;
        } else if (modifier === 'saadhe') {
          factor = 1.5;
        } else {
          factor = 1;
        }
      } else if (modifier === 'sawa') {
        factor = current + 0.25;
      } else if (modifier === 'saadhe') {
        factor = current + 0.5;
      } else if (modifier === 'paune') {
        factor = current - 0.25;
      }

      total += Math.round(factor * scale);
      current = 0;
      modifier = null;
      matchedAny = true;
      continue;
    }

    // Stop once a contiguous number phrase ends so unrelated trailing words can't corrupt it
    if (matchedAny && token !== 'aur') {
      break;
    }
  }

  if (!matchedAny) {
    return null;
  }

  if (current > 0 && modifier === null) {
    total += current;
  } else if (current === 0 && modifier !== null) {
    if (modifier === 'dedh') {
      total += 1.5;
    } else if (modifier === 'dhai') {
      total += 2.5;
    }
  }

  return total > 0 ? total : null;
}
