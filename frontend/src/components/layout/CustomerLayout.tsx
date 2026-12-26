import type { ReactNode } from 'react';
import { Footer } from './Footer';
import { MobileBottomNav } from './MobileBottomNav';
import { Navbar } from './Navbar';

export function CustomerLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-cream-50">
      <Navbar />
      <main className="flex-1">{children}</main>
      <Footer />
      <MobileBottomNav />
    </div>
  );
}
