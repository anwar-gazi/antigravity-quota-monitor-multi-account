import * as vscode from 'vscode';
import { AuthService } from '../../infrastructure/auth/authService';
import { BalanceService } from '../../infrastructure/api/balanceService';
import { AccountRepository } from '../../infrastructure/storage/accountRepository';
import { StateDbService } from '../../infrastructure/storage/stateDbService';
import { StoredAccount, BalanceMap, AccountStatus } from '../../types';
import { Logger } from '../../logger';

export interface RefreshCallbacks {
  onAccountStart?: (email: string) => void;
  onAccountDone?: (email: string, balances?: BalanceMap, status?: AccountStatus) => void;
  onComplete?: () => void;
  signal?: AbortSignal;
  force?: boolean;
  onlyEmails?: string[];
  orderedEmails?: string[];
}

const REFRESH_COOLDOWN_MS = 30_000;

export class AccountService {
  private readonly _onAccountsChanged = new vscode.EventEmitter<void>();
  readonly onAccountsChanged = this._onAccountsChanged.event;

  private _isRefreshing = false;
  private _lastRefreshTime = 0;
  private _queuedTimeout: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly authService: AuthService,
    private readonly balanceService: BalanceService,
    private readonly accountRepo: AccountRepository,
    private readonly stateDbService: StateDbService,
  ) {}

  // ─── Active account detection ───────────────────────────────────────────────

  /**
   * Returns the email of the account currently logged into Antigravity IDE.
   * Reads from state.vscdb (read-only) with a 2-second timeout.
   * Returns null if Antigravity is logged out, undefined if the read failed.
   */
  async getActiveAntigravityEmail(): Promise<string | null | undefined> {
    try {
      return await Promise.race([
        this.stateDbService.readCurrentEmailFromDb(),
        new Promise<undefined>(resolve =>
          setTimeout(() => resolve(undefined), 2000),
        ),
      ]);
    } catch {
      return undefined;
    }
  }

  // ─── Add account ────────────────────────────────────────────────────────────

  async addAccountWorkflow(): Promise<void> {
    const log = Logger.getInstance();
    try {
      // Detect currently active Antigravity account before OAuth flow
      const activeAntigravityEmail = await this.getActiveAntigravityEmail();

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Antigravity Quota: Signing in...',
          cancellable: false,
        },
        async progress => {
          const { tokens, profile } = await this.authService.login();
          progress.report({ message: 'Fetching quota...' });

          const isAntigravityActive =
            !!activeAntigravityEmail &&
            profile.email.toLowerCase() === activeAntigravityEmail.toLowerCase();

          if (isAntigravityActive) {
            vscode.window.showWarningMessage(
              `⚠️ "${profile.email}" is the account currently active in Antigravity IDE. ` +
              `We will monitor it without auto-refreshing its tokens to avoid session conflicts.`,
            );
          }

          const expiresAt = Math.floor(Date.now() / 1000) + tokens.expiresIn;
          await this.accountRepo.saveAccount({
            email: profile.email,
            name: profile.name,
            avatarUrl: profile.picture,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            expiresAt,
          });

          // Mark the account so refresh logic knows to skip token auto-refresh
          await this.accountRepo.updateAccount(profile.email, {
            isAntigravityActiveAccount: isAntigravityActive,
          });

          // Fetch initial balance
          const balanceInfo = await this.balanceService.getBalanceInfo(tokens.accessToken);
          const lowThreshold = vscode.workspace
            .getConfiguration('antigravityQuota')
            .get<number>('lowCreditThreshold', 100);

          let status: AccountStatus = balanceInfo.hasError ? 'error' : 'active';
          if (!balanceInfo.hasError && balanceInfo.status !== 'ineligible') {
            const total = this.sumBalances(balanceInfo.balances);
            if (total <= 0) { status = 'depleted'; }
            else if (total <= lowThreshold) { status = 'low_balance'; }
          } else if (balanceInfo.status === 'ineligible') {
            status = 'ineligible';
          }

          await this.accountRepo.updateAccount(profile.email, {
            balances: balanceInfo.balances,
            plan: balanceInfo.plan,
            status,
            projectId: balanceInfo.projectId,
            lastRefreshedAt: new Date().toISOString(),
          });

          if (status === 'ineligible') {
            vscode.window.showWarningMessage(
              `Account "${profile.email}" is not eligible for Antigravity quota (no active plan).`,
            );
          } else {
            vscode.window.showInformationMessage(
              `✓ Account "${profile.email}" added successfully.`,
            );
          }
          this._onAccountsChanged.fire();
        },
      );
    } catch (err) {
      const e = err as Error;
      log.error('addAccountWorkflow failed', e);
      vscode.window.showErrorMessage(`Failed to add account: ${e.message}`);
    }
  }

  // ─── Remove account ─────────────────────────────────────────────────────────

  async removeAccountWorkflow(email: string): Promise<void> {
    const choice = await vscode.window.showWarningMessage(
      `Remove "${email}" from Antigravity Quota Monitor?`,
      { modal: true, detail: 'This removes the account and its stored tokens. It does not affect Antigravity IDE.' },
      'Remove',
      'Cancel',
    );
    if (choice !== 'Remove') { return; }
    await this.accountRepo.removeAccount(email);
    vscode.window.showInformationMessage(`Account "${email}" removed.`);
    this._onAccountsChanged.fire();
  }

  // ─── Re-authenticate ────────────────────────────────────────────────────────

  async reAuthenticateWorkflow(email: string): Promise<void> {
    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Antigravity Quota: Re-authenticating ${email}...`,
          cancellable: false,
        },
        async () => {
          const { tokens, profile } = await this.authService.login();

          // Verify same email
          if (profile.email.toLowerCase() !== email.toLowerCase()) {
            throw new Error(
              `Email mismatch: expected "${email}" but got "${profile.email}". ` +
              `Please sign in with the correct account.`,
            );
          }

          const expiresAt = Math.floor(Date.now() / 1000) + tokens.expiresIn;
          await this.accountRepo.storeTokens(email, {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            expiresAt,
          });
          await this.accountRepo.updateAccount(email, { status: 'active' });
          vscode.window.showInformationMessage(`✓ Re-authenticated "${email}" successfully.`);
          this._onAccountsChanged.fire();

          // Silently refresh balance in the background
          this.refreshSingleAccountBalance(email).catch(() => {});
        },
      );
    } catch (err) {
      const e = err as Error;
      Logger.getInstance().error(`Re-auth failed for ${email}`, e);
      vscode.window.showErrorMessage(`Re-authentication failed: ${e.message}`);
    }
  }

  // ─── Refresh balances ───────────────────────────────────────────────────────

  cancelQueue() {
    if (this._queuedTimeout) {
      clearTimeout(this._queuedTimeout);
      this._queuedTimeout = null;
    }
  }

  async refreshBalancesWorkflow(notify = true, options?: RefreshCallbacks): Promise<void> {
    if (this._isRefreshing) {
      if (notify) {
        vscode.window.showInformationMessage('Quota refresh already in progress...');
      }
      return;
    }

    const now = Date.now();
    const elapsed = now - this._lastRefreshTime;
    if (elapsed < REFRESH_COOLDOWN_MS) {
      const remainingMs = REFRESH_COOLDOWN_MS - elapsed;
      const remainingSec = Math.ceil(remainingMs / 1000);
      this.cancelQueue();
      if (notify) {
        vscode.window.showInformationMessage(
          `Quota refresh queued — ready in ${remainingSec}s.`,
        );
      }
      this._queuedTimeout = setTimeout(async () => {
        this._queuedTimeout = null;
        await this.refreshBalancesWorkflow(notify, options);
      }, remainingMs);
      return;
    }

    this._isRefreshing = true;
    this._lastRefreshTime = now;

    try {
      let accounts = await this.accountRepo.getAllAccounts();
      if (accounts.length === 0) { return; }

      // Detect the current active Antigravity email (to skip token refresh for it)
      const activeAntigravityEmail = await this.getActiveAntigravityEmail();

      // Optionally filter to specific emails
      if (options?.onlyEmails && options.onlyEmails.length > 0) {
        const filterSet = new Set(options.onlyEmails.map(e => e.toLowerCase()));
        accounts = accounts.filter(a => filterSet.has(a.email.toLowerCase()));
        if (accounts.length === 0) { return; }
      }

      // Respect UI display order
      if (options?.orderedEmails && options.orderedEmails.length > 0) {
        const order = options.orderedEmails.map(e => e.toLowerCase());
        accounts = [...accounts].sort((a, b) => {
          const ai = order.indexOf(a.email.toLowerCase());
          const bi = order.indexOf(b.email.toLowerCase());
          return (ai === -1 ? 9999 : ai) - (bi === -1 ? 9999 : bi);
        });
      }

      let successCount = 0;
      let accountsProcessed = 0;
      const lowThreshold = vscode.workspace
        .getConfiguration('antigravityQuota')
        .get<number>('lowCreditThreshold', 100);

      for (const account of accounts) {
        if (options?.signal?.aborted) { break; }

        // Anti-ban: random 3–7s delay between accounts (mirrors davissss2 pattern)
        if (accountsProcessed > 0) {
          const delay = Math.floor(Math.random() * 4000) + 3000;
          Logger.getInstance().info(`Anti-ban delay: ${delay}ms before refreshing ${account.email}`);
          await new Promise<void>(resolve => {
            const t = setTimeout(resolve, delay);
            options?.signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
          });
          if (options?.signal?.aborted) { break; }
        }

        accountsProcessed++;
        options?.onAccountStart?.(account.email);

        const isAntigravityActive =
          !!activeAntigravityEmail &&
          account.email.toLowerCase() === activeAntigravityEmail.toLowerCase();

        // Update the isAntigravityActiveAccount flag in storage
        if (isAntigravityActive !== !!account.isAntigravityActiveAccount) {
          await this.accountRepo.updateAccount(account.email, {
            isAntigravityActiveAccount: isAntigravityActive,
          });
        }

        let tokens = await this.accountRepo.getTokens(account.email);
        if (!tokens) {
          options?.onAccountDone?.(account.email);
          continue;
        }

        const nowSec = Math.floor(Date.now() / 1000);
        const isExpired = tokens.expiresAt < nowSec;
        const isExpiringSoon = tokens.expiresAt < nowSec + 300;

        if (isExpiringSoon) {
          if (isAntigravityActive) {
            // ⚠️ CRITICAL SAFETY: Never refresh the token for the active Antigravity account.
            // Refreshing a Google OAuth refresh token invalidates the old one permanently.
            // If we refresh here and Antigravity still has the old refresh token → auth loop.
            Logger.getInstance().info(
              `Skipping token refresh for ${account.email} — it is the active Antigravity account. ` +
              `Using existing access token (expires ${isExpired ? 'EXPIRED' : 'soon'}).`,
            );
            if (isExpired) {
              // Access token expired and we can't refresh safely → mark stale
              await this.accountRepo.updateAccount(account.email, { status: 'token_expired' });
              options?.onAccountDone?.(account.email, undefined, 'token_expired');
              continue;
            }
            // Otherwise fall through and use the (still valid) access token
          } else {
            // Safe to refresh — this account is NOT currently active in Antigravity IDE
            try {
              const fresh = await this.authService.refreshAccessToken(tokens.refreshToken);
              tokens = {
                accessToken: fresh.accessToken,
                refreshToken: fresh.refreshToken,
                expiresAt: nowSec + fresh.expiresIn,
              };
              await this.accountRepo.storeTokens(account.email, tokens);
              Logger.getInstance().info(`Token refreshed for ${account.email}`);
            } catch {
              Logger.getInstance().warn(`Token refresh failed for ${account.email} — marking expired.`);
              await this.accountRepo.updateAccount(account.email, { status: 'token_expired' });
              options?.onAccountDone?.(account.email, undefined, 'token_expired');
              continue;
            }
          }
        }

        if (options?.signal?.aborted) { break; }

        const balanceInfo = await this.balanceService.getBalanceInfo(tokens.accessToken);
        let status: AccountStatus = balanceInfo.hasError ? 'error' : 'active';
        if (!balanceInfo.hasError) {
          const total = this.sumBalances(balanceInfo.balances);
          if (Object.keys(balanceInfo.balances).length > 0 && total <= 0) {
            status = 'depleted';
          } else if (total <= lowThreshold) {
            status = 'low_balance';
          }
          successCount++;
        }

        await this.accountRepo.updateAccount(account.email, {
          balances: balanceInfo.balances,
          plan: balanceInfo.plan,
          status,
          projectId: balanceInfo.projectId || account.projectId,
          lastRefreshedAt: new Date().toISOString(),
        });

        options?.onAccountDone?.(account.email, balanceInfo.balances, status);
      }

      await this.accountRepo.setBalancesLastRefreshed(Date.now());
      options?.onComplete?.();

      if (!options?.signal?.aborted && notify && successCount > 0) {
        vscode.window.showInformationMessage(
          `✓ Quota refreshed for ${successCount} account${successCount > 1 ? 's' : ''}.`,
        );
      }

      this._onAccountsChanged.fire();
    } finally {
      this._isRefreshing = false;
    }
  }

  async refreshSingleAccountBalance(
    email: string,
    callbacks?: { onStart?: (e: string) => void; onDone?: (e: string, b?: BalanceMap, s?: AccountStatus) => void },
  ): Promise<void> {
    const account = await this.accountRepo.getAccount(email);
    if (!account) { return; }

    callbacks?.onStart?.(email);

    const activeAntigravityEmail = await this.getActiveAntigravityEmail();
    const isAntigravityActive =
      !!activeAntigravityEmail &&
      email.toLowerCase() === activeAntigravityEmail.toLowerCase();

    let tokens = await this.accountRepo.getTokens(email);
    if (!tokens) { callbacks?.onDone?.(email); return; }

    const nowSec = Math.floor(Date.now() / 1000);
    if (tokens.expiresAt < nowSec + 300) {
      if (isAntigravityActive) {
        if (tokens.expiresAt < nowSec) {
          await this.accountRepo.updateAccount(email, { status: 'token_expired' });
          callbacks?.onDone?.(email, undefined, 'token_expired');
          return;
        }
      } else {
        try {
          const fresh = await this.authService.refreshAccessToken(tokens.refreshToken);
          tokens = { accessToken: fresh.accessToken, refreshToken: fresh.refreshToken, expiresAt: nowSec + fresh.expiresIn };
          await this.accountRepo.storeTokens(email, tokens);
        } catch {
          await this.accountRepo.updateAccount(email, { status: 'token_expired' });
          callbacks?.onDone?.(email, undefined, 'token_expired');
          return;
        }
      }
    }

    const lowThreshold = vscode.workspace
      .getConfiguration('antigravityQuota')
      .get<number>('lowCreditThreshold', 100);

    const balanceInfo = await this.balanceService.getBalanceInfo(tokens.accessToken);
    let status: AccountStatus = balanceInfo.hasError ? 'error' : 'active';
    if (!balanceInfo.hasError) {
      const total = this.sumBalances(balanceInfo.balances);
      if (Object.keys(balanceInfo.balances).length > 0 && total <= 0) { status = 'depleted'; }
      else if (total <= lowThreshold) { status = 'low_balance'; }
    }

    await this.accountRepo.updateAccount(email, {
      balances: balanceInfo.balances,
      plan: balanceInfo.plan,
      status,
      lastRefreshedAt: new Date().toISOString(),
    });

    callbacks?.onDone?.(email, balanceInfo.balances, status);
    this._onAccountsChanged.fire();
  }

  emitAccountsChanged() {
    this._onAccountsChanged.fire();
  }

  // ─── Helpers ────────────────────────────────────────────────────────────────

  private sumBalances(balances: StoredAccount['balances']): number {
    return Object.values(balances).reduce((sum, v) => {
      return sum + (typeof v === 'number' ? v : (v?.value ?? 0));
    }, 0);
  }
}
