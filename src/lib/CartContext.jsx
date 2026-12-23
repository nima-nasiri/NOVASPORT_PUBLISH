import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { productsService } from '@/services/products';
import {
  resolveAddItemDecision,
  resolveSetQtyDecision,
  reconcileCartWithCatalog,
} from '@/lib/cartSync';

const CartContext = createContext(null);
const STORAGE_KEY = 'nova_cart_v1';

export function CartProvider({ children }) {
  const [items, setItems] = useState(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [open, setOpen] = useState(false);
  const [pulseTick, setPulseTick] = useState(0);
  const [lastAdded, setLastAdded] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [syncNotices, setSyncNotices] = useState([]);
  const itemsRef = useRef(items);
  const hideToastTimerRef = useRef(null);
  const syncInFlightRef = useRef(false);

  useEffect(() => {
    itemsRef.current = items;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      /* ذخیره‌سازی محلی در دسترس نیست */
    }
  }, [items]);

  useEffect(() => {
    return () => {
      if (hideToastTimerRef.current) clearTimeout(hideToastTimerRef.current);
    };
  }, []);

  const clearLastAdded = useCallback(() => {
    if (hideToastTimerRef.current) {
      clearTimeout(hideToastTimerRef.current);
      hideToastTimerRef.current = null;
    }
    setLastAdded(null);
  }, []);

  const clearSyncNotices = useCallback(() => {
    setSyncNotices([]);
  }, []);

  const triggerAddFeedback = useCallback((payload) => {
    setPulseTick((t) => t + 1);
    setLastAdded(payload);
    if (hideToastTimerRef.current) clearTimeout(hideToastTimerRef.current);
    hideToastTimerRef.current = setTimeout(() => {
      setLastAdded(null);
      hideToastTimerRef.current = null;
    }, 3600);
  }, []);

  const syncCartWithLiveProducts = useCallback(async ({ silent = false } = {}) => {
    const snapshot = itemsRef.current || [];
    if (snapshot.length === 0 || syncInFlightRef.current) return { ok: true, notices: [] };
    const uniqueIds = [...new Set(snapshot.map((i) => String(i?.product_id || '').trim()).filter(Boolean))];
    if (uniqueIds.length === 0) return { ok: true, notices: [] };

    syncInFlightRef.current = true;
    if (!silent) setSyncing(true);
    try {
      const results = await Promise.all(
        uniqueIds.map(async (pid) => {
          try {
            const p = await productsService.getProductById(pid, { allowInactive: false });
            return { pid, ok: true, product: p || null };
          } catch (err) {
            if (err?.code === 'permission-denied') {
              // Inactive/deleted products fail public get with permission-denied under firestore.rules
              return { pid, ok: true, product: null };
            }
            return { pid, ok: false, product: undefined };
          }
        })
      );

      const productsById = new Map();
      for (const r of results) {
        if (r.ok) productsById.set(r.pid, r.product);
      }

      const reconciled = reconcileCartWithCatalog(itemsRef.current || [], productsById);
      if (reconciled.changed) {
        itemsRef.current = reconciled.nextItems;
        setItems(reconciled.nextItems);
      }
      if (reconciled.notices.length > 0) {
        setSyncNotices(reconciled.notices);
      }
      return { ok: true, notices: reconciled.notices };
    } finally {
      syncInFlightRef.current = false;
      if (!silent) setSyncing(false);
    }
  }, []);

  // Sync persisted cart items with live Firestore data on page load/refresh
  useEffect(() => {
    if ((itemsRef.current || []).length > 0) {
      syncCartWithLiveProducts({ silent: true });
    }
    const onStockChanged = () => {
      syncCartWithLiveProducts({ silent: true });
    };
    window.addEventListener('nova:stock-changed', onStockChanged);
    return () => window.removeEventListener('nova:stock-changed', onStockChanged);
  }, [syncCartWithLiveProducts]);

  // Also refresh cart prices & stock whenever drawer opens
  useEffect(() => {
    if (open && (itemsRef.current || []).length > 0) {
      syncCartWithLiveProducts({ silent: false });
    }
  }, [open, syncCartWithLiveProducts]);

  const addItem = useCallback((item) => {
    const currentItems = itemsRef.current || [];
    const prevTotalCount = currentItems.reduce((sum, i) => sum + (Number(i.qty) || 0), 0);
    const decision = resolveAddItemDecision(currentItems, item);
    if (!decision.ok) {
      return decision;
    }

    const { nextItems, delta, clampedAtMax, maxStock, itemToStore } = decision;
    itemsRef.current = nextItems;
    setItems(nextItems);

    const newTotalCount = nextItems.reduce((sum, i) => sum + (Number(i.qty) || 0), 0);

    triggerAddFeedback({
      id: Date.now() + Math.random(),
      name: itemToStore.name || 'محصول',
      code: itemToStore.code || '',
      image: itemToStore.image || '',
      size: String(itemToStore.size || '').trim(),
      color: String(itemToStore.color || '').trim(),
      price: Number(itemToStore.price) || 0,
      addedQty: delta,
      clampedAtMax,
      maxStock,
      prevCount: prevTotalCount,
      totalCount: newTotalCount,
      originRect: item?.originRect || null,
      timestamp: Date.now(),
    });

    return { ok: true, delta, totalCount: newTotalCount, clampedAtMax, maxStock };
  }, [triggerAddFeedback]);

  const removeItem = useCallback((key) => {
    setItems((prev) => {
      const next = prev.filter((i) => i.key !== key);
      itemsRef.current = next;
      return next;
    });
  }, []);

  const setQty = useCallback((key, qty) => {
    const currentItems = itemsRef.current || [];
    const decision = resolveSetQtyDecision(currentItems, key, qty);
    if (decision.nextItems !== currentItems) {
      itemsRef.current = decision.nextItems;
      setItems(decision.nextItems);
    }
    if (decision.delta > 0) {
      setPulseTick((t) => t + 1);
    }
    return decision;
  }, []);

  const updateItemMeasurements = useCallback((key, patch) => {
    setItems((prev) => {
      const next = prev.map((i) =>
        i.key === key
          ? {
              ...i,
              measurements: patch?.measurements ?? i.measurements ?? null,
              suggestedSize: patch?.suggestedSize ?? i.suggestedSize ?? null,
              fit: patch?.fit ?? i.fit ?? null,
            }
          : i
      );
      itemsRef.current = next;
      return next;
    });
  }, []);

  const clear = useCallback(() => {
    itemsRef.current = [];
    setItems([]);
    setSyncNotices([]);
    clearLastAdded();
  }, [clearLastAdded]);

  const count = items.reduce((sum, i) => sum + (Number(i.qty) || 0), 0);
  const total = items.reduce((sum, i) => sum + (Number(i.qty) || 0) * (Number(i.price) || 0), 0);

  return (
    <CartContext.Provider
      value={{
        items,
        addItem,
        removeItem,
        setQty,
        updateItemMeasurements,
        clear,
        count,
        total,
        open,
        setOpen,
        pulseTick,
        lastAdded,
        clearLastAdded,
        syncing,
        syncNotices,
        clearSyncNotices,
        syncCartWithLiveProducts,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart باید داخل CartProvider استفاده شود');
  return ctx;
}