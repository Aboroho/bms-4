'use client';

import * as React from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect;

/** True below the desktop breakpoint (lg). Shared by the inbox and focused chat. */
export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = React.useState(false);
  // Layout effect on the client: on phones the correct (mobile) tree is
  // chosen before first paint, so there is no desktop-card flash.
  useIsomorphicLayoutEffect(() => {
    const query = window.matchMedia('(max-width: 1023px)');
    const update = () => setIsMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return isMobile;
}
