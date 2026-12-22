import english from '../_locales/en/messages.json';

const englishMessages: Record<string, { message: string; placeholders?: Record<string, { content: string }> }> = english;

export function translate(key: string, ...args: string[]): string {
  const localized = globalThis.chrome?.i18n?.getMessage?.(key, args);
  if (localized) return localized;

  const fallback = englishMessages[key];
  if (!fallback) return key;

  return fallback.message.replace(/\$(\w+)\$/g, (placeholder, name: string) => {
    const position = fallback.placeholders?.[name.toLowerCase()]?.content;
    return position ? (args[Number(position.slice(1)) - 1] ?? '') : placeholder;
  });
}
