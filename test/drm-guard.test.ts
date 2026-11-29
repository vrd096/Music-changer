import { describe, it, expect, afterEach } from 'vitest';
import {
  isProtectedMedia,
  markEmeRequested,
  markMediaKeysSet,
  setDrmHostOverride,
} from '../src/content/interception/drm-guard';

describe('drm-guard', () => {
  afterEach(() => {
    setDrmHostOverride(null);
  });

  it('по умолчанию защищённое медиа не обнаружено', () => {
    expect(isProtectedMedia()).toBe(false);
    expect(isProtectedMedia(null)).toBe(false);
  });

  it('MSE-поток (srcObject) на DRM-площадке с EME считается защищённым', () => {
    setDrmHostOverride('open.spotify.com');
    markEmeRequested();
    const mseElement = { srcObject: {} } as unknown as HTMLMediaElement;
    expect(isProtectedMedia(mseElement)).toBe(true);
  });

  it('обычный http-поток не защищён даже при запросе EME (SoundCloud/магазины)', () => {
    setDrmHostOverride('soundcloud.com');
    markEmeRequested();
    const plain = {
      srcObject: null,
      src: 'https://cdn.example.com/track.mp3',
      currentSrc: 'https://cdn.example.com/track.mp3',
    } as unknown as HTMLMediaElement;
    expect(isProtectedMedia(plain)).toBe(false);
  });

  it('оценивает нативные MediaKeys элемента (Spotify)', () => {
    setDrmHostOverride('open.spotify.com');
    const el = { mediaKeys: {} } as unknown as HTMLMediaElement;
    expect(isProtectedMedia(el)).toBe(true);
  });

  it('blob-поток (MSE) при запрошенном EME считается защищённым на DRM-площадке', () => {
    setDrmHostOverride('open.spotify.com');
    const el = {
      srcObject: null,
      src: 'blob:https://open.spotify.com/abc',
      currentSrc: '',
    } as unknown as HTMLMediaElement;
    expect(isProtectedMedia(el)).toBe(true);
  });

  it('blob-поток на обычном сайте (SoundCloud) не считается DRM', () => {
    setDrmHostOverride('soundcloud.com');
    markEmeRequested();
    const el = {
      srcObject: null,
      src: 'blob:https://soundcloud.com/abc',
      currentSrc: '',
    } as unknown as HTMLMediaElement;
    expect(isProtectedMedia(el)).toBe(false);
  });

  it('защищённым считается только элемент с MediaKeys на DRM-хосте', () => {
    setDrmHostOverride('open.spotify.com');
    const protectedEl = { srcObject: null } as unknown as HTMLMediaElement;
    const plainEl = { srcObject: null } as unknown as HTMLMediaElement;

    markMediaKeysSet(protectedEl);

    expect(isProtectedMedia(protectedEl)).toBe(true);
    expect(isProtectedMedia(plainEl)).toBe(false);
  });

  it('MediaKeys на не-DRM сайте (SoundCloud) не включает DRM-режим', () => {
    setDrmHostOverride('soundcloud.com');
    markEmeRequested();
    const el = { srcObject: null, mediaKeys: {} } as unknown as HTMLMediaElement;
    markMediaKeysSet(el);
    expect(isProtectedMedia(el)).toBe(false);
  });
});
