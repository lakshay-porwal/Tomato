import { NavLink } from 'react-router-dom';
import { Home, Package, ShoppingBag, Store, User } from 'lucide-react';
import { useAuthStore } from '../../store/authStore';
import { useCartStore } from '../../store/cartStore';

export function MobileBottomNav() {
  const user = useAuthStore((s) => s.user);
  const totalCartItems = useCartStore((s) => s.getTotalItems());

  if (user && user.role !== 'CUSTOMER') {
    return null;
  }

  const itemClass = ({ isActive }: { isActive: boolean }) =>
    `flex flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-semibold transition-colors ${
      isActive ? 'text-tomato-600' : 'text-slate-500 hover:text-slate-800'
    }`;

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="fixed inset-x-0 bottom-0 z-40 flex h-16 items-center border-t border-slate-200 bg-white/95 backdrop-blur-md md:hidden"
    >
      <NavLink to="/" end className={itemClass}>
        <Home className="h-5 w-5" />
        <span>Home</span>
      </NavLink>
      <NavLink to="/restaurants" className={itemClass}>
        <Store className="h-5 w-5" />
        <span>Menus</span>
      </NavLink>
      <NavLink to="/cart" className={itemClass}>
        <div className="relative">
          <ShoppingBag className="h-5 w-5" />
          {totalCartItems > 0 && (
            <span className="absolute -right-2 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-tomato-500 px-1 text-[9px] font-bold text-white">
              {totalCartItems}
            </span>
          )}
        </div>
        <span>Cart</span>
      </NavLink>
      <NavLink to={user ? '/orders' : '/auth/login'} className={itemClass}>
        <Package className="h-5 w-5" />
        <span>Orders</span>
      </NavLink>
      <NavLink to={user ? '/profile' : '/auth/login'} className={itemClass}>
        <User className="h-5 w-5" />
        <span>{user ? 'Profile' : 'Sign In'}</span>
      </NavLink>
    </nav>
  );
}
