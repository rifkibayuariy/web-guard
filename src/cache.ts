/**
 * In-Browser Asset Caching (Cache API with graceful fallback)
 * Ensures model & vector assets are downloaded once per origin
 */

export const DEFAULT_CACHE_NAME = "ai-bouncer-cache-v1";

export class AssetCache {
  private cacheName: string;

  constructor(cacheName = DEFAULT_CACHE_NAME) {
    this.cacheName = cacheName;
  }

  private isCacheAvailable(): boolean {
    return typeof caches !== "undefined" && typeof caches.open === "function";
  }

  private async fetchFromNetwork(url: string): Promise<Response> {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`.trim());
    }
    return res;
  }

  public async fetchWithCache(url: string, responseType: "json" | "arrayBuffer"): Promise<any> {
    if (!this.isCacheAvailable()) {
      const res = await this.fetchFromNetwork(url);
      return responseType === "json" ? res.json() : res.arrayBuffer();
    }

    let cache: Cache | null = null;
    try {
      cache = await caches.open(this.cacheName);
      const cachedResponse = await cache.match(url);
      if (cachedResponse && cachedResponse.ok) {
        try {
          return responseType === "json"
            ? await cachedResponse.json()
            : await cachedResponse.arrayBuffer();
        } catch {
          await cache.delete(url).catch(() => false);
        }
      }
    } catch {
      // CacheStorage unavailable or blocked (e.g., insecure HTTP context or private mode)
      cache = null;
    }

    const networkResponse = await this.fetchFromNetwork(url);

    if (cache) {
      try {
        await cache.put(url, networkResponse.clone());
      } catch {
        // Ignore quota exceeded or opaque/unsupported scheme errors
      }
    }

    return responseType === "json" ? networkResponse.json() : networkResponse.arrayBuffer();
  }

  public async getCachedUrls(): Promise<string[]> {
    if (!this.isCacheAvailable()) return [];
    try {
      const cache = await caches.open(this.cacheName);
      const keys = await cache.keys();
      return keys.map(req => req.url);
    } catch {
      return [];
    }
  }

  public async clearCache(): Promise<boolean> {
    if (!this.isCacheAvailable()) return false;
    try {
      return await caches.delete(this.cacheName);
    } catch {
      return false;
    }
  }
}
