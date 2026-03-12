export const PREMIER_SEASON = 4;
export interface AccountRow {
  steamid64: string;
  name: string;
  avatarUrl: string;
  playerLevel: number;
  playerCurXp: number;
  totalXp: number;
  weekStartTotalXp: number | null;
  weekGainedXp: number;
  weekGainedXpIsLowerBound: boolean;
  missionXp: number;
  xpBonusState: XpBonusState;
  hasDrop: boolean | null;
  premierWins: number | null;
  premierRating: number | null;
  steamFetchedAt: number;
  gcFetchedAt: number;
}

export interface AccountsDataResponse {
  accounts: AccountRow[];
}

export interface ResolveAccountResponse {
  steamid64: string;
  account: AccountRow;
}

export interface UpdateMissionXpResponse {
  account: AccountRow;
}

export interface RefreshAccountResponse {
  account: AccountRow;
}

export interface SyncListResponse {
  accounts: string[];
}

export interface ApiErrorPayload {
  error: string;
}

export const XP_PER_LEVEL = 5000;
export type XpBonusState = "4x" | "2x" | "1x" | "overload";

export function dedupeSteamIds(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const steamid64 = String(value).trim();
    if (!steamid64 || seen.has(steamid64)) {
      continue;
    }
    seen.add(steamid64);
    result.push(steamid64);
  }

  return result;
}

export function redactKey(key: string): string {
  const cleanKey = key.trim();
  if (!cleanKey) {
    return "";
  }

  if (cleanKey.length <= 4) {
    return "*".repeat(cleanKey.length);
  }

  if (cleanKey.length <= 8) {
    return `${cleanKey.slice(0, 2)}${"*".repeat(cleanKey.length - 4)}${cleanKey.slice(-2)}`;
  }

  return `${cleanKey.slice(0, 4)}${"*".repeat(Math.min(8, cleanKey.length - 8))}${cleanKey.slice(-4)}`;
}

export function getLevelFromTotalXp(totalXp: number): number {
  return Math.floor(totalXp / XP_PER_LEVEL);
}

export function hasLevelGain(startTotalXp: number, endTotalXp: number): boolean {
  return getLevelFromTotalXp(endTotalXp) > getLevelFromTotalXp(startTotalXp);
}

export function getXpBonusState(weekGainedXp: number): XpBonusState {
  if (weekGainedXp < 4500) {
    return "4x";
  }

  if (weekGainedXp < 7500) {
    return "2x";
  }

  if (weekGainedXp < 11167) {
    return "1x";
  }

  return "overload";
}

export function getBonusEligibleXp(weekGainedXp: number, missionXp: number): number {
  return Math.max(0, weekGainedXp - missionXp);
}

export function getWeeklyDropStatus(options: {
  weekStartTotalXp: number | null;
  weekMinObservedTotalXp: number;
  totalXp: number;
}): boolean | null {
  const observedWeekStartTotalXp = options.weekStartTotalXp ?? options.weekMinObservedTotalXp;
  const hasObservedLevelGain = hasLevelGain(observedWeekStartTotalXp, options.totalXp);

  if (options.weekStartTotalXp === null) {
    return hasObservedLevelGain ? true : null;
  }

  return hasObservedLevelGain;
}

export function splitTotalXp(totalXp: number): { level: number; xp: number } {
  return {
    level: getLevelFromTotalXp(totalXp),
    xp: totalXp % XP_PER_LEVEL,
  };
}
