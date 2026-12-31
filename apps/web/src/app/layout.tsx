import type { Metadata } from 'next';
import { IBM_Plex_Mono, IBM_Plex_Sans, Schibsted_Grotesk } from 'next/font/google';
import { ErrorTracking } from '@/components/error-tracking';
import './globals.css';

const body = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-body' });
const mono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-mono' });
const display = Schibsted_Grotesk({ subsets: ['latin'], variable: '--font-display' });

export const metadata: Metadata = {
  title: 'TraceLens, traces and evals for AI apps',
  description:
    'Record every search, prompt and model call behind a reply, then score new prompt versions before you ship them.',
};

// Runs before the page is drawn, so a saved dark choice does not flash light first
const applyTheme = `try{if(localStorage.getItem('theme')==='dark')document.documentElement.dataset.theme='dark'}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${body.variable} ${mono.variable} ${display.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: applyTheme }} />
      </head>
      <body className="min-h-screen font-sans antialiased">
        <ErrorTracking />
        {children}
      </body>
    </html>
  );
}
