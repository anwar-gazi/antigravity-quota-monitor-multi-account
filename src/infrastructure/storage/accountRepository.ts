import * as vscode from 'vscode';
import {
  StoredAccount,
  TokenData,
  SaveAccountData,
  AccountSummary,
  BalanceMap,
  AccountStatus,
  AccountPlan,
} from '../../types';
import { Logger } from '../../logger';

const ACCOUNTS_KEY = 'antigravityQuota.accounts.list';
const BALANCES_REFRESHED_KEY = 'antigravityQuota.balances.lastRefreshedAt';

function secretKey(email: string, field: 'accessToken' | 'refreshToken' | 'metadata'): string {
  return `antigravityQuota.secure.${email}.${field}`;
}

/**
 * Manages account data persistence.
 *
 * - Non-sensitive account data (email, name, plan, balances, status) → VS Code `globalState`
 *   (namespaced under our extension ID, invisible to Antigravity IDE)
 * - Sensitive tokens → VS Code `SecretStorage`
 *   (encrypted OS keychain, also completely isolated from Antigravity's own secrets)
 *
 * SAFETY: We NEVER write to Antigravity's state.vscdb or interfere with
 * Antigravity's own storage. All our keys use the "antigravityQuota.*"
 * prefix which doesn't overlap with Antigravity's "antigravityUnifiedStateSync.*" namespace.
 */
export class AccountRepository {
  constructor(private readonly context: vscode.ExtensionContext) {}

  // ─── Account list ───────────────────────────────────────────────────────────

  async getAllAccounts(): Promise<StoredAccount[]> {
    return this.context.globalState.get<StoredAccount[]>(ACCOUNTS_KEY, []);
  }

  async getAccount(email: string): Promise<StoredAccount | null> {
    const all = await this.getAllAccounts();
    return all.find(a => a.email.toLowerCase() === email.toLowerCase()) ?? null;
  }

  async saveAccount(data: SaveAccountData): Promise<StoredAccount> {
    const all = await this.getAllAccounts();
    const idx = all.findIndex(a => a.email.toLowerCase() === data.email.toLowerCase());

    const account: StoredAccount = {
      email: data.email,
      name: data.name,
      avatarUrl: data.avatarUrl,
      projectId: data.projectId,
      plan: 'unknown',
      status: 'active',
      balances: {},
      addedAt: idx >= 0 ? all[idx].addedAt : new Date().toISOString(),
      alias: idx >= 0 ? all[idx].alias : undefined,
    };

    if (idx >= 0) {
      all[idx] = account;
    } else {
      all.push(account);
    }

    await this.context.globalState.update(ACCOUNTS_KEY, all);

    // Store tokens securely — separate from Antigravity's SecretStorage namespace
    await this.storeTokens(data.email, {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      expiresAt: data.expiresAt,
    });

    Logger.getInstance().info(`Account saved: ${data.email}`);
    return account;
  }

  async updateAccount(email: string, updates: Partial<StoredAccount>): Promise<void> {
    const all = await this.getAllAccounts();
    const idx = all.findIndex(a => a.email.toLowerCase() === email.toLowerCase());
    if (idx < 0) { return; }
    all[idx] = { ...all[idx], ...updates };
    await this.context.globalState.update(ACCOUNTS_KEY, all);
  }

  async removeAccount(email: string): Promise<void> {
    const all = await this.getAllAccounts();
    const filtered = all.filter(a => a.email.toLowerCase() !== email.toLowerCase());
    await this.context.globalState.update(ACCOUNTS_KEY, filtered);

    // Purge tokens from SecretStorage
    await this.context.secrets.delete(secretKey(email, 'accessToken'));
    await this.context.secrets.delete(secretKey(email, 'refreshToken'));
    await this.context.secrets.delete(secretKey(email, 'metadata'));
    Logger.getInstance().info(`Account removed: ${email}`);
  }

  async getAccountSummaries(): Promise<AccountSummary[]> {
    const all = await this.getAllAccounts();
    return all.map(a => ({
      email: a.email,
      displayName: a.alias || a.name || a.email.split('@')[0],
      alias: a.alias,
      avatarUrl: a.avatarUrl,
      balances: a.balances,
      status: a.status,
      isActive: a.isActive ?? false,
      isAntigravityActiveAccount: a.isAntigravityActiveAccount,
    }));
  }

  // ─── Token storage ──────────────────────────────────────────────────────────

  async storeTokens(email: string, tokens: TokenData): Promise<void> {
    await this.context.secrets.store(secretKey(email, 'accessToken'), tokens.accessToken);
    await this.context.secrets.store(secretKey(email, 'refreshToken'), tokens.refreshToken);
    await this.context.secrets.store(
      secretKey(email, 'metadata'),
      JSON.stringify({ expiresAt: tokens.expiresAt }),
    );
  }

  async getTokens(email: string): Promise<TokenData | null> {
    try {
      const accessToken = await this.context.secrets.get(secretKey(email, 'accessToken'));
      const refreshToken = await this.context.secrets.get(secretKey(email, 'refreshToken'));
      const metaRaw = await this.context.secrets.get(secretKey(email, 'metadata'));
      if (!accessToken || !refreshToken) { return null; }
      const meta = metaRaw ? JSON.parse(metaRaw) as { expiresAt: number } : { expiresAt: 0 };
      return { accessToken, refreshToken, expiresAt: meta.expiresAt };
    } catch (err) {
      Logger.getInstance().error(`Failed to read tokens for ${email}`, err as Error);
      return null;
    }
  }

  // ─── Global timestamps ──────────────────────────────────────────────────────

  async getBalancesLastRefreshed(): Promise<number> {
    return this.context.globalState.get<number>(BALANCES_REFRESHED_KEY, 0);
  }

  async setBalancesLastRefreshed(ms: number): Promise<void> {
    await this.context.globalState.update(BALANCES_REFRESHED_KEY, ms);
  }
}
