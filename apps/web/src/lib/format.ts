const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function formatInr(
  amount: string | number,
  options: { showPlus?: boolean; symbol?: string } = {},
): string {
  const symbol = options.symbol ?? '₹';
  const raw = typeof amount === 'number' ? amount.toFixed(2) : amount.trim();
  const isNegative = raw.startsWith('-');
  const unsigned = isNegative ? raw.slice(1) : raw;
  const [wholeRaw = '0', fracRaw = '00'] = unsigned.split('.');
  const frac = fracRaw.padEnd(2, '0').slice(0, 2);

  let formattedWhole = wholeRaw.replace(/^0+(?=\d)/, '') || '0';
  if (formattedWhole.length > 3) {
    const lastThree = formattedWhole.slice(-3);
    const rest = formattedWhole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    formattedWhole = `${rest},${lastThree}`;
  }

  const sign = isNegative ? '-' : options.showPlus && Number(unsigned) > 0 ? '+' : '';
  return `${sign}${symbol}${formattedWhole}.${frac}`;
}

export function formatIstDateTime(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(parsed);
}

export function formatIstDateOnly(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) {
    return isoString;
  }
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
  }).format(parsed);
}

export function getTodayIstDateString(date: Date = new Date()): string {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getCurrentIstMonthString(date: Date = new Date()): string {
  return getTodayIstDateString(date).slice(0, 7);
}
