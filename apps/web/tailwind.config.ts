import type { Config } from 'tailwindcss';

// The colour values live in globals.css so plain CSS and Tailwind share them
const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        surface: 'var(--surface)',
        ink: 'var(--ink)',
        muted: 'var(--muted)',
        line: 'var(--line)',
        soft: 'var(--soft)',
        brand: { DEFAULT: 'var(--blue)', soft: 'var(--blue-soft)', solid: 'var(--blue-solid)', bar: 'var(--bar)' },
        gold: { DEFAULT: 'var(--gold)', soft: 'var(--gold-soft)' },
        bad: { DEFAULT: 'var(--red)', soft: 'var(--red-soft)' },
        good: { DEFAULT: 'var(--green)', soft: 'var(--green-soft)' },
      },
      fontFamily: {
        sans: ['var(--font-body)', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};

export default config;
