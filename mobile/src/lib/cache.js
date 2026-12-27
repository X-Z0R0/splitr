import AsyncStorage from '@react-native-async-storage/async-storage';
import { emit } from './cacheEvents';

const PREFIX = 'splitr:v1:';

export async function readCache(key) {
  try {
    const raw = await AsyncStorage.getItem(PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function writeCache(key, value) {
  try {
    await AsyncStorage.setItem(PREFIX + key, JSON.stringify(value));
    emit(key, value);
  } catch {}
}

export async function clearCache() {
  try {
    const keys = await AsyncStorage.getAllKeys();
    await AsyncStorage.multiRemove(keys.filter((k) => k.startsWith(PREFIX)));
  } catch {}
}

export const cacheKeys = {
  me: 'me',
  groups: 'groups',
  group: (id) => `group:${id}`,
  expenses: (id) => `expenses:${id}`,
  settlements: (id) => `settlements:${id}`,
};
