import { useEffect, useState } from 'react';
import type { RoundStatus } from '../types/quiz';

export function useSyncedTimer(
  roundStatus: RoundStatus | undefined,
  roundEndsAt: number | null | undefined,
  serverNow: number | undefined,
  roundDurationMs = 15000,
  pausedRemainingMs?: number | null
) {
  const [clockOffset, setClockOffset] = useState(0);
  const [remainingMs, setRemainingMs] = useState(roundDurationMs);

  useEffect(() => {
    if (typeof serverNow === 'number') {
      setClockOffset(serverNow - Date.now());
    }
  }, [serverNow]);

  useEffect(() => {
    if (roundStatus === 'paused') {
      setRemainingMs(
        typeof pausedRemainingMs === 'number' ? Math.max(0, pausedRemainingMs) : roundDurationMs
      );
      return;
    }

    if (roundStatus !== 'active' || !roundEndsAt) {
      setRemainingMs(roundStatus === 'ended' ? 0 : roundDurationMs);
      return;
    }

    const tick = () => {
      const estimatedServerNow = Date.now() + clockOffset;
      const left = Math.max(0, roundEndsAt - estimatedServerNow);
      setRemainingMs(left);
    };

    tick();
    const interval = setInterval(tick, 50);
    return () => clearInterval(interval);
  }, [roundStatus, roundEndsAt, clockOffset, roundDurationMs, pausedRemainingMs]);

  const progressPct = Math.min(100, Math.max(0, (remainingMs / roundDurationMs) * 100));
  const secondsLabel = (remainingMs / 1000).toFixed(1);

  return {
    remainingMs,
    progressPct,
    secondsLabel,
  };
}
