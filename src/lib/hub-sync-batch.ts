/**
 * Hub sync write batches and cursor rules.
 * A cursor moves only after every row in the run is written.
 * A failed source id stays on the retry list until a later write succeeds,
 * so a task that is never updated again is still fetched by id.
 */

/** Re-read ClickUp tasks updated this close to the cursor (clock skew / nearby edits). */
export const HUB_CLICKUP_SYNC_UPDATED_OVERLAP_MS = 60 * 60 * 1000;

/** Orders/tasks committed together. A failure rolls the chunk back, then retries row by row up to the failure. */
export const HUB_SYNC_WRITE_BATCH_SIZE = 25;

export function hubRetryStoreKey(storeKey: string): string {
  return `${storeKey}:retry_ids`;
}

export function parseRetryIds(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      const id = String(item ?? '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Drop ids that were written. Keep every other prior id.
 * The failed id is first so the next run fetches it before the incremental window.
 */
export function nextRetryIds(prior: string[], succeeded: string[], failedId: string | null): string[] {
  const done = new Set(succeeded.map((id) => id.trim()).filter(Boolean));
  const ordered = failedId && failedId.trim() ? [failedId.trim(), ...prior] : [...prior];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of ordered) {
    const id = String(item || '').trim();
    if (!id || done.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** ClickUp `date_updated_gt` in unix ms, pulled back by the overlap. No cursor → full list. */
export function clickUpIncrementalDateUpdatedGt(
  lastSync: string | null,
  overlapMs: number = HUB_CLICKUP_SYNC_UPDATED_OVERLAP_MS,
): string | undefined {
  if (!lastSync) return undefined;
  const parsed = Date.parse(lastSync.includes('T') ? lastSync : `${lastSync.replace(' ', 'T')}Z`);
  if (!Number.isFinite(parsed)) return undefined;
  const overlap = Number.isFinite(overlapMs) && overlapMs > 0 ? overlapMs : 0;
  return String(Math.max(0, parsed - overlap));
}

/** Retry rows first, then the incremental window, one row per source id. */
export function mergeRetryFirst<T>(retryItems: T[], windowItems: T[], idOf: (item: T) => string): T[] {
  const out: T[] = [];
  const seen = new Set<string>();
  for (const item of [...retryItems, ...windowItems]) {
    const id = String(idOf(item) || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}

export type HubSyncWriteOutcome = {
  succeededIds: string[];
  failedId: string | null;
  error: string | null;
};

/**
 * Write rows in transactions of `batchSize`.
 * If a chunk throws, commit the rows before the failure one at a time and stop.
 * Rows after the failure are not written, so the caller can keep the cursor behind them.
 */
export async function writeHubSyncBatches<T>(args: {
  items: T[];
  idOf: (item: T) => string;
  write: (item: T) => Promise<void>;
  transaction: <R>(fn: () => Promise<R>) => Promise<R>;
  batchSize?: number;
}): Promise<HubSyncWriteOutcome> {
  const batchSize = Math.max(1, args.batchSize ?? HUB_SYNC_WRITE_BATCH_SIZE);
  const succeededIds: string[] = [];
  for (let i = 0; i < args.items.length; i += batchSize) {
    const chunk = args.items.slice(i, i + batchSize);
    try {
      await args.transaction(async () => {
        for (const item of chunk) await args.write(item);
      });
      for (const item of chunk) succeededIds.push(args.idOf(item));
    } catch {
      for (const item of chunk) {
        const id = args.idOf(item);
        try {
          await args.transaction(async () => {
            await args.write(item);
          });
          succeededIds.push(id);
        } catch (rowErr) {
          const error = rowErr instanceof Error ? rowErr.message : 'write failed';
          return { succeededIds, failedId: id, error };
        }
      }
    }
  }
  return { succeededIds, failedId: null, error: null };
}
