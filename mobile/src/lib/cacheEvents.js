// Tiny pub/sub so background refreshes update mounted screens immediately.
const listeners = new Map();

export function subscribe(key, listener) {
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(listener);
  return () => {
    const set = listeners.get(key);
    if (set) {
      set.delete(listener);
      if (set.size === 0) listeners.delete(key);
    }
  };
}

export function emit(key, value) {
  const set = listeners.get(key);
  if (!set) return;
  for (const listener of [...set]) {
    try { listener(value); } catch {}
  }
}
