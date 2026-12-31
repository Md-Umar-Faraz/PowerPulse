/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      colors: {
        pp: {
          bg: 'var(--pp-bg)',
          surface: 'var(--pp-surface)',
          elevated: 'var(--pp-surface-elevated)',
          subtle: 'var(--pp-surface-subtle)',
          muted: 'var(--pp-surface-muted)',
          sidebar: 'var(--pp-sidebar-bg)',
          border: 'var(--pp-border)',
          'border-subtle': 'var(--pp-border-subtle)',
          text: 'var(--pp-text)',
          'text-secondary': 'var(--pp-text-secondary)',
          'text-muted': 'var(--pp-text-muted)',
          primary: 'var(--pp-primary)',
          'primary-hover': 'var(--pp-primary-hover)',
          'primary-fg': 'var(--pp-primary-fg)',
          accent: 'var(--pp-accent)',
          'accent-hover': 'var(--pp-accent-hover)',
          'accent-soft': 'var(--pp-accent-soft)',
          'accent-soft-fg': 'var(--pp-accent-soft-fg)',
          danger: 'var(--pp-danger)',
          'danger-bg': 'var(--pp-danger-bg)',
          'danger-border': 'var(--pp-danger-border)',
          success: 'var(--pp-success)',
          'success-bg': 'var(--pp-success-bg)',
          'success-border': 'var(--pp-success-border)',
          warning: 'var(--pp-warning)',
          'warning-bg': 'var(--pp-warning-bg)',
          'warning-border': 'var(--pp-warning-border)',
        },
      },
      boxShadow: {
        'pp-card': 'var(--pp-shadow-card)',
        'pp-elevated': 'var(--pp-shadow-elevated)',
      },
    },
  },
  plugins: [],
}
