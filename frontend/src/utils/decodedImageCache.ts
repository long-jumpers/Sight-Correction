export type DecodedSource = ImageBitmap | HTMLImageElement;

interface CacheEntry {
  slotKey: string;
  url: string;
  source: DecodedSource;
  refs: number;
  retired: boolean;
}

const MAX_SLOTS = 6;
const slotCache = new Map<string, CacheEntry>();
const entryBySource = new Map<DecodedSource, CacheEntry>();
const pendingDecodes = new Map<string, Promise<DecodedSource>>();
const pendingControllers = new Map<string, AbortController>();
const latestRequestedUrlBySlot = new Map<string, string>();

function closeIfBitmap(src: DecodedSource | null | undefined): void {
  if (src && typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap) {
    src.close();
  }
}

export function getImageSlotKey(url: string): string {
  if (!url) return "";
  const qIdx = url.indexOf("?");
  return qIdx >= 0 ? url.slice(0, qIdx) : url;
}

function finalizeEntryIfUnused(entry: CacheEntry): void {
  if (entry.retired && entry.refs <= 0) {
    entryBySource.delete(entry.source);
    closeIfBitmap(entry.source);
  }
}

function retireEntry(entry: CacheEntry): void {
  entry.retired = true;
  if (slotCache.get(entry.slotKey) === entry) {
    slotCache.delete(entry.slotKey);
  }
  finalizeEntryIfUnused(entry);
}

function abortSlotPending(slotKey: string, exceptUrl?: string): void {
  const ctrl = pendingControllers.get(slotKey);
  if (ctrl) {
    const latest = latestRequestedUrlBySlot.get(slotKey);
    if (!exceptUrl || latest !== exceptUrl) {
      ctrl.abort();
      pendingControllers.delete(slotKey);
    }
  }
}

function storeSlotEntry(slotKey: string, url: string, source: DecodedSource): CacheEntry {
  const existing = slotCache.get(slotKey);
  if (existing) {
    if (existing.url === url && existing.source === source && !existing.retired) {
      slotCache.delete(slotKey);
      slotCache.set(slotKey, existing);
      return existing;
    }
    retireEntry(existing);
  }

  const entry: CacheEntry = {
    slotKey,
    url,
    source,
    refs: 0,
    retired: false,
  };
  slotCache.set(slotKey, entry);
  entryBySource.set(source, entry);

  while (slotCache.size > MAX_SLOTS) {
    const oldestKey = slotCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = slotCache.get(oldestKey);
    if (!oldest) {
      slotCache.delete(oldestKey);
      continue;
    }
    retireEntry(oldest);
  }

  return entry;
}

export function getCachedDecodedImage(url: string): DecodedSource | null {
  if (!url) return null;
  const slotKey = getImageSlotKey(url);
  const entry = slotCache.get(slotKey);
  if (!entry || entry.retired || entry.url !== url) {
    return null;
  }
  slotCache.delete(slotKey);
  slotCache.set(slotKey, entry);
  return entry.source;
}

export function retainDecodedImage(source: DecodedSource | null | undefined): void {
  if (!source) return;
  const entry = entryBySource.get(source);
  if (entry) {
    entry.refs += 1;
  }
}

export function releaseDecodedImage(source: DecodedSource | null | undefined): void {
  if (!source) return;
  const entry = entryBySource.get(source);
  if (!entry) {
    closeIfBitmap(source);
    return;
  }
  entry.refs = Math.max(0, entry.refs - 1);
  finalizeEntryIfUnused(entry);
}

export function clearDecodedImageSlot(urlOrSlot: string): void {
  if (!urlOrSlot) return;
  const slotKey = getImageSlotKey(urlOrSlot);
  abortSlotPending(slotKey);
  latestRequestedUrlBySlot.delete(slotKey);
  const entry = slotCache.get(slotKey);
  if (entry) {
    retireEntry(entry);
  }
}

export function loadAndDecodeImage(url: string): Promise<DecodedSource> {
  if (!url) {
    return Promise.reject(new Error("Empty image URL"));
  }
  const cached = getCachedDecodedImage(url);
  if (cached) return Promise.resolve(cached);

  const existing = pendingDecodes.get(url);
  if (existing) return existing;

  const slotKey = getImageSlotKey(url);
  abortSlotPending(slotKey, url);
  latestRequestedUrlBySlot.set(slotKey, url);

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  if (controller) {
    pendingControllers.set(slotKey, controller);
  }

  const task = (
    typeof createImageBitmap === "function"
      ? fetch(url, controller ? { signal: controller.signal } : undefined)
          .then((res) => {
            if (!res.ok) throw new Error(`Failed to fetch image (${res.status})`);
            return res.blob();
          })
          .then((blob) => {
            if (latestRequestedUrlBySlot.get(slotKey) !== url) {
              throw new DOMException("Superseded", "AbortError");
            }
            return createImageBitmap(blob);
          })
      : new Promise<DecodedSource>((resolve, reject) => {
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error("Failed to load image"));
          img.src = url;
        })
  )
    .then((decoded) => {
      if (latestRequestedUrlBySlot.get(slotKey) !== url) {
        closeIfBitmap(decoded);
        return decoded;
      }
      storeSlotEntry(slotKey, url, decoded);
      return decoded;
    })
    .finally(() => {
      pendingDecodes.delete(url);
      if (controller && pendingControllers.get(slotKey) === controller) {
        pendingControllers.delete(slotKey);
      }
    });

  pendingDecodes.set(url, task);
  return task;
}

export function preloadDecodedImage(url: string): void {
  if (!url || getCachedDecodedImage(url) || pendingDecodes.has(url)) return;
  void loadAndDecodeImage(url).catch(() => undefined);
}
