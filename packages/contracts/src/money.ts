/**
 * Money as every Agentrail surface writes it: US dollars to the cent
 * ("$0.45", "$1,234.50"), the way the chat's spend cards first showed it. An
 * amount above nothing but under a cent keeps two significant digits
 * ("$0.0042"), so a real cost never reads as "$0.00". The web app, the chat's
 * answers and cards, and the API's own words all call this one function.
 */
const cents = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const underACent = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumSignificantDigits: 2,
});

/** A value given as money that is not a number of dollars. */
export class NotAnAmountError extends Error {
  override readonly name = 'NotAnAmountError';

  constructor(amount: number | string) {
    super(`Not an amount of money: ${String(amount)}`);
  }
}

/** An amount of US dollars, as a number or the API's decimal string ("0.4499976"). */
export function formatUsd(amount: number | string): string {
  const value = typeof amount === 'string' ? Number(amount) : amount;
  if (!Number.isFinite(value)) throw new NotAnAmountError(amount);
  const size = Math.abs(value);
  return size > 0 && size < 0.01
    ? underACent.format(value)
    : cents.format(value);
}
