import {
  dedupeSteamIds,
  redactKey,
  splitTotalXp,
  type AccountRow,
  type AccountsDataResponse,
  type ApiErrorPayload,
  type RefreshAccountResponse,
  type ResolveAccountResponse,
  type SyncListResponse,
  type UpdateMissionXpResponse,
} from "../lib/shared.ts";

const STORAGE_KEYS = {
  accounts: "cs2xptracker.accounts",
  syncKey: "cs2xptracker.syncKey",
} as const;

const numberFormatter = new Intl.NumberFormat();
const weeklyResetLabel = "Weekly reset: Wednesday 1:00 AM UTC";

interface AppState {
  accounts: string[];
  rows: AccountRow[];
  accountInput: string;
  syncKey: string;
  syncKeyInput: string;
  addingAccount: boolean;
  syncingKey: boolean;
  savingMissionXpAccountIds: Set<string>;
  refreshingAccountIds: Set<string>;
  loadingTable: boolean;
  error: string | null;
  status: string | null;
}

const state: AppState = {
  accounts: loadStoredAccounts(),
  rows: [],
  accountInput: "",
  syncKey: loadStoredSyncKey(),
  syncKeyInput: loadStoredSyncKey(),
  addingAccount: false,
  syncingKey: false,
  savingMissionXpAccountIds: new Set<string>(),
  refreshingAccountIds: new Set<string>(),
  loadingTable: false,
  error: null,
  status: null,
};

const app = document.querySelector<HTMLElement>("#app");

if (!app) {
  throw new Error("Missing app root.");
}

app.addEventListener("input", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) {
    return;
  }

  if (target.name === "account") {
    state.accountInput = target.value;
  }

  if (target.name === "syncKey") {
    state.syncKeyInput = target.value;
  }
});

app.addEventListener("submit", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLFormElement)) {
    return;
  }

  event.preventDefault();

  if (target.dataset.form === "add-account") {
    void addAccount();
  }

  if (target.dataset.form === "sync-key") {
    void applySyncKey();
  }
});

app.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) {
    return;
  }

  const removeButton = target.closest<HTMLButtonElement>(
    "[data-remove-account]",
  );
  if (removeButton?.dataset.removeAccount) {
    void removeAccount(removeButton.dataset.removeAccount);
    return;
  }

  const refreshButton = target.closest<HTMLButtonElement>(
    "[data-refresh-account]",
  );
  if (refreshButton?.dataset.refreshAccount) {
    void refreshAccount(refreshButton.dataset.refreshAccount);
  }
});

app.addEventListener("change", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.dataset.missionXp) {
    return;
  }

  void updateMissionXp(target.dataset.missionXp, target.value);
});

void initialize();

async function initialize(): Promise<void> {
  render();

  if (state.syncKey) {
    try {
      const remote = await loadSyncList(state.syncKey);
      if (state.accounts.length === 0 && remote.accounts.length > 0) {
        state.accounts = dedupeSteamIds(remote.accounts);
        persistAccounts();
        state.status = `Restored ${state.accounts.length} account(s) from the server.`;
      }

      if (state.accounts.length > 0) {
        await saveSyncList(state.syncKey);
      }
    } catch (error) {
      state.error = `Couldn't restore the synced list: ${getErrorMessage(error)}`;
    }
  }

  if (state.accounts.length > 0) {
    await refreshRows();
  } else {
    render();
  }
}

async function addAccount(): Promise<void> {
  const identifier = state.accountInput.trim();
  if (!identifier || state.addingAccount) {
    return;
  }

  state.addingAccount = true;
  state.error = null;
  render();

  try {
    const response = await api<ResolveAccountResponse>(
      "/api/accounts/resolve",
      {
        method: "POST",
        body: JSON.stringify({ identifier }),
      },
    );

    const alreadyTracked = state.accounts.includes(response.steamid64);
    if (!alreadyTracked) {
      state.accounts = [response.steamid64, ...state.accounts];
      persistAccounts();
    }

    state.accountInput = "";
    state.status = alreadyTracked
      ? `${response.account.name} was already tracked. Data has been refreshed.`
      : `${response.account.name} added to the tracker.`;

    if (state.syncKey) {
      await saveSyncList(state.syncKey);
    }

    await refreshRows();
  } catch (error) {
    state.error = `Couldn't add that account: ${getErrorMessage(error)}`;
  } finally {
    state.addingAccount = false;
    render();
  }
}

async function applySyncKey(): Promise<void> {
  if (state.syncingKey) {
    return;
  }

  const nextKey = state.syncKeyInput.trim();

  state.syncingKey = true;
  state.error = null;
  render();

  try {
    if (!nextKey) {
      state.syncKey = "";
      state.syncKeyInput = "";
      persistSyncKey("");
      state.status =
        "Sync key cleared. The account list is now stored only in localStorage.";
      render();
      return;
    }

    const remote = await loadSyncList(nextKey);
    if (state.accounts.length === 0 && remote.accounts.length > 0) {
      state.accounts = dedupeSteamIds(remote.accounts);
      persistAccounts();
      state.status = `Restored ${state.accounts.length} account(s) from the server.`;
    }

    await saveSyncList(nextKey);
    state.syncKey = nextKey;
    state.syncKeyInput = nextKey;
    persistSyncKey(nextKey);

    if (!state.status) {
      state.status =
        state.accounts.length > 0
          ? "Sync key saved. Current accounts are now backed up on the server."
          : "Sync key saved. Add accounts and they will be backed up on the server.";
    }

    if (state.accounts.length > 0) {
      await refreshRows();
    }
  } catch (error) {
    state.error = `Couldn't apply that sync key: ${getErrorMessage(error)}`;
  } finally {
    state.syncingKey = false;
    render();
  }
}

async function removeAccount(steamid64: string): Promise<void> {
  state.accounts = state.accounts.filter(
    (accountId) => accountId !== steamid64,
  );
  state.rows = state.rows.filter((row) => row.steamid64 !== steamid64);
  persistAccounts();

  try {
    if (state.syncKey) {
      await saveSyncList(state.syncKey);
    }

    state.status = "Account removed.";
  } catch (error) {
    state.error = `Removed locally, but couldn't update the server backup: ${getErrorMessage(error)}`;
  }

  if (state.accounts.length > 0) {
    await refreshRows();
  } else {
    render();
  }
}

async function refreshRows(): Promise<void> {
  if (state.accounts.length === 0) {
    state.rows = [];
    render();
    return;
  }

  state.loadingTable = true;
  render();

  try {
    const response = await api<AccountsDataResponse>("/api/accounts/data", {
      method: "POST",
      body: JSON.stringify({ accounts: state.accounts }),
    });

    state.rows = response.accounts;
  } catch (error) {
    state.error = `Couldn't load XP data: ${getErrorMessage(error)}`;
  } finally {
    state.loadingTable = false;
    render();
  }
}

async function updateMissionXp(
  steamid64: string,
  rawValue: string,
): Promise<void> {
  const missionXp = normalizeMissionXpInput(rawValue);
  if (missionXp === null || state.savingMissionXpAccountIds.has(steamid64)) {
    if (missionXp === null) {
      state.error = "Mission XP must be a non-negative whole number.";
      render();
    }
    return;
  }

  state.error = null;
  state.savingMissionXpAccountIds.add(steamid64);
  render();

  try {
    const response = await api<UpdateMissionXpResponse>(
      "/api/accounts/mission-xp",
      {
        method: "POST",
        body: JSON.stringify({ steamid64, missionXp }),
      },
    );

    upsertRow(response.account);
  } catch (error) {
    state.error = `Couldn't save mission XP: ${getErrorMessage(error)}`;
  } finally {
    state.savingMissionXpAccountIds.delete(steamid64);
    render();
  }
}

async function refreshAccount(steamid64: string): Promise<void> {
  if (state.refreshingAccountIds.has(steamid64)) {
    return;
  }

  state.error = null;
  state.refreshingAccountIds.add(steamid64);
  render();

  try {
    const response = await api<RefreshAccountResponse>(
      "/api/accounts/refresh",
      {
        method: "POST",
        body: JSON.stringify({ steamid64 }),
      },
    );

    upsertRow(response.account);
    state.status = `Refreshed ${response.account.name}.`;
  } catch (error) {
    state.error = `Couldn't refresh that account: ${getErrorMessage(error)}`;
  } finally {
    state.refreshingAccountIds.delete(steamid64);
    render();
  }
}

function render(): void {
  app.innerHTML = `
    <div class="mx-auto flex min-h-screen max-w-5xl flex-col gap-5 px-4 py-6 sm:px-6">
      <header>
        <h1 class="text-2xl font-semibold text-white">CS2 XP Tracker</h1>
        <p class="mt-1 text-sm text-slate-400">Weekly reset: Wed 1:00 AM UTC${state.syncKey ? ` &middot; Synced as <span class="font-mono text-slate-300">${escapeHtml(redactKey(state.syncKey))}</span>` : ""}</p>
      </header>

      ${renderAlerts()}

      <div class="grid gap-4 sm:grid-cols-2">
        <form data-form="add-account" class="rounded-lg border border-white/10 bg-white/5 p-4">
          <label class="block text-sm font-medium text-slate-200" for="account-input">Add account</label>
          <div class="mt-2 flex gap-2">
            <input
              id="account-input"
              name="account"
              type="text"
              value="${escapeHtml(state.accountInput)}"
              placeholder="Steam vanity or SteamID64"
              class="h-9 flex-1 rounded-md border border-white/10 bg-slate-900 px-3 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-sky-400/50 focus:ring-1 focus:ring-sky-400/30"
            />
            <button
              type="submit"
              ${state.addingAccount ? "disabled" : ""}
              class="h-9 rounded-md bg-sky-500 px-3 text-sm font-medium text-white transition hover:bg-sky-400 disabled:opacity-50"
            >
              ${state.addingAccount ? "Adding..." : "Add"}
            </button>
          </div>
        </form>

        <form data-form="sync-key" class="rounded-lg border border-white/10 bg-white/5 p-4">
          <label class="block text-sm font-medium text-slate-200" for="sync-key-input">Sync key</label>
          <div class="mt-2 flex gap-2">
            <input
              id="sync-key-input"
              name="syncKey"
              type="text"
              value="${escapeHtml(state.syncKeyInput)}"
              placeholder="${escapeHtml(state.syncKey ? redactKey(state.syncKey) : "optional backup key")}"
              class="h-9 flex-1 rounded-md border border-white/10 bg-slate-900 px-3 font-mono text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-sky-400/50 focus:ring-1 focus:ring-sky-400/30"
            />
            <button
              type="submit"
              ${state.syncingKey ? "disabled" : ""}
              class="h-9 rounded-md border border-white/10 bg-white/5 px-3 text-sm font-medium text-slate-200 transition hover:bg-white/10 disabled:opacity-50"
            >
              ${state.syncingKey ? "Saving..." : "Apply"}
            </button>
          </div>
        </form>
      </div>

      <section class="overflow-hidden rounded-lg border border-white/10 bg-white/[0.03]">
        <div class="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <h2 class="text-sm font-medium text-white">${state.accounts.length} account${state.accounts.length !== 1 ? "s" : ""}</h2>
        </div>
        ${renderTable()}
      </section>
    </div>
  `;
}

function renderAlerts(): string {
  const alerts: string[] = [];

  if (state.error) {
    alerts.push(`
      <div class="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
        ${escapeHtml(state.error)}
      </div>
    `);
  }

  if (state.status) {
    alerts.push(`
      <div class="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200">
        ${escapeHtml(state.status)}
      </div>
    `);
  }

  return alerts.join("");
}

function renderTable(): string {
  if (state.accounts.length === 0) {
    return `<p class="px-4 py-8 text-center text-sm text-slate-500">No accounts tracked yet.</p>`;
  }

  if (state.loadingTable && state.rows.length === 0) {
    return `<p class="px-4 py-8 text-center text-sm text-slate-400">Loading...</p>`;
  }

  const rows = state.accounts
    .map((steamid64) => state.rows.find((row) => row.steamid64 === steamid64))
    .filter((row): row is AccountRow => Boolean(row))
    .map((row) => renderRow(row))
    .join("");

  return `
    <div class="overflow-x-auto">
      <table class="min-w-full divide-y divide-white/8">
        <thead class="bg-white/5 text-left text-xs text-slate-400">
          <tr>
            <th class="px-4 py-2.5 font-medium">Account</th>
            <th class="px-4 py-2.5 font-medium">Mission XP</th>
            <th class="px-4 py-2.5 font-medium">Week Start</th>
            <th class="px-4 py-2.5 font-medium">Gained</th>
            <th class="px-4 py-2.5 font-medium">Bonus</th>
            <th class="px-4 py-2.5 font-medium">Drop</th>
            <th class="px-4 py-2.5 font-medium">Premier Wins</th>
            <th class="px-4 py-2.5 font-medium">Premier Rating</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-white/8">
          ${rows}
        </tbody>
      </table>
    </div>
  `;
}

function renderRow(row: AccountRow): string {
  const isRefreshing = state.refreshingAccountIds.has(row.steamid64);

  return `
    <tr class="align-top hover:bg-white/5">
      <td class="px-4 py-3">
        <div class="flex items-center gap-3">
          <img
            src="${escapeHtml(row.avatarUrl)}"
            alt=""
            class="h-8 w-8 rounded bg-slate-800"
          />
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="truncate text-sm font-medium text-white">${escapeHtml(row.name)}</span>
              <button
                type="button"
                data-refresh-account="${escapeHtml(row.steamid64)}"
                ${isRefreshing ? "disabled" : ""}
                aria-label="${isRefreshing ? "Refreshing account" : "Refresh account"}"
                title="${isRefreshing ? "Refreshing account" : "Refresh account"}"
                class="text-slate-500 transition hover:text-sky-400 disabled:cursor-wait disabled:opacity-50 disabled:hover:text-slate-500"
              >
                ${renderRefreshIcon(isRefreshing)}
              </button>
              <button
                type="button"
                data-remove-account="${escapeHtml(row.steamid64)}"
                class="text-slate-500 transition hover:text-red-400"
              >&times;</button>
            </div>
            <p class="text-xs text-slate-500">Lv ${numberFormatter.format(row.playerLevel)} &middot; ${formatNumber(row.playerCurXp)} XP</p>
          </div>
        </div>
      </td>
      <td class="px-4 py-3">
        ${renderMissionXpInput(row)}
      </td>
      <td class="px-4 py-3">
        ${renderWeekStartXp(row)}
      </td>
      <td class="px-4 py-3">
        ${renderWeekGainedXp(row)}
      </td>
      <td class="px-4 py-3">
        ${renderXpBonusState(row)}
      </td>
      <td class="px-4 py-3">
        ${renderDropStatus(row)}
      </td>
      <td class="px-4 py-3">
        ${renderPremierWins(row)}
      </td>
      <td class="px-4 py-3">
        ${renderPremierRating(row)}
      </td>
    </tr>
  `;
}

function renderRefreshIcon(isRefreshing: boolean): string {
  return `
    <span
      class="inline-flex h-3.5 w-3.5 origin-center items-center justify-center leading-none ${isRefreshing ? "animate-spin" : ""}"
    >
      ⟳
    </span>
  `;
}

async function loadSyncList(key: string): Promise<SyncListResponse> {
  return api<SyncListResponse>("/api/sync/load", {
    method: "POST",
    body: JSON.stringify({ key }),
  });
}

async function saveSyncList(key: string): Promise<SyncListResponse> {
  return api<SyncListResponse>("/api/sync/save", {
    method: "POST",
    body: JSON.stringify({ key, accounts: state.accounts }),
  });
}

function upsertRow(account: AccountRow): void {
  const existingIndex = state.rows.findIndex(
    (row) => row.steamid64 === account.steamid64,
  );
  if (existingIndex === -1) {
    state.rows = [...state.rows, account];
    return;
  }

  state.rows = state.rows.map((row) =>
    row.steamid64 === account.steamid64 ? account : row,
  );
}

async function api<T>(pathname: string, init: RequestInit): Promise<T> {
  const response = await fetch(pathname, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;

    try {
      const payload = (await response.json()) as ApiErrorPayload;
      if (payload?.error) {
        message = payload.error;
      }
    } catch {
      // Ignore JSON parse errors and keep the fallback message.
    }

    throw new Error(message);
  }

  return (await response.json()) as T;
}

function loadStoredAccounts(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.accounts);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return dedupeSteamIds(parsed.map((entry) => String(entry)));
  } catch {
    return [];
  }
}

function loadStoredSyncKey(): string {
  return localStorage.getItem(STORAGE_KEYS.syncKey)?.trim() ?? "";
}

function persistAccounts(): void {
  localStorage.setItem(
    STORAGE_KEYS.accounts,
    JSON.stringify(dedupeSteamIds(state.accounts)),
  );
}

function persistSyncKey(value: string): void {
  if (value) {
    localStorage.setItem(STORAGE_KEYS.syncKey, value);
    return;
  }

  localStorage.removeItem(STORAGE_KEYS.syncKey);
}

function formatNumber(value: number): string {
  return numberFormatter.format(value);
}

function renderMissionXpInput(row: AccountRow): string {
  return `
    <input
      type="text"
      inputmode="numeric"
      pattern="[0-9]*"
      data-mission-xp="${escapeHtml(row.steamid64)}"
      value="${row.missionXp}"
      ${state.savingMissionXpAccountIds.has(row.steamid64) ? "disabled" : ""}
      class="h-8 w-16 rounded-md border border-white/10 bg-slate-900 px-2 text-right font-mono text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-sky-400/50 focus:ring-1 focus:ring-sky-400/30 disabled:opacity-50"
    />
  `;
}

function renderWeekStartXp(row: AccountRow): string {
  if (row.weekStartTotalXp === null) {
    return `<span class="text-sm text-slate-500">&mdash;</span>`;
  }

  const split = splitTotalXp(row.weekStartTotalXp);
  return `
    <div class="font-mono text-xs leading-4 text-slate-300">
      <div>Lv ${formatNumber(split.level)}</div>
      <div>${formatNumber(split.xp)} XP</div>
    </div>
  `;
}

function renderWeekGainedXp(row: AccountRow): string {
  return `<span class="font-mono text-sm font-medium text-white">${formatNumber(row.weekGainedXp)}${row.weekGainedXpIsLowerBound ? "+" : ""}</span>`;
}

function renderXpBonusState(row: AccountRow): string {
  return `<span class="font-mono text-sm text-slate-200">${escapeHtml(row.xpBonusState)}</span>`;
}

function renderDropStatus(row: AccountRow): string {
  if (row.hasDrop === null) {
    return `<span class="text-sm text-slate-500">&mdash;</span>`;
  }

  return row.hasDrop
    ? `<span class="text-sm text-emerald-400">Yes</span>`
    : `<span class="text-sm text-slate-400">No</span>`;
}

function renderPremierWins(row: AccountRow): string {
  if (row.premierWins === null) {
    return `<span class="text-sm text-slate-500">&mdash;</span>`;
  }

  return `<span class="font-mono text-sm text-slate-200">${formatNumber(row.premierWins)}</span>`;
}

function renderPremierRating(row: AccountRow): string {
  if (row.premierRating === null) {
    return `<span class="text-sm text-slate-500">&mdash;</span>`;
  }

  return `<span class="font-mono text-sm font-medium ${getPremierRatingTextClass(row.premierRating)}">${formatNumber(row.premierRating)}</span>`;
}

function getPremierRatingTextClass(rating: number): string {
  if (rating >= 30000) {
    return "text-yellow-300";
  }

  if (rating >= 25000) {
    return "text-red-400";
  }

  if (rating >= 20000) {
    return "text-pink-400";
  }

  if (rating >= 15000) {
    return "text-purple-400";
  }

  if (rating >= 10000) {
    return "text-blue-400";
  }

  if (rating >= 5000) {
    return "text-sky-300";
  }

  return "text-white";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error.";
}

function normalizeMissionXpInput(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return 0;
  }

  const missionXp = Number(trimmed);
  if (!Number.isInteger(missionXp) || missionXp < 0) {
    return null;
  }

  return missionXp;
}
