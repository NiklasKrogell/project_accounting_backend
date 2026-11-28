// The payment reference of an invoice: a Finnish reference number
// (viitenumero) or an international RF creditor reference (ISO 11649). Both
// carry check digits, so a mistyped reference is caught before the invoice is
// paid with it. A purchase invoice's is typed from the invoice; a sales
// invoice's is built from its number (finnishReference).

import { mod97 } from './mod97';

// References are stored without spaces, in upper case (RF).
export function normalizePaymentReference(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase();
}

// Expects a normalized reference.
export function isValidPaymentReference(reference: string): boolean {
  return reference.startsWith('RF')
    ? isValidRfReference(reference)
    : isValidFinnishReference(reference);
}

const FINNISH_WEIGHTS = [7, 3, 1];

// A Finnish reference is 4-20 digits, the last of them the check digit: the
// digits before it are weighted 7, 3, 1, 7, 3, 1 ... from the right, and the
// check digit takes the sum up to the next multiple of ten.
function finnishCheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    sum += Number(body[body.length - 1 - i]) * FINNISH_WEIGHTS[i % 3]!;
  }
  return (10 - (sum % 10)) % 10;
}

function isValidFinnishReference(reference: string): boolean {
  if (!/^\d{4,20}$/.test(reference)) return false;
  return finnishCheckDigit(reference.slice(0, -1)) === Number(reference.slice(-1));
}

// The Finnish reference number for a base of 3-19 digits (a sales invoice's
// number): the base and its check digit. The base must not start with a zero,
// since banks drop leading zeros and the reference would come out shorter.
export function finnishReference(base: string): string {
  if (!/^[1-9]\d{2,18}$/.test(base)) {
    throw new RangeError(`A reference is built from 3-19 digits, not from: ${base}`);
  }
  return `${base}${finnishCheckDigit(base)}`;
}

// An RF reference is RF, two check digits and 1-21 letters or digits; like an
// IBAN, it is valid when moving its first four characters to the end leaves a
// number that is 1 modulo 97.
function isValidRfReference(reference: string): boolean {
  if (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(reference)) return false;
  return mod97(reference.slice(4) + reference.slice(0, 4)) === 1;
}
