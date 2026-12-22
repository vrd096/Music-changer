# Раздел Privacy practices в Chrome Web Store

Сверено с кодом версии 6.4.0. Тексты на английском предназначены для Developer Dashboard. Перед отправкой нужно сверить ответы с манифестом и поведением ZIP, который пойдёт на модерацию. [Инструкция Google](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)

## Single purpose

> Music Pitch Changer lets users adjust and analyse the sound playing in a Chrome tab. It changes pitch and playback speed, applies an equalizer, and estimates tempo (BPM) and musical key in the browser.

## Permission justifications

| Поле | Текст для Developer Dashboard |
|---|---|
| `activeTab` | Identifies the tab the user selected when they open the extension from the toolbar, so the controls can connect to that tab. |
| `scripting` | Registers scripts on sites the user has authorised so the extension can connect to the page's audio and video players and process playback. |
| `storage` | Remembers the user's interface and audio settings, stores the current analysis results and capture state, and keeps a bounded local log of warnings and errors. |
| `sidePanel` | Displays the audio controls and BPM and key readings alongside the selected page when the user chooses the side panel interface. |
| `declarativeNetRequest` | Adjusts response headers for media previews from specified Beatport, Traxsource, and Bandcamp-related hosts so the browser can read and process those previews. |
| `webNavigation` | Updates audio script registration when navigation begins so the extension can connect to supported media players on authorised sites. |
| `offscreen` | Hosts the audio stream and Web Audio processing used to estimate BPM and musical key from a captured Chrome tab when direct access to the page's audio is unavailable. |
| `tabCapture` | Captures audio from the selected Chrome tab when the extension needs its audio stream for processing or for BPM and key analysis. |
| Host permissions | Site access allows the extension to connect to media on sites the user opens. Some players serve the media from a separate domain. When needed for playback processing, the extension requests that media from the original provider. Chrome asks for consent to site access at runtime. |

Текущий интерфейс сначала просит опциональный доступ ко всем сайтам `*://*/*`. Если Chrome его не выдаёт, код пробует запросить доступ на текущем сайте. Для загрузки через service worker проверяется выданный доступ к домену медиа, который может отличаться от домена вкладки. Перед проверкой магазина нужно обосновать, почему более узкого доступа недостаточно для заявленных сценариев. Требование минимального доступа распространяется и на опциональные разрешения. [Политика минимальных разрешений](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq#minimum_permission)

## Remote code

Для текущего релиза ответ **No**. JavaScript, ворклеты и WebAssembly загружаются из пакета расширения. Сетевые запросы к сайтам и CDN загружают медиа для декодирования в Chrome. При изменении состава релиза этот ответ нужно перепроверить. [Требования Manifest V3](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements)

## Data usage

| Категория | Что обрабатывает текущая версия |
|---|---|
| Website content | Аудио веб-плеера и при необходимости звук вкладки. Из сигнала локально рассчитываются BPM и тональность. |
| Web history | Для подключения расширение использует адрес и заголовок вкладки, а для обработки — адрес медиа. Адрес страницы может сохраниться в локальном журнале ошибок. Интерфейс истории читает записи и плейлисты, если они уже есть в профиле. Доступа к истории Chrome через `chrome.history` в манифесте нет. |
| User activity | Сохраняются выбор языка, завершение тура, параметры обработки и настройки интерфейса. Тема, режим отображения и видимость компонентов могут синхронизироваться через Chrome. Аналитики кликов и отправки статистики разработчику в релизном коде не найдено. |

Аудио декодируется и обрабатывается в браузере. Для обработки расширение может запросить файл по HTTPS у исходного сайта или его CDN. Для загрузки через service worker адрес сверяется с источником медиа на странице, а домен — с разрешениями Chrome. Этот запрос идёт без учётных данных браузера (`credentials: 'omit'`) и без переходов по перенаправлениям. Диагностический журнал хранит до 200 локальных предупреждений и ошибок.

Эти категории описывают работу с данными, которую нужно раскрыть в публичном тексте. Для чекбоксов в кабинете сверить формулировку поля с финальной сборкой, в первую очередь для **Website content** и **Web history**. Локальная обработка и `Chrome Storage Sync` также должны быть отражены в политике. Сертификацию использования данных подтверждает владелец аккаунта после сверки. [Требования к раскрытию данных](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq) · [Инструкция по Data usage](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy#certify-your-data-use-practices)

## Перед загрузкой ZIP

Опубликовать [готовую страницу политики](../privacy/index.html) по публичному HTTPS-адресу, указать рабочий канал поддержки и внести ссылки в карточку. Страница автономна. Для публикации на GitHub Pages использовать источник, содержащий только публичную страницу. [Правила Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use) · [Настройка GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
