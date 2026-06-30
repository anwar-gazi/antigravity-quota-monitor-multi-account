import * as vscode from 'vscode';
import { Logger } from './logger';
import { AuthService } from './infrastructure/auth/authService';
import { BalanceService } from './infrastructure/api/balanceService';
import { AccountRepository } from './infrastructure/storage/accountRepository';
import { StateDbService } from './infrastructure/storage/stateDbService';
import { AccountService } from './features/accounts/accountService';
import { AccountsWebviewProvider } from './presentation/accountsWebviewProvider';
import { StatusBarProvider } from './presentation/statusBarProvider';

export function activate(context: vscode.ExtensionContext) {
  Logger.init(context);
  const log = Logger.getInstance();
  log.info('Antigravity Quota Monitor activating (v0.2.1)');

  // ── Compose services ──────────────────────────────────────────────────────
  const authService    = new AuthService();
  const balanceService = new BalanceService();
  const accountRepo    = new AccountRepository(context);
  const stateDbService = new StateDbService(context);
  const accountService = new AccountService(authService, balanceService, accountRepo, stateDbService);

  // ── Sidebar webview panel ────────────────────────────────────────────────
  const webviewProvider = new AccountsWebviewProvider(
    context.extensionUri,
    accountRepo,
    accountService,
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      AccountsWebviewProvider.viewType,
      webviewProvider,
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );

  // ── Status bar ───────────────────────────────────────────────────────────
  const statusBar = new StatusBarProvider(accountRepo, accountService);
  context.subscriptions.push({ dispose: () => statusBar.dispose() });
  accountService.onAccountsChanged(() => statusBar.update());

  // ── Commands ─────────────────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityQuota.addAccount', () =>
      accountService.addAccountWorkflow(),
    ),

    vscode.commands.registerCommand('antigravityQuota.refreshAll', () =>
      webviewProvider.handleProgressiveRefresh(true),
    ),

    vscode.commands.registerCommand('antigravityQuota.openPanel', () =>
      vscode.commands.executeCommand('antigravity-quota.accountsView.focus'),
    ),

    vscode.commands.registerCommand('antigravityQuota.showLogs', () => {
      log.show();
    }),
  );

  // ── Auto-refresh timer ───────────────────────────────────────────────────
  const cfg = vscode.workspace.getConfiguration('antigravityQuota');
  if (cfg.get<boolean>('autoRefreshEnabled', false)) {
    const intervalMin = cfg.get<number>('refreshIntervalMinutes', 30);
    const intervalMs = Math.max(intervalMin, 5) * 60 * 1000;
    const timer = setInterval(() => {
      log.info('Auto-refresh triggered.');
      accountService.refreshBalancesWorkflow(false).catch(e => {
        log.error('Auto-refresh failed', e as Error);
      });
    }, intervalMs);
    context.subscriptions.push({ dispose: () => clearInterval(timer) });
  }

  log.info('Antigravity Quota Monitor activated.');
}

export function deactivate() {
  Logger.getInstance()?.info('Antigravity Quota Monitor deactivated.');
}
