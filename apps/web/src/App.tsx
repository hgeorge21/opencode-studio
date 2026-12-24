import React, { Suspense } from 'react';
import { useIsDesktopSplitCapable } from './lib/device.ts';
import { MobilePwaShell } from './shell/MobilePwaShell.tsx';
import { useStudio } from './store/studio.tsx';

// Strictly lazy-load PC-only Dockview + xterm.js bundle so iPhone PWA stays fast and lean
const DesktopDockShell = React.lazy(() =>
  import('./shell/DesktopDockShell.tsx').then((m) => ({ default: m.DesktopDockShell }))
);

export function App() {
  const isDesktop = useIsDesktopSplitCapable();
  const { loading } = useStudio();

  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0b0e14] text-xs text-slate-400">
        Connecting to OpenCode Studio...
      </div>
    );
  }

  if (!isDesktop) {
    return <MobilePwaShell />;
  }

  return (
    <Suspense
      fallback={
        <div className="flex h-screen w-screen items-center justify-center bg-[#0b0e14] text-xs text-slate-400">
          Loading Desktop Split Workspace...
        </div>
      }
    >
      <DesktopDockShell />
    </Suspense>
  );
}
