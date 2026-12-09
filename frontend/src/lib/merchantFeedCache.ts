export interface MerchantFeedCacheEntry {
  xml: string;
  itemCount: number;
  generatedAt: number;
}

let cachedFeed: MerchantFeedCacheEntry | null = null;

export function getCachedMerchantFeed(): MerchantFeedCacheEntry | null {
  return cachedFeed;
}

export function setCachedMerchantFeed(entry: MerchantFeedCacheEntry): void {
  cachedFeed = entry;
}

export function clearMerchantFeedCache(): void {
  cachedFeed = null;
}
