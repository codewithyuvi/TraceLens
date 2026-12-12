import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'TraceLens — LLM Observability & Eval Platform',
  description: 'Google Analytics + testing tool for AI apps',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-zinc-950 text-zinc-100 antialiased">
        <nav className="border-b border-zinc-800 bg-zinc-900/70 px-6 py-3">
          <div className="mx-auto flex max-w-6xl items-center justify-between">
            <Link href="/" className="text-lg font-bold tracking-tight text-sky-400">
              TraceLens
            </Link>
            <div className="flex gap-6 text-sm font-medium text-zinc-300">
              <Link href="/" className="hover:text-white">
                Traces
              </Link>
              <Link href="/prompts" className="hover:text-white">
                Prompts &amp; Keys
              </Link>
            </div>
          </div>
        </nav>
        <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
      </body>
    </html>
  );
}
