import { useCallback, useEffect, useRef, useState } from 'react';
import { readCache, writeCache } from './cache';
import { subscribe } from './cacheEvents';

/**
 * Stale-while-revalidate hook:
 * 1. Immediately renders the cached state from local storage.
 * 2. Refreshes from the API in the background and saves the fresh state.
 * 3. Keeps showing cached data if the network/API is unavailable.
 */
export function useCachedData(key, fetcher, deps = []) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const hasDataRef = useRef(false);
  hasDataRef.current = Boolean(data);

  const refresh = useCallback(async ({ background = false } = {}) => {
    if (background) setRefreshing(true);
    else if (!hasDataRef.current) setLoading(true);
    try {
      const fresh = await fetcherRef.current();
      setData(fresh);
      await writeCache(key, fresh);
      setError('');
    } catch (err) {
      // Keep cached data visible; only surface an error when there is nothing to show.
      if (!hasDataRef.current) setError(err.message || 'Could not load data');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [key]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const cached = await readCache(key);
      if (cancelled) return;
      if (cached) {
        setData(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
      refresh({ background: Boolean(cached) });
    })();

    const unsubscribe = subscribe(key, (value) => {
      if (!cancelled) setData(value);
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ...deps]);

  return { data, loading, refreshing, refresh, error };
}
