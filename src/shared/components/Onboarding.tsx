import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { translate } from '../i18n';
import './onboarding.css';

const completionKey = 'onboardingCompleted';

const steps = [
  { target: 'power', title: 'uiOn', text: 'onboardingPower' },
  { target: 'settings', title: 'uiSettings', text: 'onboardingSettings' },
  { target: 'theme', title: 'uiTheme', text: 'onboardingTheme' },
  { target: 'pitch', title: 'uiPitch', text: 'onboardingPitch' },
  { target: 'speed', title: 'uiSpeed', text: 'onboardingSpeed' },
  { target: 'eq', title: 'uiEqualizer', text: 'onboardingEq' },
  { target: 'bpm', title: 'BPM', text: 'onboardingBpm' },
  { target: 'key', title: 'uiKey', text: 'onboardingKey' },
] as const;

type Step = (typeof steps)[number];

interface Position {
  spotlight: React.CSSProperties;
  card: React.CSSProperties;
  arrow: 'top' | 'bottom' | undefined;
  arrowLeft: number;
}

function findTarget(step: Step): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-onboarding="${step.target}"]`);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function getPosition(target: HTMLElement, card: HTMLElement): Position {
  const padding = 10;
  const gap = 12;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  const rect = target.getBoundingClientRect();
  const spotlightLeft = clamp(rect.left - 4, 2, viewportWidth - 2);
  const spotlightRight = clamp(rect.right + 4, spotlightLeft, viewportWidth - 2);
  const spotlightTop = clamp(rect.top - 4, 2, viewportHeight - 2);
  const spotlightBottom = clamp(rect.bottom + 4, spotlightTop, viewportHeight - 2);
  const center = (spotlightLeft + spotlightRight) / 2;
  const cardWidth = card.offsetWidth;
  const cardHeight = card.offsetHeight;
  const below = spotlightBottom + gap;
  const above = spotlightTop - gap - cardHeight;
  const fitsBelow = below + cardHeight <= viewportHeight - padding;
  const fitsAbove = above >= padding;
  const preferBelow = fitsBelow || (!fitsAbove && viewportHeight - spotlightBottom > spotlightTop);
  const left = clamp(center - cardWidth / 2, padding, viewportWidth - cardWidth - padding);
  const top = clamp(preferBelow ? below : above, padding, viewportHeight - cardHeight - padding);
  let arrow: Position['arrow'];
  if (top >= spotlightBottom + 6) arrow = 'top';
  else if (top + cardHeight <= spotlightTop - 6) arrow = 'bottom';

  return {
    spotlight: {
      left: spotlightLeft,
      top: spotlightTop,
      width: spotlightRight - spotlightLeft,
      height: spotlightBottom - spotlightTop,
    },
    card: { left, top },
    arrow,
    arrowLeft: clamp(center - left, 16, cardWidth - 16),
  };
}

interface TourProps {
  step: Step;
  index: number;
  count: number;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
  onTargetGone: () => void;
}

const Tour: React.FC<TourProps> = ({ step, index, count, onBack, onNext, onSkip, onTargetGone }) => {
  const headingId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<Position>();

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useLayoutEffect(() => {
    const target = findTarget(step);
    const card = cardRef.current;
    if (!target || !card) {
      onTargetGone();
      return;
    }

    nextRef.current?.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const update = () => {
      if (!target.isConnected) {
        onTargetGone();
        return;
      }
      setPosition(getPosition(target, card));
    };
    update();

    const resize = new ResizeObserver(update);
    resize.observe(target);
    resize.observe(card);
    const removal = new MutationObserver(() => {
      if (!target.isConnected) update();
    });
    removal.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      resize.disconnect();
      removal.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [step, onTargetGone]);

  const title = step.title === 'BPM' ? step.title : translate(step.title);

  return (
    <dialog
      ref={dialogRef}
      className="onboarding"
      aria-labelledby={headingId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onSkip();
      }}>
      {position && (
        <div className="onboarding-spotlight" style={position.spotlight} aria-hidden="true" />
      )}
      <section
        ref={cardRef}
        className="onboarding-card"
        style={position?.card}>
        {position?.arrow && (
          <span
            className={`onboarding-pointer onboarding-pointer--${position.arrow}`}
            style={{ left: position.arrowLeft }}
            aria-hidden="true"
          />
        )}
        <div className="onboarding-content">
          <div className="onboarding-topline">
            <span>{translate('onboardingDialog')}</span>
            <span aria-live="polite">{index + 1} / {count}</span>
          </div>
          <div className="onboarding-progress" aria-hidden="true">
            {Array.from({ length: count }, (_, segment) => (
              <span key={segment} data-complete={segment <= index} />
            ))}
          </div>
          <div aria-live="polite">
            <h2 id={headingId}>{step.target === 'power' ? `${title} / ${translate('uiOff')}` : title}</h2>
            <p id={descriptionId}>{translate(step.text)}</p>
          </div>
          <div className="onboarding-actions">
            <button type="button" className="onboarding-skip" onClick={onSkip}>
              {translate('onboardingSkip')}
            </button>
            <div className="onboarding-navigation">
              {index > 0 && (
                <button type="button" onClick={onBack}>
                  {translate('uiBack')}
                </button>
              )}
              <button type="button" ref={nextRef} className="onboarding-primary" onClick={onNext}>
                {translate(index === count - 1 ? 'onboardingDone' : 'onboardingNext')}
              </button>
            </div>
          </div>
        </div>
      </section>
    </dialog>
  );
};

interface OnboardingProps {
  mainVisible: boolean;
  controlsReady: boolean;
  replayRequest: number;
}

export const Onboarding: React.FC<OnboardingProps> = ({ mainVisible, controlsReady, replayRequest }) => {
  const [completed, setCompleted] = useState<boolean>();
  const [tour, setTour] = useState<{ steps: Step[]; index: number; replay: boolean }>();
  const lastReplay = useRef(0);

  useEffect(() => {
    let active = true;
    let changed = false;
    const handleStorageChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes[completionKey]) return;
      changed = true;
      const done = changes[completionKey].newValue === true;
      setCompleted(done);
      if (done) setTour((current) => current?.replay ? current : undefined);
    };
    chrome.storage.onChanged.addListener(handleStorageChange);
    chrome.storage.local.get(completionKey).then(
      (stored) => {
        if (active && !changed) setCompleted(stored[completionKey] === true);
      },
      (error: unknown) => console.error('Could not read the tour preference', error),
    );
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(handleStorageChange);
    };
  }, []);

  useLayoutEffect(() => {
    if (!mainVisible || tour) return;
    const replay = replayRequest !== lastReplay.current;
    if (!replay && (!controlsReady || completed !== false)) return;
    const available = steps.filter((step) => findTarget(step));
    if (!available.length) return;
    lastReplay.current = replayRequest;
    setTour({ steps: available, index: 0, replay });
  }, [completed, controlsReady, mainVisible, replayRequest, tour]);

  const onTargetGone = useCallback(() => {
    setTour((current) => {
      if (!current) return current;
      const available = current.steps.filter((step) => findTarget(step));
      if (!available.length) return undefined;
      const previousCount = current.steps.slice(0, current.index).filter((step) => findTarget(step)).length;
      return { ...current, steps: available, index: Math.min(previousCount, available.length - 1) };
    });
  }, []);

  if (!tour || !mainVisible) return null;

  const finish = () => {
    setCompleted(true);
    setTour(undefined);
    void chrome.storage.local.set({ [completionKey]: true }).catch(console.error);
  };

  return (
    <Tour
      step={tour.steps[tour.index]}
      index={tour.index}
      count={tour.steps.length}
      onBack={() => setTour({ ...tour, index: tour.index - 1 })}
      onNext={() => {
        if (tour.index === tour.steps.length - 1) finish();
        else setTour({ ...tour, index: tour.index + 1 });
      }}
      onSkip={finish}
      onTargetGone={onTargetGone}
    />
  );
};
