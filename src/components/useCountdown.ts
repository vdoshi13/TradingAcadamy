import { useEffect, useState } from 'react';

/** Seconds left until `until` (ISO time), updated every second; null if no deadline. */
export function useCountdown(until: string | null): number | null {
  const calc = () => (until ? Math.max(0, Math.round((new Date(until).getTime() - Date.now()) / 1000)) : null);
  const [left, setLeft] = useState<number | null>(calc);
  useEffect(() => {
    setLeft(calc());
    if (!until) return;
    const t = setInterval(() => setLeft(calc()), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [until]);
  return left;
}
