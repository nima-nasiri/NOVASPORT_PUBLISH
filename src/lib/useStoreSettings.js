import { useEffect, useState, useCallback } from 'react';
import { settingsService, DEFAULT_STORE_SETTINGS } from '@/services/settings';

// منبع واحد اطلاعات فروشگاه — متصل به Firestore (storeSettings/main)
export const STORE_FALLBACK = DEFAULT_STORE_SETTINGS;

let cachedState = null;
let inflight = null;
const listeners = new Set();

function notifyListeners(next) {
  listeners.forEach((fn) => fn(next));
}

async function fetchStoreSettings(force = false) {
  if (!force && cachedState) return cachedState;
  if (!force && inflight) return inflight;

  inflight = settingsService
    .getStoreSettings()
    .then((res) => {
      cachedState = {
        settings: res.data,
        exists: res.exists,
        error: null,
        loaded: true,
      };
      notifyListeners(cachedState);
      return cachedState;
    })
    .catch((err) => {
      const next = {
        settings: cachedState?.settings || DEFAULT_STORE_SETTINGS,
        exists: false,
        error: err instanceof Error ? err.message : 'خطا در دریافت تنظیمات فروشگاه',
        loaded: true,
      };
      notifyListeners(next);
      return next;
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

export function useStoreSettingsState() {
  const [state, setState] = useState(
    () =>
      cachedState || {
        settings: DEFAULT_STORE_SETTINGS,
        exists: false,
        error: null,
        loaded: false,
      }
  );

  useEffect(() => {
    const onUpdate = (next) => setState(next);
    listeners.add(onUpdate);
    if (!cachedState) {
      fetchStoreSettings(false);
    }
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const reload = useCallback(() => fetchStoreSettings(true), []);

  return {
    settings: state.settings,
    exists: state.exists,
    loading: !state.loaded,
    error: state.error,
    reload,
  };
}

export function useStoreSettings() {
  return useStoreSettingsState().settings;
}

export function clearStoreSettingsCache() {
  cachedState = null;
  fetchStoreSettings(true);
}