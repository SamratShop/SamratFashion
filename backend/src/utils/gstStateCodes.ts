/**
 * Official Indian GST State & Union Territory Code Registry,
 * GSTIN Format + Mod-36 Checksum Validator, and IST Financial-Year Utilities.
 */

export interface IndianGstState {
  code: string;
  name: string;
  aliases: string[];
  isUnionTerritory: boolean;
  /** True for UTs without a legislature (UTGST applies instead of SGST). */
  usesUtgst: boolean;
}

export const INDIAN_GST_STATES: IndianGstState[] = [
  { code: '01', name: 'Jammu and Kashmir', aliases: ['jammu & kashmir', 'j&k', 'jk', 'jammu kashmir'], isUnionTerritory: true, usesUtgst: false },
  { code: '02', name: 'Himachal Pradesh', aliases: ['hp', 'himachal'], isUnionTerritory: false, usesUtgst: false },
  { code: '03', name: 'Punjab', aliases: ['pb'], isUnionTerritory: false, usesUtgst: false },
  { code: '04', name: 'Chandigarh', aliases: ['ch'], isUnionTerritory: true, usesUtgst: true },
  { code: '05', name: 'Uttarakhand', aliases: ['uk', 'uttaranchal', 'ua'], isUnionTerritory: false, usesUtgst: false },
  { code: '06', name: 'Haryana', aliases: ['hr'], isUnionTerritory: false, usesUtgst: false },
  { code: '07', name: 'Delhi', aliases: ['new delhi', 'nct of delhi', 'dl'], isUnionTerritory: true, usesUtgst: false },
  { code: '08', name: 'Rajasthan', aliases: ['rj'], isUnionTerritory: false, usesUtgst: false },
  { code: '09', name: 'Uttar Pradesh', aliases: ['up'], isUnionTerritory: false, usesUtgst: false },
  { code: '10', name: 'Bihar', aliases: ['br'], isUnionTerritory: false, usesUtgst: false },
  { code: '11', name: 'Sikkim', aliases: ['sk'], isUnionTerritory: false, usesUtgst: false },
  { code: '12', name: 'Arunachal Pradesh', aliases: ['ar'], isUnionTerritory: false, usesUtgst: false },
  { code: '13', name: 'Nagaland', aliases: ['nl'], isUnionTerritory: false, usesUtgst: false },
  { code: '14', name: 'Manipur', aliases: ['mn'], isUnionTerritory: false, usesUtgst: false },
  { code: '15', name: 'Mizoram', aliases: ['mz'], isUnionTerritory: false, usesUtgst: false },
  { code: '16', name: 'Tripura', aliases: ['tr'], isUnionTerritory: false, usesUtgst: false },
  { code: '17', name: 'Meghalaya', aliases: ['ml'], isUnionTerritory: false, usesUtgst: false },
  { code: '18', name: 'Assam', aliases: ['as'], isUnionTerritory: false, usesUtgst: false },
  { code: '19', name: 'West Bengal', aliases: ['wb'], isUnionTerritory: false, usesUtgst: false },
  { code: '20', name: 'Jharkhand', aliases: ['jh'], isUnionTerritory: false, usesUtgst: false },
  { code: '21', name: 'Odisha', aliases: ['orissa', 'od', 'or'], isUnionTerritory: false, usesUtgst: false },
  { code: '22', name: 'Chhattisgarh', aliases: ['chattisgarh', 'cg', 'ct'], isUnionTerritory: false, usesUtgst: false },
  { code: '23', name: 'Madhya Pradesh', aliases: ['mp'], isUnionTerritory: false, usesUtgst: false },
  { code: '24', name: 'Gujarat', aliases: ['gj'], isUnionTerritory: false, usesUtgst: false },
  { code: '26', name: 'Dadra and Nagar Haveli and Daman and Diu', aliases: ['dadra and nagar haveli', 'daman and diu', 'dnhdd', 'dd', 'dn', 'dadra & nagar haveli and daman & diu'], isUnionTerritory: true, usesUtgst: true },
  { code: '27', name: 'Maharashtra', aliases: ['mh'], isUnionTerritory: false, usesUtgst: false },
  { code: '29', name: 'Karnataka', aliases: ['ka'], isUnionTerritory: false, usesUtgst: false },
  { code: '30', name: 'Goa', aliases: ['ga'], isUnionTerritory: false, usesUtgst: false },
  { code: '31', name: 'Lakshadweep', aliases: ['ld'], isUnionTerritory: true, usesUtgst: true },
  { code: '32', name: 'Kerala', aliases: ['kl'], isUnionTerritory: false, usesUtgst: false },
  { code: '33', name: 'Tamil Nadu', aliases: ['tn', 'tamilnadu'], isUnionTerritory: false, usesUtgst: false },
  { code: '34', name: 'Puducherry', aliases: ['pondicherry', 'py'], isUnionTerritory: true, usesUtgst: false },
  { code: '35', name: 'Andaman and Nicobar Islands', aliases: ['andaman & nicobar islands', 'andaman and nicobar', 'an'], isUnionTerritory: true, usesUtgst: true },
  { code: '36', name: 'Telangana', aliases: ['ts', 'tg'], isUnionTerritory: false, usesUtgst: false },
  { code: '37', name: 'Andhra Pradesh', aliases: ['ap'], isUnionTerritory: false, usesUtgst: false },
  { code: '38', name: 'Ladakh', aliases: ['la'], isUnionTerritory: true, usesUtgst: true },
  { code: '97', name: 'Other Territory', aliases: ['ot'], isUnionTerritory: true, usesUtgst: true },
];

const STATE_BY_CODE = new Map<string, IndianGstState>();
const STATE_BY_LOOKUP = new Map<string, IndianGstState>();

for (const st of INDIAN_GST_STATES) {
  STATE_BY_CODE.set(st.code, st);
  STATE_BY_LOOKUP.set(st.name.toLowerCase(), st);
  for (const alias of st.aliases) {
    STATE_BY_LOOKUP.set(alias.toLowerCase(), st);
  }
}

export function getGstStateByCode(code?: string | null): IndianGstState | null {
  if (!code) return null;
  const clean = String(code).trim().padStart(2, '0');
  return STATE_BY_CODE.get(clean) || null;
}

export function resolveIndianGstState(stateInput?: string | null): IndianGstState | null {
  if (!stateInput) return null;
  const clean = String(stateInput).trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return null;
  if (/^\d{1,2}$/.test(clean)) {
    return getGstStateByCode(clean);
  }
  const exact = STATE_BY_LOOKUP.get(clean);
  if (exact) return exact;
  // Normalize '&' vs 'and'
  const normalized = clean.replace(/&/g, 'and').replace(/\s+/g, ' ');
  return STATE_BY_LOOKUP.get(normalized) || null;
}

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Computes the official GSTIN 15th-character Mod-36 checksum digit.
 */
export function computeGstinCheckDigit(gstin14: string): string {
  let factor = 2;
  let sum = 0;
  const mod = 36;
  for (let i = gstin14.length - 1; i >= 0; i--) {
    const codePoint = GSTIN_CHARS.indexOf(gstin14[i]);
    if (codePoint < 0) return '';
    let addend = factor * codePoint;
    factor = factor === 2 ? 1 : 2;
    addend = Math.floor(addend / mod) + (addend % mod);
    sum += addend;
  }
  const remainder = sum % mod;
  const checkCodePoint = (mod - remainder) % mod;
  return GSTIN_CHARS[checkCodePoint];
}

export interface GstinValidationResult {
  valid: boolean;
  normalized: string;
  stateCode?: string;
  stateName?: string;
  pan?: string;
  error?: string;
}

export function validateGstin(
  rawGstin?: string | null,
  expectedStateCode?: string | null
): GstinValidationResult {
  const normalized = String(rawGstin || '').trim().toUpperCase();
  if (!normalized) {
    return { valid: false, normalized: '', error: 'GSTIN is required' };
  }
  if (!GSTIN_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'GSTIN must be 15 characters matching official format (e.g. 09AABCS1429B1Z5)',
    };
  }
  const stateCode = normalized.slice(0, 2);
  const stateInfo = getGstStateByCode(stateCode);
  if (!stateInfo) {
    return {
      valid: false,
      normalized,
      error: `Invalid GST state code "${stateCode}" in GSTIN`,
    };
  }
  const expectedCheck = computeGstinCheckDigit(normalized.slice(0, 14));
  if (expectedCheck !== normalized[14]) {
    return {
      valid: false,
      normalized,
      error: 'GSTIN checksum digit is invalid',
    };
  }
  if (expectedStateCode) {
    const cleanExpected = String(expectedStateCode).trim().padStart(2, '0');
    if (cleanExpected !== stateCode) {
      return {
        valid: false,
        normalized,
        error: `GSTIN state code (${stateCode}) does not match registered address state code (${cleanExpected})`,
      };
    }
  }
  return {
    valid: true,
    normalized,
    stateCode,
    stateName: stateInfo.name,
    pan: normalized.slice(2, 12),
  };
}

/**
 * Converts a UTC Date to IST (UTC+05:30) calendar parts and Indian Financial Year.
 * Indian FY runs from 1 April to 31 March.
 */
export function getIndianFinancialYear(date: Date = new Date()): {
  financialYear: string;
  fyLabel: string;
  shortCode: string;
  startYear: number;
  endYear: number;
  istYear: number;
  istMonth: number;
  istDay: number;
} {
  const istMs = date.getTime() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  const istYear = ist.getUTCFullYear();
  const istMonth = ist.getUTCMonth() + 1; // 1..12
  const istDay = ist.getUTCDate();

  const startYear = istMonth >= 4 ? istYear : istYear - 1;
  const endYear = startYear + 1;
  const financialYear = `${startYear}-${String(endYear).slice(-2)}`;
  const fyLabel = `${String(startYear).slice(-2)}-${String(endYear).slice(-2)}`;
  const shortCode = `${String(startYear).slice(-2)}${String(endYear).slice(-2)}`;

  return { financialYear, fyLabel, shortCode, startYear, endYear, istYear, istMonth, istDay };
}

/**
 * Returns UTC Date boundaries for an Indian Financial Year (1 Apr 00:00:00 IST to 31 Mar 23:59:59.999 IST).
 */
export function getFinancialYearRangeUtc(financialYear: string): { start: Date; end: Date } {
  const match = String(financialYear).trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) {
    throw new Error(`Invalid financial year format "${financialYear}". Expected YYYY-YY (e.g. 2026-27)`);
  }
  const startYear = Number(match[1]);
  const endYear = startYear + 1;
  const start = new Date(Date.UTC(startYear, 3, 1, 0, 0, 0, 0) - 330 * 60 * 1000);
  const end = new Date(Date.UTC(endYear, 2, 31, 23, 59, 59, 999) - 330 * 60 * 1000);
  return { start, end };
}
