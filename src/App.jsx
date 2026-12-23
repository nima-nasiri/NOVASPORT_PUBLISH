import { Toaster } from '@/components/ui/toaster';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClientInstance } from '@/lib/query-client';
import { BrowserRouter as Router, Route, Routes, Navigate } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { AuthProvider } from '@/lib/AuthContext';
import ScrollToTop from './components/ScrollToTop';
import Layout from '@/components/Layout';
import Home from '@/pages/Home';
import Products from '@/pages/Products';
import ProductDetail from '@/pages/ProductDetail';
import Admin from '@/pages/Admin';
import Track from '@/pages/Track';
import About from '@/pages/About';
import Contact from '@/pages/Contact';
import Policies from '@/pages/Policies';
import Privacy from '@/pages/Privacy';
import Login from '@/pages/Login';
import AdminGuard from '@/components/AdminGuard';
import { CartProvider } from '@/lib/CartContext';
import { WishlistProvider } from '@/lib/WishlistContext';
import Wishlist from '@/pages/Wishlist';

function App() {
  return (
    <AuthProvider>
      <QueryClientProvider client={queryClientInstance}>
        <CartProvider>
          <WishlistProvider>
            <Router>
              <ScrollToTop />
              <Routes>
                <Route element={<Layout />}>
                  <Route path="/" element={<Home />} />
                  <Route path="/products" element={<Products />} />
                  <Route path="/wishlist" element={<Wishlist />} />
                  <Route path="/product/:id" element={<ProductDetail />} />
                  <Route path="/track" element={<Track />} />
                  <Route path="/about" element={<About />} />
                  <Route path="/contact" element={<Contact />} />
                  <Route path="/policies" element={<Policies />} />
                  <Route path="/privacy" element={<Privacy />} />
                  <Route path="/admin" element={<AdminGuard><Admin /></AdminGuard>} />
                </Route>
                <Route path="/login" element={<Login />} />
                <Route path="/register" element={<Navigate to="/login" replace />} />
                <Route path="/forgot-password" element={<Navigate to="/login?mode=forgot" replace />} />
                <Route path="/reset-password" element={<Navigate to="/login" replace />} />
                <Route path="/mfa" element={<Navigate to="/login" replace />} />
                <Route path="*" element={<PageNotFound />} />
              </Routes>
            </Router>
          </WishlistProvider>
        </CartProvider>
        <Toaster />
      </QueryClientProvider>
    </AuthProvider>
  );
}

export default App;