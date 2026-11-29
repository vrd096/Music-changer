# Универсальный захват аудио и честное состояние BPM/KEY

Дата: 2026-11-15. Статус: на согласовании.
Связанные документы: [`PROJECT.md`](../../../.agents/PROJECT.md), [`2026-06-04-universal-audio-interception-v2-design.md`](2026-06-04-universal-audio-interception-v2-design.md).

## 1. Проблема и подтверждённый диагноз

Симптом: на `https://www.juno.co.uk/all/all_dj_charts/` после клика по превью BPM и KEY крутятся бесконечно.

Живой прогон (Chrome с расширением, CDP, свежий профиль) дал точную картину.

Плеер — обычный `<audio src="https://stream.juno.co.uk/?track_key=…">`. Трап воспроизведения сработал, каскад прошёл все четыре стратегии:

| Уровень           | Итог    | Причина в логе                                                                  |
| ----------------- | ------- | ------------------------------------------------------------------------------- |
| Buffer Fetch      | FAILED  | `Access to fetch at https://stream.juno.co.uk/… blocked by CORS policy`         |
| AudioContext Hook | FAILED  | `Hook timed out waiting for AudioContext creation`                              |
| Pre-Claim         | FAILED  | `Cross-origin media without CORS — capture would be silent`                     |
| Fallback          | SUCCESS | `pipeline.connect: source= NULL`, `Fallback mode — no source, clearing BPM/Key` |

Состояние в `chrome.storage.local` после этого:

```json
{ "detectedBpm": null, "detectedKey": null, "isDetecting": true }
```

Отсюда две независимые причины.

**Причина A — класс сайтов, а не конкретный домен.** Аудио лежит на CDN, который не отдаёт `Access-Control-Allow-Origin`, сайт использует plain `<audio>` без Web Audio. Внутри страницы такой поток взять нечем: страничный `fetch` блокируется CORS, хукать `AudioContext` нечего, Pre-Claim по замыслу отказывается, потому что `createMediaElementSource` на cross-origin без CORS даёт тишину. Тот же элемент в контексте расширения скачивается нормально: `GET https://stream.juno.co.uk/?track_key=…` → `200`, `audio/mpeg`, `1 920 000` байт. То есть блокирует только origin страницы.

**Причина B — универсальный баг состояния, не связанный с сайтом.** [`service-worker.ts`](../../../src/background/service-worker.ts:499) считает `isDetecting: !(hasBpm && hasKey)`; при `null/null` это `true`, то есть «анализирую», хотя анализировать нечего. Попап поллит storage каждые 500 мс ([`App.tsx`](../../../src/popup/App.tsx:135)) и возвращает `isLoading=true` даже после корректного `setIsDetecting(false)` из сообщения ([`App.tsx`](../../../src/popup/App.tsx:252)). Один флаг отвечает за оба значения, поэтому при частичном результате половина спиннера остаётся навсегда. Пауза элемента тоже пишет `bpm:null` ([`content.ts`](../../../src/content/content.ts:73)), что снова включает «анализирую».

Причина B объясняет вечный спиннер на любом сайте; причина A — почему на Juno нет данных вообще.

## 2. Цели и не-цели

Цели:

1. Новый сайт поддерживается без правки кода под домен.
2. Пользователь никогда не видит бесконечный спиннер: состояние либо результат, либо явная причина недоступности.
3. Список CDN в [`rules.json`](../../../src/rules.json:1) перестаёт быть механизмом расширения поддержки сайтов.

Не-цели (в этой итерации):

1. Унификация двух аудиодвижков (legacy Beatport остаётся, см. инвариант 5 в `PROJECT.md`).
2. Телеметрия в сеть. Сбор данных — только локальный.
3. Переписывание UI попапа и sidepanel сверх карточки BPM/KEY.

## 3. Целевая архитектура

Пять слоёв, каждый тестируется отдельно и не знает о внутренностях соседей. Ядро составляют слои 1–4; слой 5 необязателен и не влияет на базовую работоспособность.

### Слой 1. Capability-пробы вместо доменных проверок

Новый модуль `src/content/interception/probe.ts` — чистая функция без сети и без побочных эффектов:

```ts
export interface MediaCapabilities {
  kind: 'http' | 'blob' | 'mse' | 'unknown';
  sameOrigin: boolean;
  corsEnabled: boolean;
  alreadyCaptured: boolean;
  hasAudioContext: boolean;
  duration: number;
}

export function probeMedia(el: HTMLMediaElement, src: string): MediaCapabilities;
```

Правила: `src.startsWith('blob:')` → `mse`; сравнение `new URL(src).origin` с `location.origin` → `sameOrigin`; `el.crossOrigin === 'anonymous' || 'use-credentials'` → `corsEnabled`; `alreadyCaptured` — флаг, который ставит наш `createMediaElementSource`-хук или повторная попытка с ошибкой `InvalidStateError`.

Каскад перестаёт спрашивать «что это за сайт» и спрашивает «что доступно». Порядок в [`content.ts`](../../../src/content/content.ts:37) получает третий вход — пробы, а не только тег и схему URL.

### Слой 2. Лестница стратегий

Нумерация шагов ниже — это порядок выбора, а не значения `level` из [`types.ts`](../../../src/content/interception/types.ts:12). Перестановка порядка запрещена инвариантом `PROJECT.md` и допускается только вместе с прогоном [`cascade-behavior.test.ts`](../../../test/cascade-behavior.test.ts:1).

| Шаг | Стратегия                        | Условие выбора по пробам            | Что даёт                                                           |
| --- | -------------------------------- | ----------------------------------- | ------------------------------------------------------------------ |
| 1   | MediaElementSource               | `sameOrigin` или `corsEnabled`      | Полный DSP без скачивания, работает и для blob/MSE                 |
| 2   | Buffer Fetch в странице          | `sameOrigin` и `kind === 'http'`    | Та же логика, что сейчас, но выбирается осознанно                  |
| 3   | **Buffer Fetch через SW-прокси** | `kind === 'http'` и не `sameOrigin` | Новый шаг: скачивание из контекста расширения, CORS не применяется |
| 4   | Pre-Claim и Hook                 | `hasAudioContext`                   | Ловля контекста, созданного сайтом                                 |
| 5   | TabCapture                       | всё остальное                       | Последний рубеж, работает всегда                                   |
| 6   | Degraded                         | ничего не сработало                 | Только скорость и тон, BPM/KEY честно недоступны                   |

Шаг 1 не вытесняет молча текущий первый шаг Buffer Fetch для direct http audio: порядок этих двух шагов фиксируется по результату теста, а не по предпочтению.

Инвариант 6 из `PROJECT.md` сохраняется: `cascadeLock`, `handledElements`, единственный прогон. Меняется одно — Fallback больше не возвращает «успех». Нужен новый вариант результата:

```ts
export interface InterceptionResult {
  success: boolean;
  strategy: 0 | 1 | 2 | 3 | 4 | 5;
  sourceNode?: AudioNode;
  reason?: string;
  nextLevel?: number;
  degraded?: boolean; // новый: пайплайн подключён без источника
  retryOnNextPlay?: boolean; // новый: разрешить повтор после жеста/смены src
}
```

### Слой 3. Fetch-прокси в service worker

Поток, без нарушения моста worlds:

1. [`strategy-buffer.ts`](../../../src/content/interception/strategy-buffer.ts:40) в MAIN world, получив отказ страничного `fetch` с признаком CORS, делает `window.postMessage({ __tp_fetch_audio: true, requestId, url }, '*')`.
2. [`content-dispatcher.ts`](../../../src/content/content-dispatcher.ts:44) в ISOLATED world слушает `__tp_fetch_audio` и пересылает `{ type: 'FETCH_AUDIO', requestId, url }` в SW.
3. SW (host-право уже запрашивается попапом, [`App.tsx`](../../../src/popup/App.tsx:205)) выполняет `fetch`, ограничивает размер и время, отвечает `ArrayBuffer`.
4. Диспетчер возвращает буфер в MAIN через `window.postMessage({ __tp_fetch_audio_result: true, requestId, ok, buffer, error })`.
5. MAIN декодирует через `ctx.decodeAudioData` и создаёт `AudioBufferSourceNode` — существующая ветка `isBufferSource` в [`pipeline.ts`](../../../src/content/processing/pipeline.ts:606) уже это умеет.

Ограничения, которые обязательно кодируются: таймаут 15 с (как `BUFFER_FETCH_TIMEOUT_MS`), потолок размера 32 МБ, отказ при `content-type` не `audio/*` и не `video/*`, немедленный отказ, если host-право не выдано (`chrome.permissions.contains`), лимит одного параллельного запроса на вкладку.

### Слой 4. Честное состояние BPM/KEY

Один флаг `isDetecting` заменяется состоянием по каждому значению:

```ts
export type AnalysisStatus = 'idle' | 'analyzing' | 'done' | 'unavailable';

export interface MetricsState {
  tabId: number | null;
  bpm: number | null;
  key: string | null;
  bpmStatus: AnalysisStatus;
  keyStatus: AnalysisStatus;
  reason: string | null;
  strategyLevel: number;
  updatedAt: number;
}
```

Правила перехода:

1. Источник подключён, анализатор запущен → `analyzing` для обоих.
2. Пришёл BPM → `bpmStatus = 'done'`, `keyStatus` живёт своей жизнью.
3. Любая стратегия вернула `degraded` → оба `unavailable`, `reason` из лога стратегии.
4. `analyzing` без heartbeat дольше 20 с → `unavailable` с причиной `analysis-timeout`. Пайплайн подтверждает анализ каждые 5 с, потому что `RealTimeBpmAnalyzer` стабилизируется до 60 с и молчание означает сбой, а не медленный расчёт.
5. Пауза элемента → `idle`, не `unavailable` и не `analyzing`.
6. Смена вкладки или элемента → состояние сбрасывается по `tabId`/`src`, а не остаётся глобальным.
7. Тишина в захвате (RMS ниже `1e-4` дольше 8 с, `readyState` без данных, реклама, отцепленный video) → `unavailable` с причиной `no-signal`; при возврате сигнала статус сам возвращается в `analyzing`.
8. Медиа короче 30 с (`duration > 0 && duration < 30`) — карточка BPM/KEY не показывается; при неизвестной длительности карточка остаётся.

Хранение: `chrome.storage.local.metricsState` вместо `isDetecting`, `detectedBpm`, `detectedKey`. Читатели — [`App.tsx`](../../../src/popup/App.tsx:78) и [`sidepanel/App.tsx`](../../../src/sidepanel/App.tsx:74); поллинг каждые 500 мс убирается, остаётся `chrome.storage.onChanged`.

Карточка [`BpmKeyCard.tsx`](../../../src/popup/components/BpmKeyCard.tsx:9) получает `bpmStatus`/`keyStatus`/`reason`. Спиннер — только при `analyzing`. При `unavailable` — значение `--` и короткая причина с подсказкой действия (`нажмите ▶`, `нужен TabCapture`, `сайт защищён DRM`). Тексты через [`translate()`](../../../src/shared/i18n.ts:1) с ключами в `src/assets/i18n/ui/*.json` и `_locales`.

### Слой 5. Декларативные подсказки и самодиагностика

`src/platform-hints.json` — данные, не код. Схема: `{ host, mediaSelector?, playButtonSelector?, drm?, preferCapture?, notes? }`. Ядро работает без файла; подсказка лишь уточняет поведение на известных сайтах. Адаптеры из `src/content/platform-adapters/` постепенно сводятся к одному универсальному, читающему этот файл.

Самодиагностика: SW агрегирует `{ host, strategyLevel, finalStatus, reason }` в `chrome.storage.local.unknownHosts`. Отправки наружу нет. Цель — добавлять подсказки по фактическим данным, а не по отзывам в сторе.

## 4. Диаграмма потока

```mermaid
flowchart TD
    A[Клик play на сайте] --> B[PlayTrap ловит media element]
    B --> C[probeMedia: kind, sameOrigin, corsEnabled]
    C --> D{Источник читается в странице}
    D -- да --> E[MediaElementSource или Buffer Fetch]
    D -- нет --> F[Buffer Fetch через SW-прокси]
    F --> G{Буфер получен}
    G -- да --> H[decodeAudioData и AudioBufferSourceNode]
    G -- нет --> I[Pre-Claim и Hook]
    I --> J{Сработало}
    J -- нет --> K[TabCapture]
    K --> L{Успех}
    L -- нет --> M[Degraded: скорость и тон, BPM и KEY unavailable]
    E --> N[Pipeline: analysisState analyzing]
    H --> N
    N --> O{BPM и KEY пришли}
    O -- да --> P[UI: значения]
    O -- нет за 20 с --> Q[UI: unavailable с причиной]
```

## 5. Изменения по файлам

| Файл                                          | Изменение                                                                                 |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `src/content/interception/probe.ts`           | новый модуль capability-проб                                                              |
| `src/content/interception/types.ts`           | `degraded`, `retryOnNextPlay` в `InterceptionResult`                                      |
| `src/content/content.ts`                      | выбор порядка стратегий по пробам, Fallback помечает `degraded`, повтор после смены `src` |
| `src/content/interception/strategy-buffer.ts` | при CORS-отказе делегирует в SW-прокси                                                    |
| `src/content/content-dispatcher.ts`           | обработка `__tp_fetch_audio` и проброс `FETCH_AUDIO`                                      |
| `src/background/service-worker.ts`            | `FETCH_AUDIO`, сборка `metricsState`, вывод `isDetecting` из нового состояния             |
| `src/shared/types.ts`                         | `AnalysisStatus`, `MetricsState`, новые типы сообщений                                    |
| `src/popup/App.tsx`, `src/sidepanel/App.tsx`  | подписка на `metricsState`, удаление поллинга и локального флага                          |
| `src/popup/components/BpmKeyCard.tsx`         | статусы, причина, ключи i18n                                                              |
| `src/content/processing/pipeline.ts`          | отправка статусов вместо `isCapturing`                                                    |
| `src/rules.json`                              | новые записи не добавляются; существующие остаются до проверки прокси                     |

## 6. Риски и как они закрываются

| Риск                                          | Ответ                                                                                         |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Большой буфер через `runtime.sendMessage`     | Потолок 32 МБ, отказ раньше; при превышении — TabCapture                                      |
| `ArrayBuffer` копируется при structured clone | Допустимо для превью по 2 МБ; при росте — чанки по 4 МБ                                       |
| Двойной звук при TabCapture                   | Элемент глушится до старта захвата, проверка `paused`                                         |
| Host-право не выдано                          | Прокси отказывает сразу, UI показывает причину и кнопку выдачи                                |
| `decodeAudioData` при `suspended` контексте   | Проверка есть в стратегии, сообщение остаётся `unavailable` с причиной `needs-gesture`        |
| Ошибка в пробе ломает каскад                  | Проба не бросает наружу, при исключении возвращает `unknown` и каскад идёт по старому порядку |

## 7. Проверка

Автотесты: `npx vitest run` — расширить [`cascade-behavior.test.ts`](../../../test/cascade-behavior.test.ts:1) кейсами: проба для same-origin/cross-origin/blob, деградация Fallback, переходы `MetricsState`.

Ручной прогон (CDP, свежий профиль): Juno chart page — после клика по превью появляется BPM и KEY; Traxsource и Bandcamp — без регрессии; YouTube — без регрессии; сайт с DRM — сразу `unavailable` без спиннера.

Критерии приёмки:

1. На Juno BPM и KEY появляются без правки кода под домен.
2. Ни на одной странице состояние не остаётся `analyzing` дольше 20 с.
3. `isDetecting`, `detectedBpm`, `detectedKey` удалены из storage, чтений старого флага не осталось.
4. Логи `[Content]`, `[SW]`, `[Dispatcher]` сохранены, добавлены сообщения о выборе стратегии по пробам и о прокси.

## 8. Порядок работ

Реализация делится на два последовательных плана: первый закрывает состояние BPM/KEY, второй — универсальный захват. Это позволяет проверить эффект «спиннеров больше нет» до того, как меняется перехват.

План 1, состояние:

1. Типы и `MetricsState`, миграция SW и обоих UI на новое состояние.
2. `probe.ts` и подключение к выбору стратегий.
3. `degraded` в Fallback и повтор после смены `src`.
4. Fetch-прокси: диспетчер, SW, буфер в стратегии.
5. Проверка на Juno, Traxsource, Bandcamp, YouTube.
6. `platform-hints.json` и локальная самодиагностика.
