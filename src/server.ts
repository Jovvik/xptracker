import { join } from "node:path";
import { buildAssets } from "./lib/assets.ts";
import {
  fetchGcProfile,
  fetchPremierProfile,
  fetchSteamProfile,
  resolveVanityIdentifier,
} from "./lib/csst.ts";
import {
  type GcCacheRecord,
  type PremierCacheRecord,
  TrackerRepository,
  type SteamCacheRecord,
} from "./lib/db.ts";
import {
  CSSTATS_STALE_MS,
  GC_STALE_MS,
  HOUR_MS,
  STEAM_STALE_MS,
  getCurrentResetTimestamp,
  getNextResetTimestamp,
} from "./lib/reset.ts";
import {
  PREMIER_SEASON,
  getBonusEligibleXp,
  dedupeSteamIds,
  getWeeklyDropStatus,
  getXpBonusState,
  type AccountRow,
} from "./lib/shared.ts";

const repository = new TrackerRepository("data/xptracker.sqlite");

await buildAssets({ minify: Bun.env.NODE_ENV === "production" });

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, { status });
}

function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return jsonResponse({ error: error.message }, error.status);
  }

  const message = error instanceof Error ? error.message : "Unexpected server error.";
  return jsonResponse({ error: message }, 500);
}

async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, "Invalid JSON body.");
  }
}

function normalizeIdentifier(value: unknown): string {
  const identifier = String(value ?? "").trim();
  if (!identifier) {
    throw new HttpError(400, "Account input is required.");
  }

  if (identifier.length > 128) {
    throw new HttpError(400, "Account input is too long.");
  }

  return identifier;
}

function normalizeSyncKey(value: unknown): string {
  const syncKey = String(value ?? "").trim();
  if (!syncKey) {
    throw new HttpError(400, "Sync key is required.");
  }

  if (syncKey.length > 128) {
    throw new HttpError(400, "Sync key is too long.");
  }

  return syncKey;
}

function normalizeSteamId(value: unknown): string {
  const steamid64 = String(value ?? "").trim();
  if (!/^\d{5,20}$/.test(steamid64)) {
    throw new HttpError(400, "A valid SteamID64 is required.");
  }

  return steamid64;
}

function normalizeSteamIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, "Accounts must be an array.");
  }

  const accountIds = dedupeSteamIds(
    value
      .map((entry) => String(entry ?? "").trim())
      .filter((entry) => /^\d{5,20}$/.test(entry)),
  );

  if (accountIds.length > 250) {
    throw new HttpError(400, "Too many accounts.");
  }

  return accountIds;
}

function normalizeMissionXp(value: unknown): number {
  const missionXp = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isInteger(missionXp) || missionXp < 0) {
    throw new HttpError(400, "Mission XP must be a non-negative whole number.");
  }

  if (missionXp > 100_000) {
    throw new HttpError(400, "Mission XP is too large.");
  }

  return missionXp;
}

async function ensureSteamProfileFresh(
  steamid64: string,
  options: { force?: boolean } = {},
): Promise<SteamCacheRecord> {
  repository.touchKnownAccount(steamid64);

  const cachedProfile = repository.getSteamProfile(steamid64);
  if (!options.force && cachedProfile && Date.now() - cachedProfile.fetchedAt < STEAM_STALE_MS) {
    return cachedProfile;
  }

  try {
    const freshProfile = await fetchSteamProfile(steamid64);
    repository.upsertSteamProfile(freshProfile);
    return freshProfile;
  } catch (error) {
    if (cachedProfile) {
      console.error(`Steam refresh failed for ${steamid64}, falling back to cache.`, error);
      return cachedProfile;
    }

    throw error;
  }
}

async function ensureGcProfileFresh(
  steamid64: string,
  options: { captureWeekStart?: boolean; force?: boolean } = {},
): Promise<GcCacheRecord> {
  repository.touchKnownAccount(steamid64);

  const now = Date.now();
  const currentResetTimestamp = getCurrentResetTimestamp(now);
  const cachedProfile = repository.getGcProfile(steamid64);
  const needsWeeklyReset = !cachedProfile || cachedProfile.weekPeriodStart < currentResetTimestamp;
  const isStale = !cachedProfile || options.force || now - cachedProfile.fetchedAt >= GC_STALE_MS;

  if (!needsWeeklyReset && !isStale) {
    return cachedProfile;
  }

  try {
    const freshProfile = await fetchGcProfile(steamid64);
    const captureWeekStart = options.captureWeekStart ?? false;
    const nextWeekMinObservedTotalXp = needsWeeklyReset
      ? freshProfile.totalXp
      : Math.min(cachedProfile!.weekMinObservedTotalXp, freshProfile.totalXp);
    const nextProfile: GcCacheRecord = {
      steamid64,
      playerLevel: freshProfile.playerLevel,
      playerCurXp: freshProfile.playerCurXp,
      totalXp: freshProfile.totalXp,
      weekStartTotalXp: needsWeeklyReset
        ? captureWeekStart
          ? freshProfile.totalXp
          : null
        : cachedProfile!.weekStartTotalXp,
      weekMinObservedTotalXp: nextWeekMinObservedTotalXp,
      weekPeriodStart: currentResetTimestamp,
      fetchedAt: freshProfile.fetchedAt,
    };

    repository.upsertGcProfile(nextProfile);
    return nextProfile;
  } catch (error) {
    if (cachedProfile) {
      console.error(`GC refresh failed for ${steamid64}, falling back to cache.`, error);
      return cachedProfile;
    }

    throw error;
  }
}

async function ensurePremierProfileFresh(
  steamid64: string,
  options: { force?: boolean } = {},
): Promise<PremierCacheRecord | null> {
  repository.touchKnownAccount(steamid64);

  const cachedProfile = repository.getPremierProfile(steamid64, PREMIER_SEASON);
  if (!options.force && cachedProfile && Date.now() - cachedProfile.fetchedAt < CSSTATS_STALE_MS) {
    return cachedProfile;
  }

  try {
    const freshProfile = await fetchPremierProfile(steamid64, PREMIER_SEASON);
    repository.upsertPremierProfile(freshProfile);
    return freshProfile;
  } catch (error) {
    if (cachedProfile) {
      console.error(`Premier refresh failed for ${steamid64}, falling back to cache.`, error);
      return cachedProfile;
    }

    console.error(`Premier refresh failed for ${steamid64}.`, error);
    return null;
  }
}

async function buildAccountRow(
  steamid64: string,
  options: { forceRefresh?: boolean; captureWeekStart?: boolean } = {},
): Promise<AccountRow> {
  const [steamProfile, gcProfile, premierProfile] = await Promise.all([
    ensureSteamProfileFresh(steamid64, { force: options.forceRefresh }),
    ensureGcProfileFresh(steamid64, {
      captureWeekStart: options.captureWeekStart ?? false,
      force: options.forceRefresh,
    }),
    ensurePremierProfileFresh(steamid64, { force: options.forceRefresh }),
  ]);

  const missionXp = repository.getMissionXp(steamid64, gcProfile.weekPeriodStart).missionXp;
  const weekGainedXp =
    gcProfile.weekStartTotalXp === null
      ? Math.max(0, gcProfile.totalXp - gcProfile.weekMinObservedTotalXp)
      : Math.max(0, gcProfile.totalXp - gcProfile.weekStartTotalXp);
  const weekGainedXpIsLowerBound = gcProfile.weekStartTotalXp === null;

  return {
    steamid64,
    name: steamProfile.name,
    avatarUrl: steamProfile.avatarUrl,
    playerLevel: gcProfile.playerLevel,
    playerCurXp: gcProfile.playerCurXp,
    totalXp: gcProfile.totalXp,
    weekStartTotalXp: gcProfile.weekStartTotalXp,
    weekGainedXp,
    weekGainedXpIsLowerBound,
    missionXp,
    xpBonusState: getXpBonusState(getBonusEligibleXp(weekGainedXp, missionXp)),
    hasDrop: getWeeklyDropStatus({
      weekStartTotalXp: gcProfile.weekStartTotalXp,
      weekMinObservedTotalXp: gcProfile.weekMinObservedTotalXp,
      totalXp: gcProfile.totalXp,
    }),
    premierWins: premierProfile?.premierWins ?? null,
    premierRating: premierProfile?.premierRating ?? null,
    steamFetchedAt: steamProfile.fetchedAt,
    gcFetchedAt: gcProfile.fetchedAt,
  };
}

async function refreshKnownAccounts(reason: string): Promise<void> {
  const steamIds = repository.getKnownSteamIds();
  if (steamIds.length === 0) {
    return;
  }

  console.log(`[refresh:${reason}] scanning ${steamIds.length} known account(s)`);

  for (const steamid64 of steamIds) {
    try {
      await Promise.all([
        ensureSteamProfileFresh(steamid64),
        ensureGcProfileFresh(steamid64, { captureWeekStart: reason === "weekly-reset" }),
        ensurePremierProfileFresh(steamid64),
      ]);
    } catch (error) {
      console.error(`Refresh failed for ${steamid64}.`, error);
    }
  }
}

function scheduleWeeklyRefresh(): void {
  const delay = Math.max(1_000, getNextResetTimestamp(Date.now()) - Date.now() + 1_000);
  const timer = setTimeout(async () => {
    try {
      await refreshKnownAccounts("weekly-reset");
    } finally {
      scheduleWeeklyRefresh();
    }
  }, delay);

  timer.unref?.();
}

async function handleApiRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);

  try {
    if (request.method === "POST" && url.pathname === "/api/accounts/resolve") {
      const body = await readJson<{ identifier?: unknown }>(request);
      const identifier = normalizeIdentifier(body.identifier);
      const steamid64 = await resolveVanityIdentifier(identifier);
      const account = await buildAccountRow(steamid64);
      return jsonResponse({ steamid64, account });
    }

    if (request.method === "POST" && url.pathname === "/api/accounts/data") {
      const body = await readJson<{ accounts?: unknown }>(request);
      const steamIds = normalizeSteamIds(body.accounts);
      const accounts = await Promise.all(steamIds.map((steamid64) => buildAccountRow(steamid64)));
      return jsonResponse({ accounts });
    }

    if (request.method === "POST" && url.pathname === "/api/accounts/refresh") {
      const body = await readJson<{ steamid64?: unknown }>(request);
      const steamid64 = normalizeSteamId(body.steamid64);
      return jsonResponse({ account: await buildAccountRow(steamid64, { forceRefresh: true }) });
    }

    if (request.method === "POST" && url.pathname === "/api/accounts/mission-xp") {
      const body = await readJson<{ steamid64?: unknown; missionXp?: unknown }>(request);
      const steamid64 = normalizeSteamId(body.steamid64);
      const missionXp = normalizeMissionXp(body.missionXp);
      repository.upsertMissionXp({
        steamid64,
        missionXp,
        weekPeriodStart: getCurrentResetTimestamp(Date.now()),
        updatedAt: Date.now(),
      });

      return jsonResponse({ account: await buildAccountRow(steamid64) });
    }

    if (request.method === "POST" && url.pathname === "/api/sync/load") {
      const body = await readJson<{ key?: unknown }>(request);
      const syncKey = normalizeSyncKey(body.key);
      return jsonResponse({ accounts: repository.getSyncList(syncKey) });
    }

    if (request.method === "POST" && url.pathname === "/api/sync/save") {
      const body = await readJson<{ key?: unknown; accounts?: unknown }>(request);
      const syncKey = normalizeSyncKey(body.key);
      const accounts = normalizeSteamIds(body.accounts);
      repository.saveSyncList(syncKey, accounts);
      return jsonResponse({ accounts });
    }
  } catch (error) {
    return errorResponse(error);
  }

  return jsonResponse({ error: "Not found." }, 404);
}

async function serveStaticAsset(pathname: string): Promise<Response> {
  const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (relativePath.includes("..")) {
    return new Response("Not found.", { status: 404 });
  }

  const assetFile = Bun.file(join(process.cwd(), "public", relativePath));
  if (await assetFile.exists()) {
    return new Response(assetFile);
  }

  if (relativePath.includes(".")) {
    return new Response("Not found.", { status: 404 });
  }

  const fallback = Bun.file(join(process.cwd(), "public", "index.html"));
  return new Response(fallback, {
    headers: {
      "content-type": "text/html; charset=utf-8",
    },
  });
}

const hourlyRefreshTimer = setInterval(() => {
  void refreshKnownAccounts("hourly");
}, HOUR_MS);

hourlyRefreshTimer.unref?.();
scheduleWeeklyRefresh();
void refreshKnownAccounts("startup");

const port = Number(Bun.env.PORT ?? "3000");

const server = Bun.serve({
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return handleApiRequest(request);
    }

    return serveStaticAsset(url.pathname);
  },
});

console.log(`CS2 XP tracker listening on http://localhost:${server.port}`);
