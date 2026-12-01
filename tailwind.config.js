/** @type {import('tailwindcss').Config} */
// Colors are CSS variables; color-mix lets Tailwind's /opacity modifiers work on them.
module.exports = {
  darkMode: 'class',
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        border: 'color-mix(in srgb, var(--border) calc(<alpha-value> * 100%), transparent)',
        input: 'color-mix(in srgb, var(--input) calc(<alpha-value> * 100%), transparent)',
        ring: 'color-mix(in srgb, var(--ring) calc(<alpha-value> * 100%), transparent)',
        background: 'color-mix(in srgb, var(--background) calc(<alpha-value> * 100%), transparent)',
        foreground: 'color-mix(in srgb, var(--foreground) calc(<alpha-value> * 100%), transparent)',
        muted: { DEFAULT: 'color-mix(in srgb, var(--muted) calc(<alpha-value> * 100%), transparent)', foreground: 'color-mix(in srgb, var(--muted-foreground) calc(<alpha-value> * 100%), transparent)' },
        accent: { DEFAULT: 'color-mix(in srgb, var(--accent) calc(<alpha-value> * 100%), transparent)' },
        primary: { DEFAULT: 'color-mix(in srgb, var(--primary) calc(<alpha-value> * 100%), transparent)', foreground: 'color-mix(in srgb, var(--primary-foreground) calc(<alpha-value> * 100%), transparent)' },
        brand: 'color-mix(in srgb, var(--brand) calc(<alpha-value> * 100%), transparent)',
        guilloche: 'color-mix(in srgb, var(--guilloche) calc(<alpha-value> * 100%), transparent)',
        sidebar: 'color-mix(in srgb, var(--sidebar) calc(<alpha-value> * 100%), transparent)',
        card: { DEFAULT: 'color-mix(in srgb, var(--card) calc(<alpha-value> * 100%), transparent)' },
        brass: { DEFAULT: 'color-mix(in srgb, var(--brass) calc(<alpha-value> * 100%), transparent)', soft: 'color-mix(in srgb, var(--brass-soft) calc(<alpha-value> * 100%), transparent)', ink: 'color-mix(in srgb, var(--brass-ink) calc(<alpha-value> * 100%), transparent)' },
        ok: { DEFAULT: 'color-mix(in srgb, var(--ok) calc(<alpha-value> * 100%), transparent)', soft: 'color-mix(in srgb, var(--ok-soft) calc(<alpha-value> * 100%), transparent)' },
        gone: { DEFAULT: 'color-mix(in srgb, var(--gone) calc(<alpha-value> * 100%), transparent)', soft: 'color-mix(in srgb, var(--gone-soft) calc(<alpha-value> * 100%), transparent)' },
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      borderRadius: { lg: '10px', md: '6px', sm: '4px' },
    },
  },
  plugins: [],
}
