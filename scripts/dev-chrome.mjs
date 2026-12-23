#!/usr/bin/env node

/**
 * Запускает Chrome/Chromium с локально собранным расширением (dist/) и CDP-портом.
 * К нему подключается MCP-сервер playwright (`--cdp-endpoint http://127.0.0.1:9222`).
 *
 * Использование:
 *   npm run build
 *   node scripts/dev-chrome.mjs
 *
 * Переопределение браузера: CHROME_PATH="C:\path\to\chrome.exe" node scripts/dev-chrome.mjs
 * Переопределение порта:    CDP_PORT=9333 node scripts/dev-chrome.mjs
 */

import { spawn } from 'child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { resolve, dirname, join } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = resolve(ROOT, 'dist');
const DEV_DIST = resolve(ROOT, '.tmp', 'dist-dev');
const PROFILE = process.env.PROFILE_DIR
  ? resolve(ROOT, process.env.PROFILE_DIR)
  : resolve(ROOT, '.tmp', 'profile');
const PORT = Number(process.env.CDP_PORT || 9222);

const EXTENSION_ID_HINT = 'cjnannmmpmlbphfhnihdjdbhakjdcald';

function findPlaywrightChromium() {
  const localAppData = process.env.LOCALAPPDATA || '';
  if (!localAppData) return null;
  const cache = join(localAppData, 'ms-playwright');
  if (!existsSync(cache)) return null;
  const revisions = readdirSync(cache)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]))
    .reverse();
  for (const revision of revisions) {
    for (const sub of ['chrome-win64', 'chrome-win']) {
      const binary = join(cache, revision, sub, 'chrome.exe');
      if (existsSync(binary)) return binary;
    }
  }
  return null;
}

function findChrome() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [
    process.env.CHROME_PATH,
    resolve(ROOT, '.tmp', 'chrome', 'chrome.exe'),
    findPlaywrightChromium(),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    localAppData ? join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    localAppData ? join(localAppData, 'Chromium', 'Application', 'chrome.exe') : null,
  ];
  return candidates.filter(Boolean).find((path) => existsSync(path)) || null;
}

if (!existsSync(join(DIST, 'manifest.json'))) {
  console.error('❌ dist/manifest.json не найден. Сначала выполни: npm run build');
  process.exit(1);
}

const chromePath = findChrome();
if (!chromePath) {
  console.error('❌ Chrome не найден. Задай CHROME_PATH или установи Chromium.');
  process.exit(1);
}

/**
 * Копирует dist/ в .tmp/dist-dev и добавляет host_permissions, чтобы контент-скрипты
 * регистрировались без ручной выдачи optional_host_permissions.
 */
function prepareDevDist() {
  prepareDir(DEV_DIST);
  cpSync(DIST, DEV_DIST, { recursive: true });
  const manifestPath = join(DEV_DIST, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const sourceManifest = JSON.parse(readFileSync(join(ROOT, 'src', 'manifest.json'), 'utf8'));
  manifest.key = sourceManifest.key;
  manifest.host_permissions = ['*://*/*'];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return DEV_DIST;
}

function prepareDir(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}

const EXTENSION_DIR = process.env.NO_DEV_MANIFEST ? DIST : prepareDevDist();

mkdirSync(PROFILE, { recursive: true });

const args = [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  `--disable-extensions-except=${EXTENSION_DIR}`,
  `--load-extension=${EXTENSION_DIR}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-features=Translate,MediaRouter',
  '--window-size=1280,900',
  'about:blank',
];

console.log(`🚀 Chrome: ${chromePath}`);
console.log(`📦 Расширение: ${EXTENSION_DIR}`);
console.log(`🗂️  Профиль: ${PROFILE}`);
console.log(`🔌 CDP: http://127.0.0.1:${PORT}`);

const child = spawn(chromePath, args, { stdio: 'ignore' });
child.on('error', (err) => {
  console.error('❌ Не удалось запустить Chrome:', err.message);
  process.exit(1);
});
child.on('exit', (code) => {
  console.log(`\nChrome завершён (код ${code ?? 0})`);
  process.exit(code ?? 0);
});

const versionEndpoint = `http://127.0.0.1:${PORT}/json/version`;
const listEndpoint = `http://127.0.0.1:${PORT}/json/list`;

async function waitForCdp() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const res = await fetch(versionEndpoint);
      if (res.ok) return await res.json();
    } catch {
      /* порт ещё не открыт */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

const version = await waitForCdp();
if (!version) {
  console.error(`❌ CDP не поднялся на порту ${PORT} за 15 секунд.`);
  child.kill();
  process.exit(1);
}

console.log(`✅ CDP готов · ${version.Browser}`);
console.log(`   webSocketDebuggerUrl: ${version.webSocketDebuggerUrl}`);

let extensionLoaded = false;
for (let attempt = 0; attempt < 20; attempt++) {
  try {
    const targets = await (await fetch(listEndpoint)).json();
    extensionLoaded = targets.some((t) => (t.url || '').startsWith('chrome-extension://'));
    if (extensionLoaded) break;
  } catch {
    /* цель ещё не создана */
  }
  await new Promise((r) => setTimeout(r, 250));
}

if (extensionLoaded) {
  console.log('✅ Расширение загружено (найден target chrome-extension://)');
} else {
  console.warn('⚠️  Расширение НЕ загрузилось через --load-extension.');
  console.warn('   В Chrome 137+ флаг отключён в branded-сборках. Решение:');
  console.warn('   1) npx -y playwright@latest install chromium');
  console.warn('   2) CHROME_PATH=<путь к chromium-*/chrome.exe> node scripts/dev-chrome.mjs');
  console.warn(
    '   3) либо один раз вручную: chrome://extensions → Загрузить распакованное → dist/',
  );
  console.warn(`   ID расширения: ${EXTENSION_ID_HINT}`);
}

console.log('\nДальше: подключи MCP playwright к CDP и открывай');
console.log(`   chrome-extension://${EXTENSION_ID_HINT}/popup/index.html`);
console.log('\nОстановить: Ctrl+C или закрыть окно Chrome.');
