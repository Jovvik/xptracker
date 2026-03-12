export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const STEAM_STALE_MS = 24 * HOUR_MS;
export const GC_STALE_MS = HOUR_MS;
export const CSSTATS_STALE_MS = HOUR_MS;

const RESET_DAY_UTC = 3;
const RESET_HOUR_UTC = 1;

export function getCurrentResetTimestamp(nowMs = Date.now()): number {
  // Weekly XP reset happens every Wednesday at 01:00 UTC.
  const now = new Date(nowMs);
  const todayStartUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let resetTimestamp =
    todayStartUtc -
    ((now.getUTCDay() - RESET_DAY_UTC + 7) % 7) * DAY_MS +
    RESET_HOUR_UTC * HOUR_MS;

  if (nowMs < resetTimestamp) {
    resetTimestamp -= 7 * DAY_MS;
  }

  return resetTimestamp;
}

export function getNextResetTimestamp(nowMs = Date.now()): number {
  return getCurrentResetTimestamp(nowMs) + 7 * DAY_MS;
}
