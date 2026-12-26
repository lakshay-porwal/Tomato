import { Link } from 'react-router-dom';
import { Flame } from 'lucide-react';

export function Footer() {
  return (
    <footer className="border-t border-slate-200/80 bg-white pb-20 md:pb-8">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-tomato-500 text-white">
              <Flame className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <p className="font-display text-sm font-extrabold text-slate-900">
                TOMA<span className="text-tomato-500">TO</span>
              </p>
              <p className="text-xs text-slate-500">Fresh food from local kitchens, delivered fast.</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 text-xs font-medium text-slate-600">
            <Link to="/restaurants" className="hover:text-tomato-600 transition-colors">
              Restaurants
            </Link>
            <Link to="/orders" className="hover:text-tomato-600 transition-colors">
              My Orders
            </Link>
            <Link to="/auth/login?role=RESTAURANT" className="hover:text-tomato-600 transition-colors">
              Partner Kitchen
            </Link>
            <Link to="/auth/login?role=RIDER" className="hover:text-tomato-600 transition-colors">
              Rider Portal
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
