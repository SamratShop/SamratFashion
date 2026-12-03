const DRAFT_PREFIX = "vc_form_draft:";
const DEFAULT_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

interface StoredDraft<T> {
  data: T;
  expiresAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getSessionStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Persists non-sensitive form draft fields in sessionStorage so navigating to
 * a link (e.g. Privacy Policy or Terms) and pressing Back preserves user input.
 * Never pass passwords, tokens, or payment secrets to this helper.
 */
export function saveFormDraft<T>(
  key: string,
  data: T,
  ttlMs = DEFAULT_TTL_MS,
  storage: StorageLike | null = getSessionStorage()
): void {
  if (!storage) return;
  try {
    const payload: StoredDraft<T> = {
      data,
      expiresAt: Date.now() + ttlMs,
    };
    storage.setItem(`${DRAFT_PREFIX}${key}`, JSON.stringify(payload));
  } catch {
    // Ignore quota or private-browsing storage restrictions
  }
}

export function loadFormDraft<T>(
  key: string,
  storage: StorageLike | null = getSessionStorage(),
  nowMs = Date.now()
): T | null {
  if (!storage) return null;
  const fullKey = `${DRAFT_PREFIX}${key}`;
  try {
    const raw = storage.getItem(fullKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraft<T>>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.expiresAt !== "number" ||
      parsed.expiresAt <= nowMs ||
      !("data" in parsed)
    ) {
      storage.removeItem(fullKey);
      return null;
    }
    return parsed.data as T;
  } catch {
    try {
      storage.removeItem(fullKey);
    } catch {
      // Ignore
    }
    return null;
  }
}

export function clearFormDraft(
  key: string,
  storage: StorageLike | null = getSessionStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(`${DRAFT_PREFIX}${key}`);
  } catch {
    // Ignore
  }
}
