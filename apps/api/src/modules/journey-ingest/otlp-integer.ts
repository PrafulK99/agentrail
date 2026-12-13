import { ValidationError } from '../../errors/index.js';

function refusedInteger(): ValidationError {
  return new ValidationError(
    'OTLP integer fields require whole numbers in their supported range.',
  );
}

/** Canonical decimal form, including ProtoJSON's integer exponent notation. */
export function integerText(raw: string): string {
  if (raw.length > 128 || !/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(raw))
    throw refusedInteger();
  const exponentAt = raw.search(/[eE]/u);
  const significand = exponentAt < 0 ? raw : raw.slice(0, exponentAt);
  const digits = significand.replace(/[-.]/gu, '').replace(/^0+/u, '');
  if (digits.length === 0) return '0';
  const exponent = exponentAt < 0 ? 0 : Number(raw.slice(exponentAt + 1));
  const point = significand.indexOf('.');
  const scale = exponent - (point < 0 ? 0 : significand.length - point - 1);
  if (!Number.isInteger(exponent) || Math.abs(scale) > 128)
    throw refusedInteger();
  let integer: string;
  if (scale < 0) {
    if (-scale > digits.length || /[^0]/u.test(digits.slice(scale)))
      throw refusedInteger();
    integer = digits.slice(0, scale);
  } else {
    if (digits.length + scale > 20) throw refusedInteger();
    integer = digits + '0'.repeat(scale);
  }
  return raw.startsWith('-') ? `-${integer}` : integer;
}
