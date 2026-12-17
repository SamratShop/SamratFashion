export const INDIAN_STATES_AND_UTS: readonly string[] = [
  "Andaman and Nicobar Islands",
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chandigarh",
  "Chhattisgarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jammu and Kashmir",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Ladakh",
  "Lakshadweep",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Puducherry",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Other Territory",
] as const;

const STATE_ALIASES: Record<string, string> = {
  "andaman & nicobar islands": "Andaman and Nicobar Islands",
  "andaman and nicobar": "Andaman and Nicobar Islands",
  "an": "Andaman and Nicobar Islands",
  "ap": "Andhra Pradesh",
  "ar": "Arunachal Pradesh",
  "as": "Assam",
  "br": "Bihar",
  "ch": "Chandigarh",
  "chattisgarh": "Chhattisgarh",
  "cg": "Chhattisgarh",
  "ct": "Chhattisgarh",
  "dadra and nagar haveli": "Dadra and Nagar Haveli and Daman and Diu",
  "daman and diu": "Dadra and Nagar Haveli and Daman and Diu",
  "dadra & nagar haveli and daman & diu": "Dadra and Nagar Haveli and Daman and Diu",
  "dnhdd": "Dadra and Nagar Haveli and Daman and Diu",
  "dd": "Dadra and Nagar Haveli and Daman and Diu",
  "dn": "Dadra and Nagar Haveli and Daman and Diu",
  "new delhi": "Delhi",
  "nct of delhi": "Delhi",
  "dl": "Delhi",
  "ga": "Goa",
  "gj": "Gujarat",
  "hr": "Haryana",
  "hp": "Himachal Pradesh",
  "himachal": "Himachal Pradesh",
  "jammu & kashmir": "Jammu and Kashmir",
  "jammu kashmir": "Jammu and Kashmir",
  "j&k": "Jammu and Kashmir",
  "jk": "Jammu and Kashmir",
  "jh": "Jharkhand",
  "ka": "Karnataka",
  "kl": "Kerala",
  "la": "Ladakh",
  "ld": "Lakshadweep",
  "mp": "Madhya Pradesh",
  "mh": "Maharashtra",
  "mn": "Manipur",
  "ml": "Meghalaya",
  "mz": "Mizoram",
  "nl": "Nagaland",
  "orissa": "Odisha",
  "od": "Odisha",
  "or": "Odisha",
  "pondicherry": "Puducherry",
  "py": "Puducherry",
  "pb": "Punjab",
  "rj": "Rajasthan",
  "sk": "Sikkim",
  "tn": "Tamil Nadu",
  "tamilnadu": "Tamil Nadu",
  "ts": "Telangana",
  "tg": "Telangana",
  "tr": "Tripura",
  "up": "Uttar Pradesh",
  "uk": "Uttarakhand",
  "ua": "Uttarakhand",
  "uttaranchal": "Uttarakhand",
  "wb": "West Bengal",
  "ot": "Other Territory",
};

const CANONICAL_BY_LOWER = new Map<string, string>(
  INDIAN_STATES_AND_UTS.map((s) => [s.toLowerCase(), s])
);

export function normalizeIndianStateName(input?: string | null): string {
  if (!input) return "";
  const cleaned = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleaned) return "";
  return CANONICAL_BY_LOWER.get(cleaned) || STATE_ALIASES[cleaned] || "";
}

/**
 * Deterministic 2-digit Indian PIN prefix fallback for unambiguous states
 * when the external India Post API is unavailable or slow.
 */
export function inferStateFromPincodePrefix(pincode: string): string {
  if (!/^\d{6}$/.test(pincode)) return "";
  const p2 = Number(pincode.slice(0, 2));
  if (p2 === 11) return "Delhi";
  if (p2 === 12 || p2 === 13) return "Haryana";
  if (p2 === 14 || p2 === 15) return "Punjab";
  if (p2 === 17) return "Himachal Pradesh";
  if (p2 === 18) return "Jammu and Kashmir";
  if (p2 >= 20 && p2 <= 28) return "Uttar Pradesh";
  if (p2 >= 30 && p2 <= 34) return "Rajasthan";
  if (p2 >= 36 && p2 <= 39) return "Gujarat";
  if (p2 >= 40 && p2 <= 44) return "Maharashtra";
  if (p2 >= 45 && p2 <= 48) return "Madhya Pradesh";
  if (p2 === 49) return "Chhattisgarh";
  if (p2 === 50) return "Telangana";
  if (p2 >= 51 && p2 <= 53) return "Andhra Pradesh";
  if (p2 >= 56 && p2 <= 59) return "Karnataka";
  if (p2 >= 60 && p2 <= 64) return "Tamil Nadu";
  if (p2 >= 67 && p2 <= 69) return "Kerala";
  if (p2 >= 70 && p2 <= 74) return "West Bengal";
  if (p2 >= 75 && p2 <= 77) return "Odisha";
  if (p2 === 78) return "Assam";
  if (p2 >= 80 && p2 <= 82) return "Bihar";
  return "";
}

export interface PincodeLookupResult {
  state: string;
  city: string;
}

export async function lookupIndianPincode(
  pincode: string,
  signal?: AbortSignal
): Promise<PincodeLookupResult | null> {
  const cleanPin = pincode.replace(/\D/g, "");
  if (cleanPin.length !== 6) return null;

  const fallbackState = inferStateFromPincodePrefix(cleanPin);
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), 3500);

  const onParentAbort = () => timeoutController.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      return null;
    }
    signal.addEventListener("abort", onParentAbort, { once: true });
  }

  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${cleanPin}`, {
      signal: timeoutController.signal,
    });
    if (!res.ok) {
      return fallbackState ? { state: fallbackState, city: "" } : null;
    }
    const payload = await res.json();
    const first = Array.isArray(payload) ? payload[0] : null;
    const postOffice =
      first?.Status === "Success" && Array.isArray(first.PostOffice) && first.PostOffice.length > 0
        ? first.PostOffice[0]
        : null;

    if (!postOffice) {
      return fallbackState ? { state: fallbackState, city: "" } : null;
    }

    const state = normalizeIndianStateName(postOffice.State) || fallbackState;
    const city = String(postOffice.District || postOffice.Division || "").trim();
    return { state, city };
  } catch {
    if (signal?.aborted) return null;
    return fallbackState ? { state: fallbackState, city: "" } : null;
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onParentAbort);
  }
}
