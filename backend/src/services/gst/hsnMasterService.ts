import { HsnMaster, IHsnMaster, IHsnRateRule } from '../../models/HsnMaster';
import { HSN_DATASET_VERSION, HSN_SEED_ENTRIES } from '../../data/hsnSeedData';

const VALID_UQC_CODES = new Set(['PCS', 'NOS', 'SET', 'PRS', 'BOX', 'MTR', 'KGS', 'DOZ', 'PAC']);

export function isValidHsnCodeFormat(code?: string | null): boolean {
  if (!code) return false;
  return /^\d{4}(\d{2}(\d{2})?)?$/.test(String(code).trim());
}

export function isValidUqc(uqc?: string | null): boolean {
  if (!uqc) return false;
  return VALID_UQC_CODES.has(String(uqc).trim().toUpperCase());
}

let seedPromise: Promise<void> | null = null;

/**
 * Idempotently seeds/updates the local CBIC HSN directory.
 * Safe to call repeatedly; never overwrites admin-created custom entries (`isCustom: true`).
 */
export async function ensureHsnMasterSeeded(force = false): Promise<{ seeded: number; version: string }> {
  if (!force && seedPromise) {
    await seedPromise;
    return { seeded: HSN_SEED_ENTRIES.length, version: HSN_DATASET_VERSION };
  }

  const run = async () => {
    for (const entry of HSN_SEED_ENTRIES) {
      await HsnMaster.findOneAndUpdate(
        { code: entry.code, isCustom: { $ne: true } },
        {
          $set: {
            chapter: entry.chapter,
            description: entry.description,
            officialNotes: entry.officialNotes,
            keywords: entry.keywords,
            commonNames: entry.commonNames,
            defaultUqc: entry.defaultUqc,
            classificationSource: entry.classificationSource,
            datasetVersion: entry.datasetVersion,
            rateRules: entry.rateRules,
            isActive: true,
          },
          $setOnInsert: {
            code: entry.code,
            isCustom: false,
          },
        },
        { upsert: true, new: true }
      );
    }
  };

  seedPromise = run();
  try {
    await seedPromise;
  } finally {
    seedPromise = null;
  }

  return { seeded: HSN_SEED_ENTRIES.length, version: HSN_DATASET_VERSION };
}

export async function searchHsnMaster(params: {
  q?: string;
  chapter?: string;
  limit?: number;
}): Promise<IHsnMaster[]> {
  await ensureHsnMasterSeeded();
  const limit = Math.min(Math.max(Number(params.limit) || 25, 1), 100);
  const filter: Record<string, any> = { isActive: true };

  if (params.chapter && /^\d{2}$/.test(params.chapter.trim())) {
    filter.chapter = params.chapter.trim();
  }

  const q = (params.q || '').trim();
  if (q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');
    filter.$or = [
      { code: { $regex: `^${escaped}`, $options: 'i' } },
      { description: regex },
      { keywords: regex },
      { commonNames: regex },
    ];
  }

  return HsnMaster.find(filter).sort({ code: 1 }).limit(limit).lean() as unknown as IHsnMaster[];
}

export async function getHsnByCode(code: string): Promise<IHsnMaster | null> {
  await ensureHsnMasterSeeded();
  const clean = String(code || '').trim();
  if (!isValidHsnCodeFormat(clean)) return null;
  return (await HsnMaster.findOne({ code: clean, isActive: true }).lean()) as IHsnMaster | null;
}

export async function suggestHsnForAttributes(attrs: {
  name?: string;
  categoryName?: string;
  fabric?: string;
  construction?: 'KNITTED' | 'WOVEN' | string;
}): Promise<{
  requiresAdminConfirmation: true;
  suggestions: Array<{
    code: string;
    chapter: string;
    description: string;
    defaultUqc: string;
    matchedTerms: string[];
    datasetVersion: string;
  }>;
}> {
  await ensureHsnMasterSeeded();
  const all = await HsnMaster.find({ isActive: true }).lean();
  const text = [attrs.name, attrs.categoryName, attrs.fabric, attrs.construction]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const tokens = text
    .split(/[\s,/\-_]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3);

  const scored = all
    .map((entry) => {
      const matchedTerms: string[] = [];
      let score = 0;

      if (attrs.construction === 'KNITTED' && entry.chapter === '61') score += 3;
      if (attrs.construction === 'WOVEN' && entry.chapter === '62') score += 3;

      for (const kw of [...(entry.commonNames || []), ...(entry.keywords || [])]) {
        const lkw = kw.toLowerCase();
        if (text.includes(lkw)) {
          score += 5;
          matchedTerms.push(kw);
        } else {
          for (const tok of tokens) {
            if (lkw.includes(tok)) {
              score += 2;
              matchedTerms.push(kw);
              break;
            }
          }
        }
      }

      return { entry, score, matchedTerms: Array.from(new Set(matchedTerms)) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.entry.code.localeCompare(b.entry.code))
    .slice(0, 5);

  return {
    requiresAdminConfirmation: true,
    suggestions: scored.map((s) => ({
      code: s.entry.code,
      chapter: s.entry.chapter,
      description: s.entry.description,
      defaultUqc: s.entry.defaultUqc,
      matchedTerms: s.matchedTerms,
      datasetVersion: s.entry.datasetVersion,
    })),
  };
}

export function getActiveRateRuleForHsn(
  hsn: Pick<IHsnMaster, 'rateRules'>,
  asOfDate: Date = new Date()
): IHsnRateRule | null {
  if (!hsn?.rateRules?.length) return null;
  const ts = asOfDate.getTime();
  const matching = hsn.rateRules.filter((r) => {
    const from = new Date(r.effectiveFrom).getTime();
    const to = r.effectiveTo ? new Date(r.effectiveTo).getTime() : Infinity;
    return ts >= from && ts <= to;
  });
  if (matching.length === 0) return null;
  matching.sort((a, b) => new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime());
  return matching[0];
}
