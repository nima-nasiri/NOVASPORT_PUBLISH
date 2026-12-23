import { createContext, useContext, useEffect, useState } from 'react';

const KEY = 'nova_wishlist_v1';
const WishlistContext = createContext(null);

export function WishlistProvider({ children }) {
  const [ids, setIds] = useState(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY));
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(ids));
    } catch {
      // Ignore storage quota or private-mode restriction
    }
  }, [ids]);

  const toggle = (id) => {
    if (!id) return;
    setIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev]));
  };

  const remove = (id) => setIds((prev) => prev.filter((x) => x !== id));

  const value = {
    ids,
    count: ids.length,
    toggle,
    remove,
    has: (id) => ids.includes(id),
  };

  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>;
}

export function useWishlist() {
  const ctx = useContext(WishlistContext);
  if (!ctx) throw new Error('useWishlist must be used within WishlistProvider');
  return ctx;
}