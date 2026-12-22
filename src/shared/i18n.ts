import english from '../_locales/en/messages.json';

type Messages = Record<string, { message: string; placeholders?: Record<string, { content: string }> }>;

const englishMessages: Messages = english;
const preferenceKey = 'uiLanguagePreference';

export const uiLanguages = [
  ['id', 'Bahasa Indonesia'],
  ['cs', 'Čeština'],
  ['da', 'Dansk'],
  ['de', 'Deutsch'],
  ['en', 'English'],
  ['es', 'Español'],
  ['fr', 'Français'],
  ['hr', 'Hrvatski'],
  ['it', 'Italiano'],
  ['hu', 'Magyar'],
  ['nl', 'Nederlands'],
  ['no', 'Norsk bokmål'],
  ['pl', 'Polski'],
  ['pt_BR', 'Português (Brasil)'],
  ['ro', 'Română'],
  ['sk', 'Slovenčina'],
  ['fi', 'Suomi'],
  ['sv', 'Svenska'],
  ['vi', 'Tiếng Việt'],
  ['tr', 'Türkçe'],
  ['el', 'Ελληνικά'],
  ['bg', 'Български'],
  ['ru', 'Русский'],
  ['uk', 'Українська'],
  ['hi', 'हिन्दी'],
  ['th', 'ไทย'],
  ['zh_CN', '简体中文'],
  ['zh_TW', '繁體中文'],
  ['ja', '日本語'],
  ['ko', '한국어'],
] as const;

export type UiLanguage = 'auto' | (typeof uiLanguages)[number][0];

const catalogs = new Map<UiLanguage, Messages>([['en', englishMessages]]);
const listeners = new Set<() => void>();
let currentLanguage: UiLanguage = 'auto';
let currentMessages: Messages | undefined;
let revision = 0;

function isUiLanguage(value: unknown): value is UiLanguage {
  return value === 'auto' || uiLanguages.some(([code]) => code === value);
}

async function loadMessages(language: UiLanguage): Promise<Messages | undefined> {
  if (language === 'auto') return undefined;
  const cached = catalogs.get(language);
  if (cached) return cached;

  const response = await fetch(chrome.runtime.getURL(`_locales/${language}/messages.json`));
  if (!response.ok) throw new Error(`Could not load locale ${language}`);
  const messages = (await response.json()) as Messages;
  if (!messages?.uiLanguage?.message) throw new Error(`Invalid locale ${language}`);
  catalogs.set(language, messages);
  return messages;
}

async function applyLanguage(preference: unknown): Promise<void> {
  const language = isUiLanguage(preference) ? preference : 'auto';
  const request = ++revision;
  const messages = await loadMessages(language);
  if (request !== revision) return;

  currentLanguage = language;
  currentMessages = messages;
  document.documentElement.lang = translate('uiLanguage');
  listeners.forEach((listener) => listener());
}

export async function initializeUiLanguage(): Promise<void> {
  document.documentElement.lang = translate('uiLanguage');
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[preferenceKey]) {
      void applyLanguage(changes[preferenceKey].newValue).catch(console.error);
    }
  });
  const initialRevision = revision;
  try {
    const stored = await chrome.storage.local.get(preferenceKey);
    if (revision === initialRevision) await applyLanguage(stored[preferenceKey]);
  } catch (error) {
    console.error('Could not restore the interface language', error);
  }
}

export function getUiLanguage(): UiLanguage {
  return currentLanguage;
}

export function subscribeUiLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function saveUiLanguage(language: string): Promise<void> {
  if (!isUiLanguage(language)) throw new Error('Unsupported interface language');
  await loadMessages(language);
  await chrome.storage.local.set({ [preferenceKey]: language });
}

export function translate(key: string, ...args: string[]): string {
  if (!currentMessages) {
    const localized = globalThis.chrome?.i18n?.getMessage?.(key, args);
    if (localized) return localized;
  }

  const entry = currentMessages?.[key] ?? englishMessages[key];
  if (!entry) return key;

  return entry.message.replace(/\$(\w+)\$/g, (placeholder, name: string) => {
    const position = entry.placeholders?.[name.toLowerCase()]?.content;
    return position ? (args[Number(position.slice(1)) - 1] ?? '') : placeholder;
  });
}
