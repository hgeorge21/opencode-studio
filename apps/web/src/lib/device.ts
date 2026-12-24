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
 * Tracks the exact live visualViewport height on iPhone PWA / mobile Safari
 * so the shell fits edge-to-edge with zero dead bottom gap when the keyboard opens or closes.
 */
export function useMobileViewport(): { height: number | null; keyboardOpen: boolean } {
  const [state, setState] = useState<{ height: number | null; keyboardOpen: boolean }>({
    height: null,
    keyboardOpen: false,
  });

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;

    const update = () => {
      const keyboardOpen = window.innerHeight - vv.height > 120;
      setState({
        height: keyboardOpen ? Math.round(vv.height) : null,
        keyboardOpen,
      });
      if (keyboardOpen) {
        window.scrollTo(0, 0);
      }
    };

    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);

  return state;
}
