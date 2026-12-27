import { apiGet } from '../api/client';
import { writeCache, cacheKeys } from './cache';

let syncInFlight = false;

/**
 * Warms local storage sequentially (one request at a time) in the background.
 * Screens render cached state first and update as each piece arrives.
 */
export async function bootstrapBackgroundSync() {
  if (syncInFlight) return;
  syncInFlight = true;
  try {
    const { profile } = await apiGet('/me');
    await writeCache(cacheKeys.me, profile);

    const { groups } = await apiGet('/groups');
    await writeCache(cacheKeys.groups, groups);

    for (const group of groups) {
      try {
        const detail = await apiGet(`/groups/${group.id}`);
        await writeCache(cacheKeys.group(group.id), detail);
      } catch {}
    }
  } catch {
    // Offline or slow API: cached state remains usable.
  } finally {
    syncInFlight = false;
  }
}
