const SENSITIVE_KEY_PATTERN =
  /^(gstin|customerGstin|supplierGstin|pan|panNumber|registeredAddress|address|addressLine1|addressLine2|street|postalCode|pincode|pinCode)$/i;

const SECRET_KEY_PATTERN =
  /(token|secret|password|passcode|api[-_]?key|private[-_]?key|access[-_]?key|webhook[-_]?secret|authorization|cookie|jwt|otp|salt|signature)/i;

export const REDACTED_VALUE = '[REDACTED]';

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== 'object') return false;
  if (Array.isArray(val) || val instanceof Date || val instanceof RegExp) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively redacts sensitive fields (GSTIN, PAN, addresses, tokens/secrets/keys)
 * from audit log metadata while preserving non-sensitive diff fields.
 */
export function redactAuditMetadata<T = unknown>(input: T, seen = new WeakSet<object>(), depth = 0): T {
  if (input === null || input === undefined || typeof input !== 'object') {
    return input;
  }
  if (depth > 12) return input;
  if (seen.has(input as object)) return input;
  seen.add(input as object);

  if (Array.isArray(input)) {
    return input.map((item) => redactAuditMetadata(item, seen, depth + 1)) as unknown as T;
  }

  if (!isPlainObject(input)) {
    return input;
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(key) || SECRET_KEY_PATTERN.test(key)) {
      if (val === null || val === undefined || val === '') {
        out[key] = val;
      } else {
        out[key] = REDACTED_VALUE;
      }
      continue;
    }
    out[key] = redactAuditMetadata(val, seen, depth + 1);
  }
  return out as T;
}
