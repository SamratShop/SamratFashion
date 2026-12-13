export function normalizeIndianPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  let tenDigits = digits;
  if (digits.length === 12 && digits.startsWith("91")) {
    tenDigits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("0")) {
    tenDigits = digits.slice(1);
  }
  return /^[6-9]\d{9}$/.test(tenDigits) ? tenDigits : null;
}

export function extractApiError(
  error: unknown,
  fallback = "An unexpected error occurred. Please try again."
): string {
  if (error && typeof error === "object" && "response" in error) {
    const resp = (error as { response?: { data?: { message?: unknown } } }).response;
    if (resp?.data && typeof resp.data.message === "string" && resp.data.message.trim()) {
      return resp.data.message;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return fallback;
}
