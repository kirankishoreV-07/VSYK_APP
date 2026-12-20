const units = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
  'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
  'seventeen', 'eighteen', 'nineteen'];
const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function words(n: number): string {
  if (n < 20) return units[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? '-' + units[n % 10] : '');
  const [base, scale] = n >= 10000000 ? [10000000, 'crore'] : n >= 100000 ? [100000, 'lakh']
    : n >= 1000 ? [1000, 'thousand'] : [100, 'hundred'];
  return words(Math.floor(n / base)) + ' ' + scale + (n % base ? ' ' + words(n % base) : '');
}

export function inWords(paise: number) {
  if (!Number.isSafeInteger(paise) || paise < 0) throw Error('Invalid amount');
  const rupees = Math.floor(paise / 100), fraction = paise % 100;
  const value = words(rupees) + (rupees === 1 ? ' rupee' : ' rupees') +
    (fraction ? ' and ' + words(fraction) + (fraction === 1 ? ' paisa' : ' paise') : '') + ' only';
  return value[0].toUpperCase() + value.slice(1);
}
