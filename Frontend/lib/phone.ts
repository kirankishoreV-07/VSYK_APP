/**
 * Reduce anything a customer types or pastes to the 10-digit number VSYK
 * stores. The country code is only removed when the number is too long to be
 * local: plenty of real Indian mobile numbers start with 91.
 */
export function toLocalMobile(input: string): string {
  let digits = input.replace(/\D/g, '');
  if (digits.length > 10 && digits.startsWith('0')) digits = digits.replace(/^0+/, '');
  if (digits.length > 10 && digits.startsWith('91')) digits = digits.slice(2);
  return digits.slice(0, 10);
}

export const isIndianMobile = (digits: string) => /^[6-9]\d{9}$/.test(digits);
