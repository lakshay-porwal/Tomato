import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { Footer } from './Footer';
import { Navbar } from './Navbar';

export interface DashboardNavItem {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
}

interface DashboardLayoutProps {
  title: string;
  subtitle: string;
  navItems: DashboardNavItem[];
  children: ReactNode;
}

export function DashboardLayout({ title, subtitle, navItems, children }: DashboardLayoutProps) {
  return (
    <div className="flex min-h-screen flex-col bg-cream-50">
      <Navbar />
      <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row lg:px-8">
        {/* Desktop Sidebar & Mobile Horizontal Tabs */}
        <aside className="w-full shrink-0 lg:w-64">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-soft">
            <div className="mb-3 px-2">
              <h2 className="font-display text-base font-extrabold text-slate-900">{title}</h2>
              <p className="text-xs text-slate-500">{subtitle}</p>
            </div>
            <nav
              aria-label={`${title} navigation`}
              className="flex gap-1.5 overflow-x-auto no-scrollbar lg:flex-col"
            >
              {navItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) =>
                    `flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors ${
                      isActive
                        ? 'bg-tomato-500 text-white shadow-sm'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`
                  }
                >
                  <span className="shrink-0">{item.icon}</span>
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </nav>
          </div>
        </aside>

        <main className="min-w-0 flex-1 space-y-6">{children}</main>
      </div>
      <Footer />
    </div>
  );
}
