export function translate(key: string, ...args: string[]): string {
  if (typeof chrome === 'undefined' || !chrome.i18n?.getMessage) return key;
  const msg = chrome.i18n.getMessage(key, args);
  return msg || key;
}
