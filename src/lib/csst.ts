import type { PremierCacheRecord, SteamCacheRecord } from "./db.ts";
import { XP_PER_LEVEL } from "./shared.ts";

const API_BASE = Bun.env.CSST_API_BASE ?? "https://api.csst.at";
const API_TOKEN_ENV_NAME = "CSST_API_BEARER_TOKEN";

export interface FetchedGcProfile {
  playerLevel: number;
  playerCurXp: number;
  totalXp: number;
  fetchedAt: number;
}

interface SteamApiResponse {
  avatar_url?: unknown;
  nickname?: unknown;
}

interface GcApiResponse {
  player_cur_xp?: unknown;
  player_level?: unknown;
}

interface CsstatsggApiResponse {
  ranks?: unknown;
}

export async function resolveVanityIdentifier(identifier: string): Promise<string> {
  const payload = await fetchText(`/${encodeURIComponent(identifier)}/vanity`);
  const steamid64 = normalizeSteamIdText(payload);
  if (!steamid64) {
    throw new Error("Unexpected vanity response.");
  }

  return steamid64;
}

export async function fetchSteamProfile(steamid64: string): Promise<SteamCacheRecord> {
  const searchParams = new URLSearchParams({
    skip_friends: "true",
    skip_level: "true",
    skip_owned_games: "true",
    skip_recently_played_games: "true",
    skip_stats_for_game: "true",
  });

  const payload = (await fetchJson(
    `/${encodeURIComponent(steamid64)}/steam?${searchParams.toString()}`,
  )) as SteamApiResponse;

  if (typeof payload.nickname !== "string" || typeof payload.avatar_url !== "string") {
    throw new Error("Unexpected steam profile response.");
  }

  return {
    // Keep the request path value as the canonical SteamID64 string so it never
    // passes through a JS number parser.
    steamid64,
    name: payload.nickname,
    avatarUrl: payload.avatar_url,
    fetchedAt: Date.now(),
  };
}

export async function fetchGcProfile(steamid64: string): Promise<FetchedGcProfile> {
  const payload = (await fetchJson(
    `/${encodeURIComponent(steamid64)}/game-coordinator`,
  )) as GcApiResponse;

  if (typeof payload.player_level !== "number" || typeof payload.player_cur_xp !== "number") {
    throw new Error("Unexpected game coordinator response.");
  }

  return {
    playerLevel: payload.player_level,
    playerCurXp: payload.player_cur_xp,
    totalXp: payload.player_level * XP_PER_LEVEL + payload.player_cur_xp,
    fetchedAt: Date.now(),
  };
}

export async function fetchPremierProfile(
  steamid64: string,
  season: number,
): Promise<PremierCacheRecord> {
  const payload = (await fetchJson(`/${encodeURIComponent(steamid64)}/csstatsgg`)) as CsstatsggApiResponse;
  if (!Array.isArray(payload.ranks)) {
    throw new Error("Unexpected csstatsgg response.");
  }

  const premierRank = payload.ranks.find((rankInfo) => isPremierSeasonRank(rankInfo, season));

  return {
    steamid64,
    season,
    premierWins: premierRank ? normalizeNullableNumber(premierRank.wins) : null,
    premierRating: premierRank ? normalizeNullableNumber(premierRank.rank) : null,
    fetchedAt: Date.now(),
  };
}

async function fetchJson(pathname: string): Promise<unknown> {
  const response = await fetchResponse(pathname);
  return response.json();
}

async function fetchText(pathname: string): Promise<string> {
  const response = await fetchResponse(pathname);
  return response.text();
}

async function fetchResponse(pathname: string): Promise<Response> {
  const apiToken = Bun.env[API_TOKEN_ENV_NAME]?.trim();
  if (!apiToken) {
    throw new Error(`Missing ${API_TOKEN_ENV_NAME} in the environment.`);
  }

  const response = await fetch(`${API_BASE}${pathname}`, {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${apiToken}`,
    },
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(
      `api.csst.at returned ${response.status}${errorBody ? `: ${errorBody.slice(0, 200)}` : ""}`,
    );
  }

  return response;
}

function normalizeSteamIdText(value: string): string | null {
  const trimmed = value.trim();
  if (/^\d{5,20}$/.test(trimmed)) {
    return trimmed;
  }

  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string" && /^\d{5,20}$/.test(parsed)) {
        return parsed;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function isPremierSeasonRank(
  value: unknown,
  season: number,
): value is { rank?: unknown; wins?: unknown; mode: { type: "Premier"; season: number } } {
  if (!value || typeof value !== "object") {
    return false;
  }

  const mode = (value as { mode?: unknown }).mode;
  if (!mode || typeof mode !== "object") {
    return false;
  }

  return (
    (mode as { type?: unknown }).type === "Premier" &&
    (mode as { season?: unknown }).season === season
  );
}

function normalizeNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
