import { useSyncExternalStore } from 'react';

const key = 'decisionforge_theme';
const darkPreference = window.matchMedia('(prefers-color-scheme: dark)');
const eventName = 'decisionforge:theme';

function storedTheme() {
  try {
    const value = localStorage.getItem(key);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

function apply(theme) {
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new Event(eventName));
}

darkPreference.addEventListener('change', () => {
  if (!storedTheme()) apply(darkPreference.matches ? 'dark' : 'light');
});
window.addEventListener('storage', event => {
  if (event.key === key || event.key === null) apply(storedTheme() || (darkPreference.matches ? 'dark' : 'light'));
});

function subscribe(listener) {
  window.addEventListener(eventName, listener);
  return () => window.removeEventListener(eventName, listener);
}

function getTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function toggleTheme() {
  const next = getTheme() === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(key, next); } catch { /* Apply the preference for this page. */ }
  apply(next);
}

export function useTheme() {
  return [useSyncExternalStore(subscribe, getTheme), toggleTheme];
}
