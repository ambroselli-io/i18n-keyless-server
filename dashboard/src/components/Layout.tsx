import type { ReactNode } from 'react';
import { Header } from './header';

/** The chrome around every screen: the header, then the page. */
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-white">
      <Header />
      <main className="flex flex-1 flex-col">{children}</main>
    </div>
  );
}
