let emeRequested = false;
let isInstalled = false;

const DRM_HOSTS = ['spotify.com', 'music.apple.com', 'tidal.com', 'deezer.com', 'music.yandex.ru'];

let hostOverride: string | null = null;

export function setDrmHostOverride(host: string | null): void {
  hostOverride = host;
}

function isDrmHost(): boolean {
  const host = (
    hostOverride ?? (typeof location !== 'undefined' ? location.hostname : '')
  ).toLowerCase();
  if (!host) return false;
  return DRM_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

const protectedElements = new WeakSet<HTMLMediaElement>();

export function markEmeRequested(): void {
  emeRequested = true;
}

export function markMediaKeysSet(el?: HTMLMediaElement | null): void {
  if (el) protectedElements.add(el);
}

export function isProtectedMedia(el?: HTMLMediaElement | null): boolean {
  if (!el) return false;
  if (!isDrmHost()) return false;
  if (protectedElements.has(el)) return true;
  if (el.mediaKeys) return true;
  if (emeRequested && (el.srcObject || (el.src || el.currentSrc || '').startsWith('blob:'))) {
    return true;
  }
  return false;
}

type RequestMediaKeySystemAccess = Navigator['requestMediaKeySystemAccess'];
type SetMediaKeys = HTMLMediaElement['setMediaKeys'];

export function installDrmGuard(): void {
  if (isInstalled || typeof navigator === 'undefined') return;
  isInstalled = true;

  const originalRequest = navigator.requestMediaKeySystemAccess?.bind(navigator);
  if (originalRequest) {
    navigator.requestMediaKeySystemAccess = function (
      this: Navigator,
      keySystem: string,
      supportedConfigurations: MediaKeySystemConfiguration[],
    ): Promise<MediaKeySystemAccess> {
      markEmeRequested();
      return originalRequest(keySystem, supportedConfigurations);
    } as RequestMediaKeySystemAccess;
  }

  if (typeof HTMLMediaElement !== 'undefined') {
    const originalSetMediaKeys = HTMLMediaElement.prototype.setMediaKeys;
    if (originalSetMediaKeys) {
      HTMLMediaElement.prototype.setMediaKeys = function (
        this: HTMLMediaElement,
        mediaKeys: MediaKeys | null,
      ): Promise<void> {
        if (mediaKeys) markMediaKeysSet(this);
        return originalSetMediaKeys.call(this, mediaKeys);
      } as SetMediaKeys;
    }
  }
}
