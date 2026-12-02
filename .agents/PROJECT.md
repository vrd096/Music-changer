# Music Pitch Changer — карта проекта для AI-агента

Актуально на 2026-11-14. Всё ниже проверено по коду и [`package.json`](../../package.json).
Стек протух? Сверяйся с `package.json`, а не с этим файлом.

## 1. Что это

Chrome-расширение (Manifest V3, Chrome ≥ 123) для изменения тональности, скорости, EQ и определения BPM/Key
у любого аудио/видео на веб-странице. Работает без сервера: весь DSP идёт в браузере.

| Параметр                 | Значение                                                                                                                      |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Версия расширения        | `6.4.0` ([`manifest.json`](../../src/manifest.json:54)) — **не совпадает** с `1.0.0` в [`package.json`](../../package.json:3) |
| `minimum_chrome_version` | 123                                                                                                                           |
| `default_locale`         | `en`; локализации — `src/_locales/{en,ru}/messages.json`                                                                      |
| CSP                      | `script-src 'self' 'wasm-unsafe-eval'` — разрешён WASM для BPM-анализера                                                      |
| Сборка                   | Vite 5 + собственный [`build.mjs`](../../scripts/build.mjs:1)                                                                 |

## 2. Стек — только то, что реально установлено

```json
"dependencies": {
  "@soundtouchjs/audio-worklet": "^2.0.3",
  "@soundtouchjs/core": "^2.0.3",
  "react": "^18.2.0",
  "react-dom": "^18.2.0",
  "realtime-bpm-analyzer": "^5.0.13"
}
```

Dev: `vite@5.4`, `typescript@5.3.3`, `tailwindcss@4.3` + `@tailwindcss/vite`, `vitest@2.1`, `jsdom`, `@testing-library/react@16`, `@types/chrome`, `vite-plugin-static-copy`.

Известные рассинхроны (не исправляй в рамках другой задачи): `@types/react@19` при `react@18.2`; в [`tsconfig.json`](../../tsconfig.json:1) нет `noUncheckedIndexedAccess` и `exactOptionalPropertyTypes`; в `package.json` нет скриптов `test`/`lint`/`typecheck`.

### Не существует в проекте — не импортировать

| Чего нет                                       | Чем заменять                                                                                                    |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `zustand`, `@reduxjs/toolkit`, `react-redux`   | `useState`/`useRef` в компоненте + `chrome.storage` ([`storage.ts`](../../src/shared/storage.ts:1))             |
| `@tanstack/react-query`                        | `chrome.runtime.sendMessage` + слушатель `onMessage`                                                            |
| `react-router`, `react-router-dom`             | ручной стейт-роутинг: `type Page = 'main' \| 'history' \| 'settings'` ([`App.tsx`](../../src/popup/App.tsx:27)) |
| `clsx`, `tailwind-merge`, хелпер `cn()`        | шаблонные строки / `className={"a " + (cond ? "b" : "")}`                                                       |
| `zod`, `react-hook-form`, `dompurify`, `axios` | ручные проверки типов; `fetch`                                                                                  |
| `styled-components`, MUI, CSS Modules          | Tailwind-утилиты + CSS-переменные из [`theme.css`](../../src/shared/styles/theme.css:1)                         |
| Тест-раннер по `npm test`                      | `npx vitest run` (конфиг [`vitest.config.ts`](../../vitest.config.ts:1))                                        |

### Импорты и алиасы

Алиасы объявлены **только** в [`vite.config.ts`](../../vite.config.ts:28): `@`, `@shared`, `@background`, `@content`, `@popup`, `@sidepanel`.
В [`tsconfig.json`](../../tsconfig.json:1) **нет** `paths`, поэтому TypeScript их не резолвит.
Фактический стандарт в коде — **относительные пути** (`../shared/types`). Новый код — так же.
Вводить `@/…` можно лишь вместе с добавлением `paths` в `tsconfig.json`.

## 3. Карта слоёв

| Директория                          | Роль                                                                                      | Точка входа                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `src/background/`                   | SW: UI-режим popup/sidepanel, регистрация content scripts, badge, маршрутизация сообщений | [`service-worker.ts`](../../src/background/service-worker.ts:1)               |
| `src/content/`                      | MAIN-world скрипт: перехват аудио, каскад стратегий, пайплайн                             | [`content.ts`](../../src/content/content.ts:1)                                |
| `src/content/content-dispatcher.ts` | ISOLATED-world мост MAIN ↔ `chrome.runtime` через DOM-события                             | —                                                                             |
| `src/content/interception/`         | Стратегии перехвата + ранний `AudioContext`                                               | [`context-provider.ts`](../../src/content/interception/context-provider.ts:1) |
| `src/content/processing/`           | `ProcessingPipeline` (граф нод, EQ, скорость, тон), `BpmAnalyzer`, `KeyAnalyzer`          | [`pipeline.ts`](../../src/content/processing/pipeline.ts:38)                  |
| `src/content/interception/probe.ts` | Capability-пробы элемента: `kind`, `sameOrigin`, `corsEnabled`; выбор транспорта          | [`probe.ts`](../../src/content/interception/probe.ts:1)                       |
| `src/shared/metrics.ts`             | Правила состояния BPM/KEY (`AnalysisStatus`, `MetricsState`, таймаут, heartbeat)          | [`metrics.ts`](../../src/shared/metrics.ts:1)                                 |
| `src/content/platform-adapters/`    | Поиск медиа-элемента под конкретный сайт                                                  | [`index.ts`](../../src/content/platform-adapters/index.ts:18)                 |
| `src/offscreen/`                    | Offscreen-документ: захват потока `tabCapture` через `AudioEngine`                        | [`offscreen.ts`](../../src/offscreen/offscreen.ts:1)                          |
| `src/tabcapture/`                   | Отдельная вкладка-захватчик (`chrome.tabCapture`)                                         | [`tabcapture.ts`](../../src/tabcapture/tabcapture.ts:1)                       |
| `src/popup/`, `src/sidepanel/`      | React-UI; sidepanel переиспользует компоненты popup                                       | [`App.tsx`](../../src/popup/App.tsx:29)                                       |
| `src/shared/`                       | Типы, хелперы, storage, i18n, логгер, хуки, общие компоненты                              | [`types.ts`](../../src/shared/types.ts:1)                                     |
| `src/worklets/`                     | Готовые `.js` ворклеты, копируются в `dist/` как есть                                     | `soundtouch-processor.js`, `capture-processor.js`, `bungee-processor.js`      |

## 4. Инварианты — это не менять

1. **Два мира.** `content.ts` компилируется отдельным IIFE-билдом в `MAIN` world (доступ к `window`, гонка за `createMediaElementSource`); `content-dispatcher.ts` — `ISOLATED`, единственный, кто имеет `chrome.*`. Общаются только DOM-событиями и `window.postMessage`.
2. **Content scripts запрещено собирать как ESM** — Chrome не поддерживает модули в content scripts. Отсюда отдельный [`vite.config.iife.ts`](../../vite.config.iife.ts:1) в сборке.
3. **Регистрация динамическая:** [`registerContentScripts()`](../../src/background/content-scripts.ts:7) вызывается по `webNavigation`, `runAt: 'document_start'`, `allFrames: true`. Не переноси в `manifest.json`.
4. **Ранний `AudioContext`** создаётся до загрузки страницы (`getOrCreateEarlyContext`) — на этом держится стратегия PreClaim.
5. **Два аудиодвижка.** `ProcessingPipeline` — универсальный; `AudioEngine` — legacy, включается только на Beatport: `const useLegacyEngine = isBeatport` ([`content.ts`](../../src/content/content.ts:14)). Не унифицировать.
6. **Каскад.** Флаг `cascadeLock` гарантирует один прогон; `handledElements: WeakSet` защищает от повторной обработки; fallback закреплён на уровне 5.
7. **Worklets и `rb.wasm`** обязаны лежать в корне `dist/` и быть в `web_accessible_resources` ([`manifest.json`](../../src/manifest.json:55)) — иначе страница не сможет их загрузить.
8. **Кросс-доменное аудио** качается через service worker: MAIN → `__tp_fetch_audio` → диспетчер → `FETCH_AUDIO` → `ArrayBuffer` → base64 → [`decodeAudioData`](../../src/content/interception/strategy-buffer.ts:1). `rules.json` остаётся только для legacy-хостов, новые CDN в него не добавляются.
9. **Состояние BPM/KEY** живёт в `metricsState` и только в нём: `bpmStatus`/`keyStatus` независимы, `isDetecting`/`detectedBpm`/`detectedKey` удалены. Спиннер возможен только при `analyzing`, а пайплайн подтверждает анализ heartbeat-ом каждые 5 с.

### Порядок стратегий (не переставлять без теста)

| Тип элемента                   | Порядок                                                         |
| ------------------------------ | --------------------------------------------------------------- |
| `<audio>` + прямой http(s) URL | Buffer Fetch → AudioContext Hook → PreClaim → Fallback          |
| `<video>` или blob/MSE         | Direct → PreClaim → AudioContext Hook → Buffer Fetch → Fallback |

Ключевая функция — [`getStrategiesForElement()`](../../src/content/content.ts:33). Fallback = `preservesPitch = false` + `createMediaElementSource` + уведомление popup о необходимости TabCapture.

## 5. Протокол сообщений

| Направление            | Канал                                | Пример                                                                  |
| ---------------------- | ------------------------------------ | ----------------------------------------------------------------------- |
| popup/sidepanel → SW   | `chrome.runtime.sendMessage`         | `{ type: 'tabcapture-needed', url }`, `{ type: 'REQUEST_BPM_CAPTURE' }` |
| SW → popup/sidepanel   | `chrome.tabs.sendMessage` / ответ SW | `ServiceWorkerMessage` ([`types.ts`](../../src/shared/types.ts:115))    |
| content (MAIN) → world | `window.postMessage`                 | `{ __tp_drm: true }`, `{ __tp_metrics: true, detail }`                  |
| MAIN → dispatcher      | CustomEvent                          | `tp-dispatcher-message`, `tp-request-bpm-capture`                       |
| dispatcher → MAIN      | CustomEvent                          | `tp-command`, `tp-tabcapture-ready`                                     |
| SW ↔ offscreen         | `chrome.runtime.sendMessage`         | `STREAM_ID`, `KILL_AUDIO`, `GET_STATE`, `STATE_UPDATE`                  |

Ключи `chrome.storage`: `local` — `runtimeLog`, `eqSettings`, `metricsState`, `sidepanelOnceTabId`, `processingEnabled`; `sync` — `uiMode`. Флаг `isDrmSite` удалён: карточка BPM/KEY больше не скрывается, статус показывает `metricsState`.

## 6. Паттерны

### Новая стратегия перехвата

1. `src/content/interception/strategy-<name>.ts` → экспорт `createXStrategy(): InterceptionStrategy` ([`types.ts`](../../src/content/interception/types.ts:20): `level`, `name`, `detect(el)`).
2. Вернуть `InterceptionResult` с `success` и `reason` — без исключений наружу.
3. Подключить в `getStrategiesForElement()` в нужную ветку; при успехе вызвать `pipeline.connect(sourceNode, el)` и `setStrategyLevel(level)`.

### Новый адаптер платформы

`src/content/platform-adapters/<site>.ts` → `PlatformAdapter` (`canHandle(url)`, поиск элемента); добавить в массив `adapters` **до** `createDefaultAdapter()`.

### Новая карточка UI

`src/popup/components/<Name>Card.tsx`, `React.FC<Props>` с явным интерфейсом; стилизация — Tailwind-классы и `var(--accent-*)`; тексты — через [`translate()`](../../src/shared/i18n.ts:1) с ключами в `src/assets/i18n/ui/*.json` и `_locales`.

### Новая настройка, переживающая закрытие popup

`loadFromStorage<T>(key, fallback)` / `saveToStorage(key, value)` из [`storage.ts`](../../src/shared/storage.ts:1); `chrome.storage.local` в content/pipeline читать через `await chrome.storage.local.get([...])`.

## 7. Исключения проекта (не исправлять)

- `src/worklets/capture-processor.js` и `capture-processor.ts` существуют одновременно; собирается **`.js`** (копируется как есть).
- `content.ts` и `content-dispatcher.ts` имеют дублирующийся `INIT_FLAG` — намеренно, у каждого свой world.
- Версии в `manifest.json` (6.4.0) и `package.json` (1.0.0) расходятся — публикационная схема, не баг.
- `isVivExt()`, `isYaBrowser()`, `hasSidePanel()` в [`helpers.ts`](../../src/shared/helpers.ts:1) — обходы несовместимости браузеров.
- Забаненные URL (`isBlockedUrl`) — обязательная проверка при инъекции, не удалять.
- Подробные `console.log` с префиксами `[Content]`, `[SW]`, `[Dispatcher]` — рабочий инструмент отладки расширения, стиль сохранять.

## 8. Команды

| Команда              | Что делает                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------- |
| `npm run build`      | Vite-билд + IIFE-сборка `content`/`content-dispatcher` + проверка обязательных файлов в `dist/` |
| `npm run dev`        | То же с `--watch`                                                                               |
| `npm run dev:chrome` | Chrome/CFT с загруженным `dist/` + CDP `:9222` для MCP Playwright                               |
| `npm run clean`      | Удалить `dist/`                                                                                 |
| `npm run package`    | Zip из `dist/`                                                                                  |
| `npx vitest run`     | Тесты (`test/*.test.ts`)                                                                        |
| `npx tsc --noEmit`   | Проверка типов (отдельного скрипта нет)                                                         |

### Проверка в браузере (MCP Playwright)

1. `npm run build`, затем `npm run dev:chrome` — поднимает браузер с `--load-extension=dist` и CDP на `127.0.0.1:9222`.
2. MCP-сервер `playwright` из [`.roo/mcp.json`](../../.roo/mcp.json:1) подключается к этому CDP.
3. ID расширения детерминирован полем `key` в манифесте: `cjnannmmpmlbphfhnihdjdbhakjdcald` → `chrome-extension://<id>/popup/index.html`.
4. Брендовый Chrome 137+ игнорирует `--load-extension`; скрипт сам находит Chrome for Testing в `%LOCALAPPDATA%\ms-playwright`, при отсутствии — `npx -y playwright@latest install chromium`.
5. Хост-доступ (`optional_host_permissions`) на новом профиле выдаётся вручную через попап: без него content scripts не инжектятся.
6. Наблюдение — `browser_snapshot`/`browser_find`; логи расширения — `browser_console_messages`.

## 9. Чек-лист перед отправкой кода

1. Импорты относительные, расширение `.ts`/`.tsx` не указывается; нет `@/`, если не добавлены `paths` в tsconfig.
2. Нет импортов из таблицы «Не существует».
3. Нет `any`; новые ветки `switch` по `command`/`type` покрыты.
4. Если меняется схема сообщения — обновлён тип в [`types.ts`](../../src/shared/types.ts:1) и обе стороны (отправитель и слушатель).
5. Новые ворклеты/wasm добавлены в `web_accessible_resources` и в `requiredFiles` в [`build.mjs`](../../scripts/build.mjs:62).
6. Стиль файла сохранён (отступы, баннеры-секции, префиксы логов) — диф минимальный.
