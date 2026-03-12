import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export interface SteamCacheRecord {
  steamid64: string;
  name: string;
  avatarUrl: string;
  fetchedAt: number;
}

export interface GcCacheRecord {
  steamid64: string;
  playerLevel: number;
  playerCurXp: number;
  totalXp: number;
  weekStartTotalXp: number | null;
  weekMinObservedTotalXp: number;
  weekPeriodStart: number;
  fetchedAt: number;
}

export interface PremierCacheRecord {
  steamid64: string;
  season: number;
  premierWins: number | null;
  premierRating: number | null;
  fetchedAt: number;
}

export interface MissionXpRecord {
  steamid64: string;
  missionXp: number;
  weekPeriodStart: number;
  updatedAt: number;
}

export class TrackerRepository {
  private readonly database: Database;

  constructor(databasePath: string) {
    mkdirSync(dirname(databasePath), { recursive: true });
    this.database = new Database(databasePath, { create: true });
    this.database.exec("PRAGMA journal_mode = WAL;");
    this.migrate();
  }

  getSyncList(syncKey: string): string[] {
    const row = this.database
      .query("SELECT accounts_json FROM sync_lists WHERE sync_key = ?")
      .get(syncKey) as { accounts_json: string } | null;

    if (!row) {
      return [];
    }

    try {
      const parsed = JSON.parse(row.accounts_json);
      if (!Array.isArray(parsed)) {
        return [];
      }

      return parsed
        .map((value) => String(value).trim())
        .filter((value) => value.length > 0);
    } catch {
      return [];
    }
  }

  saveSyncList(syncKey: string, accounts: string[]): void {
    const now = Date.now();
    this.database
      .query(
        `INSERT INTO sync_lists (sync_key, accounts_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(sync_key) DO UPDATE
         SET accounts_json = excluded.accounts_json,
             updated_at = excluded.updated_at`,
      )
      .run(syncKey, JSON.stringify(accounts), now);

    this.touchKnownAccounts(accounts);
  }

  getSteamProfile(steamid64: string): SteamCacheRecord | null {
    const row = this.database
      .query(
        `SELECT steamid64,
                name,
                avatar_url AS avatarUrl,
                fetched_at AS fetchedAt
         FROM steam_profiles
         WHERE steamid64 = ?`,
      )
      .get(steamid64) as SteamCacheRecord | null;

    return row ?? null;
  }

  upsertSteamProfile(profile: SteamCacheRecord): void {
    this.database
      .query(
        `INSERT INTO steam_profiles (steamid64, name, avatar_url, fetched_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(steamid64) DO UPDATE
         SET name = excluded.name,
             avatar_url = excluded.avatar_url,
             fetched_at = excluded.fetched_at`,
      )
      .run(profile.steamid64, profile.name, profile.avatarUrl, profile.fetchedAt);

    this.touchKnownAccount(profile.steamid64);
  }

  getGcProfile(steamid64: string): GcCacheRecord | null {
    const row = this.database
      .query(
        `SELECT steamid64,
                player_level AS playerLevel,
                player_cur_xp AS playerCurXp,
                total_xp AS totalXp,
                week_start_total_xp AS weekStartTotalXp,
                week_min_observed_total_xp AS weekMinObservedTotalXp,
                week_period_start AS weekPeriodStart,
                fetched_at AS fetchedAt
         FROM gc_profiles
         WHERE steamid64 = ?`,
      )
      .get(steamid64) as GcCacheRecord | null;

    return row ?? null;
  }

  upsertGcProfile(profile: GcCacheRecord): void {
    this.database
      .query(
        `INSERT INTO gc_profiles (
            steamid64,
            player_level,
            player_cur_xp,
            total_xp,
            week_start_total_xp,
            week_min_observed_total_xp,
            week_period_start,
            fetched_at
          )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(steamid64) DO UPDATE
         SET player_level = excluded.player_level,
             player_cur_xp = excluded.player_cur_xp,
             total_xp = excluded.total_xp,
             week_start_total_xp = excluded.week_start_total_xp,
             week_min_observed_total_xp = excluded.week_min_observed_total_xp,
             week_period_start = excluded.week_period_start,
             fetched_at = excluded.fetched_at`,
      )
      .run(
        profile.steamid64,
        profile.playerLevel,
        profile.playerCurXp,
        profile.totalXp,
        profile.weekStartTotalXp,
        profile.weekMinObservedTotalXp,
        profile.weekPeriodStart,
        profile.fetchedAt,
      );

    this.touchKnownAccount(profile.steamid64);
  }

  getPremierProfile(steamid64: string, season: number): PremierCacheRecord | null {
    const row = this.database
      .query(
        `SELECT steamid64,
                season,
                premier_wins AS premierWins,
                premier_rating AS premierRating,
                fetched_at AS fetchedAt
         FROM premier_profiles
         WHERE steamid64 = ? AND season = ?`,
      )
      .get(steamid64, season) as PremierCacheRecord | null;

    return row ?? null;
  }

  upsertPremierProfile(profile: PremierCacheRecord): void {
    this.database
      .query(
        `INSERT INTO premier_profiles (
            steamid64,
            season,
            premier_wins,
            premier_rating,
            fetched_at
          )
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(steamid64, season) DO UPDATE
         SET premier_wins = excluded.premier_wins,
             premier_rating = excluded.premier_rating,
             fetched_at = excluded.fetched_at`,
      )
      .run(
        profile.steamid64,
        profile.season,
        profile.premierWins,
        profile.premierRating,
        profile.fetchedAt,
      );

    this.touchKnownAccount(profile.steamid64);
  }

  getMissionXp(steamid64: string, weekPeriodStart: number): MissionXpRecord {
    const row = this.database
      .query(
        `SELECT steamid64,
                mission_xp AS missionXp,
                week_period_start AS weekPeriodStart,
                updated_at AS updatedAt
         FROM mission_xp
         WHERE steamid64 = ?`,
      )
      .get(steamid64) as MissionXpRecord | null;

    if (!row || row.weekPeriodStart !== weekPeriodStart) {
      return {
        steamid64,
        missionXp: 0,
        weekPeriodStart,
        updatedAt: 0,
      };
    }

    return row;
  }

  upsertMissionXp(record: MissionXpRecord): void {
    this.database
      .query(
        `INSERT INTO mission_xp (
            steamid64,
            mission_xp,
            week_period_start,
            updated_at
          )
         VALUES (?, ?, ?, ?)
         ON CONFLICT(steamid64) DO UPDATE
         SET mission_xp = excluded.mission_xp,
             week_period_start = excluded.week_period_start,
             updated_at = excluded.updated_at`,
      )
      .run(record.steamid64, record.missionXp, record.weekPeriodStart, record.updatedAt);

    this.touchKnownAccount(record.steamid64);
  }

  touchKnownAccount(steamid64: string): void {
    this.database
      .query(
        `INSERT INTO known_accounts (steamid64, last_seen_at)
         VALUES (?, ?)
         ON CONFLICT(steamid64) DO UPDATE
         SET last_seen_at = excluded.last_seen_at`,
      )
      .run(steamid64, Date.now());
  }

  touchKnownAccounts(steamids: string[]): void {
    if (steamids.length === 0) {
      return;
    }

    const now = Date.now();
    const statement = this.database.query(
      `INSERT INTO known_accounts (steamid64, last_seen_at)
       VALUES (?, ?)
       ON CONFLICT(steamid64) DO UPDATE
       SET last_seen_at = excluded.last_seen_at`,
    );

    for (const steamid64 of steamids) {
      statement.run(steamid64, now);
    }
  }

  getKnownSteamIds(): string[] {
    const rows = this.database
      .query("SELECT steamid64 FROM known_accounts ORDER BY last_seen_at DESC")
      .all() as { steamid64: string }[];

    return rows.map((row) => row.steamid64);
  }

  private migrate(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS sync_lists (
        sync_key TEXT PRIMARY KEY,
        accounts_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS known_accounts (
        steamid64 TEXT PRIMARY KEY,
        last_seen_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS steam_profiles (
        steamid64 TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        avatar_url TEXT NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS gc_profiles (
        steamid64 TEXT PRIMARY KEY,
        player_level INTEGER NOT NULL,
        player_cur_xp INTEGER NOT NULL,
        total_xp INTEGER NOT NULL,
        week_start_total_xp INTEGER,
        week_min_observed_total_xp INTEGER NOT NULL,
        week_period_start INTEGER NOT NULL,
        fetched_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS premier_profiles (
        steamid64 TEXT NOT NULL,
        season INTEGER NOT NULL,
        premier_wins INTEGER,
        premier_rating INTEGER,
        fetched_at INTEGER NOT NULL,
        PRIMARY KEY (steamid64, season)
      );

      CREATE TABLE IF NOT EXISTS mission_xp (
        steamid64 TEXT PRIMARY KEY,
        mission_xp INTEGER NOT NULL,
        week_period_start INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    let gcTableInfo = this.database
      .query("PRAGMA table_info('gc_profiles')")
      .all() as { name: string; notnull: number }[];

    const weekStartColumn = gcTableInfo.find((column) => column.name === "week_start_total_xp");
    if (weekStartColumn?.notnull === 1) {
      this.database.exec(`
        ALTER TABLE gc_profiles RENAME TO gc_profiles_legacy;

        CREATE TABLE gc_profiles (
          steamid64 TEXT PRIMARY KEY,
          player_level INTEGER NOT NULL,
          player_cur_xp INTEGER NOT NULL,
          total_xp INTEGER NOT NULL,
          week_start_total_xp INTEGER,
          week_min_observed_total_xp INTEGER NOT NULL,
          week_period_start INTEGER NOT NULL,
          fetched_at INTEGER NOT NULL
        );

        INSERT INTO gc_profiles (
          steamid64,
          player_level,
          player_cur_xp,
          total_xp,
          week_start_total_xp,
          week_min_observed_total_xp,
          week_period_start,
          fetched_at
        )
        SELECT
          steamid64,
          player_level,
          player_cur_xp,
          total_xp,
          NULL,
          total_xp,
          week_period_start,
          fetched_at
        FROM gc_profiles_legacy;

        DROP TABLE gc_profiles_legacy;
      `);

      gcTableInfo = this.database
        .query("PRAGMA table_info('gc_profiles')")
        .all() as { name: string; notnull: number }[];
    }

    const hasWeekMinObservedColumn = gcTableInfo.some(
      (column) => column.name === "week_min_observed_total_xp",
    );
    if (!hasWeekMinObservedColumn) {
      this.database.exec(`
        ALTER TABLE gc_profiles ADD COLUMN week_min_observed_total_xp INTEGER;

        UPDATE gc_profiles
        SET week_min_observed_total_xp = COALESCE(week_start_total_xp, total_xp)
        WHERE week_min_observed_total_xp IS NULL;
      `);
    }
  }
}
