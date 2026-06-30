// ─── Storage types (persisted in globalState) ────────────────────────────────

export type AccountPlan = 'free' | 'premium' | 'ultra' | 'unknown';
export type AccountStatus =
  | 'active'
  | 'low_balance'
  | 'depleted'
  | 'token_expired'
  | 'error'
  | 'ineligible';

/** A model-quota entry returned by fetchAvailableModels */
export interface ModelBalance {
  value: number;         // 0–100 percentage remaining
  resetTime?: string;    // ISO timestamp of next reset
}

/** Raw balance map: models have {value,resetTime}, credits are plain numbers */
export type BalanceMap = Record<string, number | ModelBalance>;

/**
 * Full account record stored in VS Code globalState (non-sensitive).
 * Tokens are stored separately in SecretStorage.
 */
export interface StoredAccount {
  email: string;
  name: string;
  avatarUrl?: string;
  projectId?: string;
  plan: AccountPlan;
  status: AccountStatus;
  balances: BalanceMap;
  addedAt: string;           // ISO timestamp
  lastRefreshedAt?: string;  // ISO timestamp
  alias?: string;
  /** true when this account matches the active Antigravity session — set at render time, never persisted */
  isActive?: boolean;
  /**
   * true when this email also matches the currently active Antigravity account.
   * In this case we NEVER auto-refresh the token to avoid invalidating Antigravity's session.
   */
  isAntigravityActiveAccount?: boolean;
}

/** OAuth tokens stored in SecretStorage (keyed by email) */
export interface TokenData {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;  // Unix epoch seconds
}

/** Result from fetching/storing a new token from Google OAuth2 */
export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;  // seconds from now
}

/** Google userinfo profile */
export interface UserProfile {
  email: string;
  name: string;
  picture?: string;
}

/** Aggregated result of calling Google's balance APIs */
export interface BalanceResult {
  balances: BalanceMap;
  plan: AccountPlan;
  projectId?: string;
  status?: AccountStatus;
  hasError: boolean;
}

/** Lightweight summary used by the webview renderer */
export interface AccountSummary {
  email: string;
  displayName: string;   // alias || name || email local-part
  alias?: string;
  avatarUrl?: string;
  balances: BalanceMap;
  status: AccountStatus;
  isActive: boolean;
  isAntigravityActiveAccount?: boolean;
}

/** Per-account save data (passed to accountRepo.saveAccount) */
export interface SaveAccountData {
  email: string;
  name: string;
  avatarUrl?: string;
  projectId?: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

/** A normalised model entry for rendering (after filtering) */
export interface NormalisedModel {
  key: string;           // friendly display name
  value: number;         // 0–100
  resetTime?: string;
  isPinned?: boolean;
}

/** A credit entry (plain integer) for rendering */
export interface NormalisedCredit {
  key: string;
  value: number;
}
