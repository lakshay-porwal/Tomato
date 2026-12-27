import { useEffect } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { useAuthStore } from './store/authStore';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { CustomerLayout } from './components/layout/CustomerLayout';
import { TomatoAssistant } from './components/support/TomatoAssistant';
import { Button } from './components/ui/Button';
import { ToastContainer } from './components/ui/ToastContainer';

// Auth Pages
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';

// Customer Pages
import { HomePage } from './pages/customer/HomePage';
import { RestaurantsPage } from './pages/customer/RestaurantsPage';
import { RestaurantDetailPage } from './pages/customer/RestaurantDetailPage';
import { CartPage } from './pages/customer/CartPage';
import { CheckoutPage } from './pages/customer/CheckoutPage';
import { OrdersPage } from './pages/customer/OrdersPage';
import { OrderDetailPage } from './pages/customer/OrderDetailPage';
import { OrderTrackingPage } from './pages/customer/OrderTrackingPage';
import { ProfilePage } from './pages/customer/ProfilePage';

// Restaurant Pages
import { RestaurantDashboardPage } from './pages/restaurant/RestaurantDashboardPage';
import { RestaurantOrdersPage } from './pages/restaurant/RestaurantOrdersPage';
import { RestaurantOrderDetailPage } from './pages/restaurant/RestaurantOrderDetailPage';
import { RestaurantMenuPage } from './pages/restaurant/RestaurantMenuPage';
import { RestaurantEarningsPage } from './pages/restaurant/RestaurantEarningsPage';
import { RestaurantProfilePage } from './pages/restaurant/RestaurantProfilePage';

// Rider Pages
import { RiderDashboardPage } from './pages/rider/RiderDashboardPage';
import { RiderOffersPage } from './pages/rider/RiderOffersPage';
import { RiderDeliveriesPage } from './pages/rider/RiderDeliveriesPage';
import { RiderDeliveryDetailPage } from './pages/rider/RiderDeliveryDetailPage';
import { RiderEarningsPage } from './pages/rider/RiderEarningsPage';
import { RiderHistoryPage } from './pages/rider/RiderHistoryPage';
import { RiderProfilePage } from './pages/rider/RiderProfilePage';

// Admin Pages
import { AdminDashboardPage } from './pages/admin/AdminDashboardPage';
import { AdminOrdersPage } from './pages/admin/AdminOrdersPage';
import { AdminRidersPage } from './pages/admin/AdminRidersPage';
import { AdminRestaurantsPage } from './pages/admin/AdminRestaurantsPage';
import { AdminDispatchPage } from './pages/admin/AdminDispatchPage';

function NotFoundPage() {
  return (
    <CustomerLayout>
      <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center">
        <p className="font-display text-5xl font-extrabold text-tomato-500">404</p>
        <h1 className="mt-2 font-display text-2xl font-bold text-slate-900">Page Not Found</h1>
        <p className="mt-1 text-sm text-slate-600">
          The page you are looking for does not exist on Tomato.
        </p>
        <Link to="/" className="mt-6">
          <Button variant="primary">Go Home</Button>
        </Link>
      </div>
    </CustomerLayout>
  );
}

export default function App() {
  const initAuth = useAuthStore((s) => s.initAuth);

  useEffect(() => {
    void initAuth();
  }, [initAuth]);

  return (
    <BrowserRouter>
      <ToastContainer />
      <Routes>
        {/* Customer Public & Storefront Routes */}
        <Route
          path="/"
          element={
            <CustomerLayout>
              <HomePage />
            </CustomerLayout>
          }
        />
        <Route
          path="/restaurants"
          element={
            <CustomerLayout>
              <RestaurantsPage />
            </CustomerLayout>
          }
        />
        <Route
          path="/restaurants/:id"
          element={
            <CustomerLayout>
              <RestaurantDetailPage />
            </CustomerLayout>
          }
        />
        <Route
          path="/cart"
          element={
            <CustomerLayout>
              <CartPage />
            </CustomerLayout>
          }
        />
        <Route
          path="/checkout"
          element={
            <CustomerLayout>
              <ProtectedRoute allowedRoles={['CUSTOMER']}>
                <CheckoutPage />
              </ProtectedRoute>
            </CustomerLayout>
          }
        />
        <Route
          path="/orders"
          element={
            <CustomerLayout>
              <ProtectedRoute allowedRoles={['CUSTOMER']}>
                <OrdersPage />
              </ProtectedRoute>
            </CustomerLayout>
          }
        />
        <Route
          path="/orders/:id"
          element={
            <CustomerLayout>
              <ProtectedRoute allowedRoles={['CUSTOMER', 'RESTAURANT', 'RIDER', 'ADMIN']}>
                <OrderDetailPage />
              </ProtectedRoute>
            </CustomerLayout>
          }
        />
        <Route
          path="/orders/:id/track"
          element={
            <CustomerLayout>
              <ProtectedRoute allowedRoles={['CUSTOMER']}>
                <OrderTrackingPage />
              </ProtectedRoute>
            </CustomerLayout>
          }
        />
        <Route
          path="/profile"
          element={
            <CustomerLayout>
              <ProtectedRoute>
                <ProfilePage />
              </ProtectedRoute>
            </CustomerLayout>
          }
        />

        {/* Auth Routes */}
        <Route
          path="/auth/login"
          element={
            <CustomerLayout>
              <LoginPage />
            </CustomerLayout>
          }
        />
        <Route
          path="/auth/register"
          element={
            <CustomerLayout>
              <RegisterPage />
            </CustomerLayout>
          }
        />

        {/* Restaurant Routes */}
        <Route
          path="/restaurant/dashboard"
          element={
            <ProtectedRoute allowedRoles={['RESTAURANT']}>
              <RestaurantDashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/restaurant/orders"
          element={
            <ProtectedRoute allowedRoles={['RESTAURANT']}>
              <RestaurantOrdersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/restaurant/orders/:id"
          element={
            <ProtectedRoute allowedRoles={['RESTAURANT']}>
              <RestaurantOrderDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/restaurant/menu"
          element={
            <ProtectedRoute allowedRoles={['RESTAURANT']}>
              <RestaurantMenuPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/restaurant/earnings"
          element={
            <ProtectedRoute allowedRoles={['RESTAURANT']}>
              <RestaurantEarningsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/restaurant/profile"
          element={
            <ProtectedRoute allowedRoles={['RESTAURANT']}>
              <RestaurantProfilePage />
            </ProtectedRoute>
          }
        />

        {/* Rider Routes */}
        <Route
          path="/rider/dashboard"
          element={
            <ProtectedRoute allowedRoles={['RIDER']}>
              <RiderDashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/rider/offers"
          element={
            <ProtectedRoute allowedRoles={['RIDER']}>
              <RiderOffersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/rider/deliveries"
          element={
            <ProtectedRoute allowedRoles={['RIDER']}>
              <RiderDeliveriesPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/rider/deliveries/:id"
          element={
            <ProtectedRoute allowedRoles={['RIDER']}>
              <RiderDeliveryDetailPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/rider/history"
          element={
            <ProtectedRoute allowedRoles={['RIDER']}>
              <RiderHistoryPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/rider/earnings"
          element={
            <ProtectedRoute allowedRoles={['RIDER']}>
              <RiderEarningsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/rider/profile"
          element={
            <ProtectedRoute allowedRoles={['RIDER']}>
              <RiderProfilePage />
            </ProtectedRoute>
          }
        />

        {/* Admin Routes */}
        <Route
          path="/admin/dashboard"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminDashboardPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/orders"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminOrdersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/riders"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminRidersPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/restaurants"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminRestaurantsPage />
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/dispatch"
          element={
            <ProtectedRoute allowedRoles={['ADMIN']}>
              <AdminDispatchPage />
            </ProtectedRoute>
          }
        />

        <Route path="*" element={<NotFoundPage />} />
      </Routes>

      {/* Floating Bottom-Right Tomato Assistant */}
      <TomatoAssistant />
    </BrowserRouter>
  );
}
