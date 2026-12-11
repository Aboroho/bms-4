/** Theme options stored on User.themePreference and applied by next-themes. */
export const THEME = {
  storageKey: 'bms-theme',
  options: [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'system', label: 'Follow device setting' },
  ] as const,
};

export type ThemeValue = (typeof THEME.options)[number]['value'];
