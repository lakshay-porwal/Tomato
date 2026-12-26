import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import {
  Flame,
  LogIn,
  LogOut,
  Menu,
  ExternalLink,
  ShoppingBag,
  User,
  X,
  LayoutDashboard,
} from 'lucide-react';
import { getDefaultHomeForRole, useAuthStore } from '../../store/authStore';
import { useCartStore } from '../../store/cartStore';
import { useToastStore } from '../../store/toastStore';
import { RoleBadge } from '../ui/Badge';
import { Button } from '../ui/Button';

export function Navbar() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const navigate = useNavigate();
  const { user, logout } = useAuthStore();
  const totalCartItems = useCartStore((s) => s.getTotalItems());
  const addToast = useToastStore((s) => s.addToast);

  const handleLogout = async () => {
    await logout();
    addToast({ type: 'info', title: 'Signed out', description: 'Your session token was cleared.' });
    setMobileMenuOpen(false);
    navigate('/auth/login');
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `rounded-xl px-3 py-2 text-sm font-semibold transition-colors ${
      isActive
        ? 'bg-tomato-50 text-tomato-600'
        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <Link
          to={user && user.role !== 'CUSTOMER' ? getDefaultHomeForRole(user.role) : '/'}
          className="flex items-center gap-2.5 shrink-0"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-tomato-500 text-white shadow-sm">
            <Flame className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="flex flex-col leading-none">
            <span className="font-display text-lg font-extrabold tracking-tight text-slate-900">
              TOMA<span className="text-tomato-500">TO</span>
            </span>
            <span className="text-[10px] font-medium text-slate-500">Real-Time Delivery</span>
          </div>
        </Link>

        {/* Desktop Nav */}
        <nav className="hidden md:flex items-center gap-1" aria-label="Primary navigation">
          {(!user || user.role === 'CUSTOMER') && (
            <>
              <NavLink to="/" end className={navLinkClass}>
                Home
              </NavLink>
              <NavLink to="/restaurants" className={navLinkClass}>
                Restaurants
              </NavLink>
              {user && (
                <NavLink to="/orders" className={navLinkClass}>
                  Orders
                </NavLink>
              )}
            </>
          )}
          {user && user.role !== 'CUSTOMER' && (
            <NavLink to={getDefaultHomeForRole(user.role)} className={navLinkClass}>
              <span className="inline-flex items-center gap-1.5">
                <LayoutDashboard className="h-4 w-4" />
                {user.role.charAt(0) + user.role.slice(1).toLowerCase()} Portal
              </span>
            </NavLink>
          )}
        </nav>

        {/* Desktop Right Actions */}
        <div className="hidden md:flex items-center gap-2.5">
          {(!user || user.role === 'CUSTOMER') && (
            <Link
              to="/cart"
              className="relative inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:border-tomato-300 hover:text-tomato-600 transition-colors"
            >
              <ShoppingBag className="h-4 w-4 text-tomato-500" />
              <span>Cart</span>
              {totalCartItems > 0 && (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-tomato-500 px-1.5 text-[11px] font-bold text-white">
                  {totalCartItems}
                </span>
              )}
            </Link>
          )}

          {user ? (
            <div className="flex items-center gap-2">
              <a
                href="/auth/login"
                target="_blank"
                rel="noreferrer"
                title="Open another browser tab (independent session for Restaurant / Rider / Customer)"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:border-tomato-300 hover:text-tomato-600 transition-colors"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>New Role Tab</span>
              </a>
              <Link
                to={user.role === 'CUSTOMER' ? '/profile' : `/${user.role.toLowerCase()}/profile`}
                className="inline-flex items-center gap-2 rounded-xl bg-slate-100/80 px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-200/70 transition-colors"
              >
                <User className="h-4 w-4 text-slate-600" />
                <span className="max-w-[120px] truncate">{user.name}</span>
                <RoleBadge role={user.role} />
              </Link>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleLogout}
                leftIcon={<LogOut className="h-4 w-4" />}
              >
                Logout
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Link to="/auth/login">
                <Button variant="outline" size="sm" leftIcon={<LogIn className="h-4 w-4" />}>
                  Sign In
                </Button>
              </Link>
              <Link to="/auth/register">
                <Button variant="primary" size="sm">
                  Get Started
                </Button>
              </Link>
            </div>
          )}
        </div>

        {/* Mobile Actions */}
        <div className="flex items-center gap-2 md:hidden">
          {(!user || user.role === 'CUSTOMER') && (
            <Link
              to="/cart"
              aria-label="Shopping cart"
              className="relative flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700"
            >
              <ShoppingBag className="h-4 w-4 text-tomato-500" />
              {totalCartItems > 0 && (
                <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-tomato-500 px-1 text-[10px] font-bold text-white">
                  {totalCartItems}
                </span>
              )}
            </Link>
          )}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700"
            aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Dropdown */}
      {mobileMenuOpen && (
        <div className="border-t border-slate-200 bg-white px-4 py-4 md:hidden">
          <div className="flex flex-col gap-1.5">
            {(!user || user.role === 'CUSTOMER') && (
              <>
                <NavLink to="/" end className={navLinkClass} onClick={() => setMobileMenuOpen(false)}>
                  Home
                </NavLink>
                <NavLink
                  to="/restaurants"
                  className={navLinkClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  Restaurants
                </NavLink>
                {user && (
                  <NavLink
                    to="/orders"
                    className={navLinkClass}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    Orders
                  </NavLink>
                )}
              </>
            )}

            {user ? (
              <>
                {user.role !== 'CUSTOMER' && (
                  <NavLink
                    to={getDefaultHomeForRole(user.role)}
                    className={navLinkClass}
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    {user.role.charAt(0) + user.role.slice(1).toLowerCase()} Dashboard
                  </NavLink>
                )}
                <NavLink
                  to={user.role === 'CUSTOMER' ? '/profile' : `/${user.role.toLowerCase()}/profile`}
                  className={navLinkClass}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  Profile ({user.name})
                </NavLink>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="mt-2 flex items-center gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-sm font-semibold text-tomato-700"
                >
                  <LogOut className="h-4 w-4" />
                  Logout
                </button>
              </>
            ) : (
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Link to="/auth/login" onClick={() => setMobileMenuOpen(false)}>
                  <Button variant="outline" className="w-full">
                    Sign In
                  </Button>
                </Link>
                <Link to="/auth/register" onClick={() => setMobileMenuOpen(false)}>
                  <Button variant="primary" className="w-full">
                    Register
                  </Button>
                </Link>
              </div>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
