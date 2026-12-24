import { useEffect, useState } from 'react';

/**
 * Strictly gates PC-only drag-and-drop split panels (Dockview) behind
 * fine-pointer desktop devices with width >= 1024px.
 */
export function useIsDesktopSplitCapable(): boolean {
  const query = '(pointer: fine) and (min-width: 1024px)';
  const [matches, setMatches] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia(query).matches : true
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return matches;
}

export function usePwaEnvironment() {
  const isIos =
    typeof navigator !== 'undefined' &&
    /iPad|iPhone|iPod/.test(navigator.userAgent);
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((navigator as { standalone?: boolean }).standalone));
  return { isIos, isStandalone };
}

/**
 * Tracks the exact live visualViewport height and offsetTop on iPhone PWA / mobile Safari
 * so the shell snaps directly above the software keyboard as soon as it opens and fills
 * edge-to-edge when closed.
 */
export function useMobileViewport(): {
  height: number | null;
  offsetTop: number;
  keyboardOpen: boolean;
} {
  const [state, setState] = useState<{
    height: number | null;
    offsetTop: number;
    keyboardOpen: boolean;
  }>({
    height: null,
    offsetTop: 0,
    keyboardOpen: false,
  });

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;

    let lastWidth = Math.round(vv.width);
    let baselineHeight = Math.max(window.innerHeight, Math.round(vv.height));
    let timers: number[] = [];
    let rafId: number | null = null;

    const clearScheduled = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      for (const id of timers) window.clearTimeout(id);
      timers = [];
    };

    const update = () => {
      const currWidth = Math.round(vv.width);
      const currVvHeight = Math.round(vv.height);
      if (Math.abs(currWidth - lastWidth) > 40) {
        lastWidth = currWidth;
        baselineHeight = Math.max(window.innerHeight, currVvHeight);
      }

      const activeEl = document.activeElement;
      const inputFocused =
        activeEl instanceof HTMLElement &&
        (activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'INPUT' ||
          activeEl.isContentEditable);

      const maxRefHeight = Math.max(baselineHeight, window.innerHeight);
      const shrink = maxRefHeight - currVvHeight;
      const keyboardOpen = shrink > 100 || (inputFocused && shrink > 60);

      if (!keyboardOpen) {
        baselineHeight = Math.max(baselineHeight, window.innerHeight, currVvHeight);
      }

      const nextHeight = keyboardOpen ? currVvHeight : null;
      // Keep top synced to vv.offsetTop while keyboard is open; do NOT call window.scrollTo(0, 0)
      // after reading offsetTop or iOS resets offsetTop while React keeps the stale top value.
      const nextOffsetTop = keyboardOpen ? Math.max(0, Math.round(vv.offsetTop)) : 0;

      setState((prev) => {
        if (
          prev.height === nextHeight &&
          prev.offsetTop === nextOffsetTop &&
          prev.keyboardOpen === keyboardOpen
        ) {
          return prev;
        }
        return {
          height: nextHeight,
          offsetTop: nextOffsetTop,
          keyboardOpen,
        };
      });

      if (!keyboardOpen && (window.scrollY !== 0 || vv.offsetTop !== 0)) {
        window.scrollTo(0, 0);
      }
    };

    const scheduleBurst = () => {
      clearScheduled();
      update();
      rafId = requestAnimationFrame(() => {
        rafId = null;
        update();
      });
      for (const ms of [60, 150, 300, 500]) {
        timers.push(window.setTimeout(update, ms));
      }
    };

    const onOrientationChange = () => {
      baselineHeight = Math.max(window.innerHeight, Math.round(vv.height));
      scheduleBurst();
    };

    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', onOrientationChange);
    document.addEventListener('focusin', scheduleBurst);
    document.addEventListener('focusout', scheduleBurst);

    return () => {
      clearScheduled();
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', onOrientationChange);
      document.removeEventListener('focusin', scheduleBurst);
      document.removeEventListener('focusout', scheduleBurst);
    };
  }, []);

  return state;
}
