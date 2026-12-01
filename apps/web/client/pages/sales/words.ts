const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function below1000(n: number): string {
  const parts: string[] = [];
  if (n >= 100) { parts.push(`${ONES[Math.floor(n / 100)]} hundred`); n %= 100; if (n) parts.push('and'); }
  if (n >= 20) { parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '')); }
  else if (n > 0) parts.push(ONES[n]);
  return parts.join(' ');
}

function integerWords(n: number): string {
  if (n === 0) return 'zero';
  const units: [number, string][] = [[1_000_000_000, 'billion'], [1_000_000, 'million'], [1_000, 'thousand']];
  const out: string[] = [];
  for (const [v, name] of units) {
    if (n >= v) { out.push(`${below1000(Math.floor(n / v))} ${name}`); n %= v; }
  }
  if (n > 0) out.push(below1000(n));
  return out.join(' ');
}

/** 1050000 fils -> "UAE Dirhams Ten Thousand Five Hundred Only" */
export function dirhamsInWords(fils: number): string {
  const neg = fils < 0;
  const abs = Math.abs(fils);
  const dirhams = Math.floor(abs / 100);
  const rest = abs % 100;
  const cap = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());
  let s = `UAE Dirhams ${cap(integerWords(dirhams))}`;
  if (rest) s += ` and ${cap(integerWords(rest))} Fils`;
  return `${neg ? 'Minus ' : ''}${s} Only`;
}
