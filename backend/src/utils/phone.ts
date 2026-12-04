/**
 * Normalizes an Indian mobile number to its canonical 10-digit form (starting with 6-9).
 * Accepts formats like "9876543210", "+919876543210", "+91 98765 43210", "919876543210", "09876543210".
 * Returns null if the input is not a valid 10-digit Indian mobile number.
 */
export function normalizeIndianPhone(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const digits = raw.replace(/\D/g, "");

  let tenDigits = digits;
  if (digits.length === 12 && digits.startsWith("91")) {
    tenDigits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("0")) {
    tenDigits = digits.slice(1);
  }

  if (!/^[6-9]\d{9}$/.test(tenDigits)) {
    return null;
  }

  return tenDigits;
}

/**
 * Returns candidate formats for querying legacy User.phone records that may
 * have been saved with or without a +91 / 91 prefix.
 */
export function phoneLookupCandidates(canonicalTenDigit: string): string[] {
  return [canonicalTenDigit, `+91${canonicalTenDigit}`, `91${canonicalTenDigit}`];
}
