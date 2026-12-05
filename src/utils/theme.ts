/**
 * Olmera Healthcare - Shared Theme Controller
 * Synchronizes dark/light mode across Header, Sidebar, LandingPage, and localStorage.
 */

const THEME_STORAGE_KEY = 'olmera_theme';
const LEGACY_THEME_KEY = 'olmera-theme';
export const THEME_CHANGE_EVENT = 'olmera-theme-change';

export function getInitialDarkMode(): boolean {
  if (typeof window === 'undefined') return false;
  const saved = localStorage.getItem(THEME_STORAGE_KEY) || localStorage.getItem(LEGACY_THEME_KEY);
  if (saved === 'dark' || saved === 'light') {
    return saved === 'dark';
  }
  return document.documentElement.classList.contains('dark');
}

export function applyThemeMode(isDark: boolean): void {
  if (typeof document === 'undefined') return;
  if (isDark) {
    document.documentElement.classList.add('dark');
    document.body.classList.add('dark');
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    localStorage.setItem(LEGACY_THEME_KEY, 'dark');
  } else {
    document.documentElement.classList.remove('dark');
    document.body.classList.remove('dark');
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    localStorage.setItem(LEGACY_THEME_KEY, 'light');
  }
  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { isDark } }));
}
