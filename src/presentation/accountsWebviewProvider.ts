import * as vscode from 'vscode';
import { AccountRepository } from '../infrastructure/storage/accountRepository';
import { AccountService } from '../features/accounts/accountService';
import { StoredAccount, BalanceMap, AccountStatus, NormalisedModel, NormalisedCredit } from '../types';
import { Logger } from '../logger';

const MODEL_ORDER = [
  'Claude Sonnet',
  'Claude Opus',
  'Claude Haiku',
  'Gemini Pro',
  'Gemini Flash',
  'GPT-4o',
  'GPT',
];

function getTierSuffix(key: string): string {
  const k = key.toLowerCase();
  if (k.endsWith('-extra-low') || k.endsWith('-extra_low')) { return ' (Extra Low)'; }
  if (k.endsWith('-low')) { return ' (Low)'; }
  if (k.endsWith('-high')) { return ' (High)'; }
  if (k.endsWith('-medium') || k.endsWith('-med')) { return ' (Medium)'; }
  return '';
}

function getFriendlyName(key: string): string | null {
  const k = key.toLowerCase();

  // Filter out internal system keys, agents, and helper endpoints
  if (
    k.includes('agent') ||
    k.includes('image') ||
    k.includes('google_one_ai') ||
    k.includes('gpt-oss') ||
    k.includes('chat') ||
    k.includes('tap') ||
    k.includes('tab')
  ) {
    return null;
  }

  const suffix = getTierSuffix(key);
  const isThinking = k.includes('thinking');
  const thinkingStr = isThinking ? ' (Thinking)' : '';

  // 1. Claude matching: claude-sonnet-4-6 -> Claude 4.6 Sonnet
  const claudeMatch = k.match(/claude-(sonnet|opus|haiku)(?:-([\d\-]+))?/i);
  if (claudeMatch) {
    const modelType = claudeMatch[1].charAt(0).toUpperCase() + claudeMatch[1].slice(1);
    let version = '';
    if (claudeMatch[2]) {
      const rawVer = claudeMatch[2].replace(/-thinking/g, '');
      version = ' ' + rawVer.replace(/-/g, '.').replace(/\.+$|^-+/, '');
    }
    return `Claude${version} ${modelType}${thinkingStr}${suffix}`;
  }

  // 2. Gemini matching: gemini-3.1-pro -> Gemini 3.1 Pro
  const geminiMatch = k.match(/gemini-(?:([\d\.]+)-)?(pro|flash)/i);
  if (geminiMatch) {
    const modelType = geminiMatch[2].charAt(0).toUpperCase() + geminiMatch[2].slice(1);
    const version = geminiMatch[1] ? ' ' + geminiMatch[1] : '';
    return `Gemini${version} ${modelType}${thinkingStr}${suffix}`;
  }

  // 3. GPT matching: gpt-4o -> GPT-4o
  if (k.includes('gpt-4o')) { return 'GPT-4o' + suffix; }
  if (k.includes('gpt')) { return 'GPT' + suffix; }

  return null; // Ignore any other internal preview keys
}

function getBaseModelName(name: string): string {
  let s = name.replace(/\s+\((Low|High|Medium|Extra\s+Low)\)$/i, '');
  s = s.replace(/\s+\(Thinking\)$/i, '');
  s = s.replace(/\s+\d+(?:\.\d+)?/g, '');
  return s;
}

function filterBalances(balances: BalanceMap, pinnedModels: string[]): {
  models: NormalisedModel[];
  credits: NormalisedCredit[];
} {
  const credits: NormalisedCredit[] = [];
  const modelMap = new Map<string, NormalisedModel>();

  for (const [k, v] of Object.entries(balances)) {
    if (!k) { continue; }
    const lower = k.toLowerCase();
    
    if (typeof v === 'object' && v !== null && 'value' in v) {
      if (/[-_\s]?lite$/i.test(lower)) { continue; }
      
      const friendly = getFriendlyName(k);
      if (friendly) {
        const existing = modelMap.get(friendly);
        // Keep the minimum if the exact same friendly key matches multiple (e.g. safety check)
        if (!existing || v.value < existing.value) {
          modelMap.set(friendly, {
            key: friendly,
            value: v.value,
            resetTime: v.resetTime,
            isPinned: pinnedModels.includes(friendly) || pinnedModels.includes(k),
          });
        }
      }
    } else if (typeof v === 'number') {
      credits.push({ key: k, value: v });
    }
  }

  const models = Array.from(modelMap.values())
    .sort((a, b) => {
      if (a.isPinned && !b.isPinned) { return -1; }
      if (!a.isPinned && b.isPinned) { return 1; }
      
      const cleanA = getBaseModelName(a.key);
      const cleanB = getBaseModelName(b.key);
      
      const idxA = MODEL_ORDER.indexOf(cleanA);
      const idxB = MODEL_ORDER.indexOf(cleanB);
      const valA = idxA >= 0 ? idxA : 999;
      const valB = idxB >= 0 ? idxB : 999;
      
      if (valA !== valB) {
        return valA - valB;
      }
      
      // Sort priority tiers alphabetically: (High) before (Low) before (Medium)
      return a.key.localeCompare(b.key);
    });

  return { models, credits };
}

function statusLabel(s: AccountStatus): string {
  switch (s) {
    case 'active': return 'Active';
    case 'low_balance': return 'Low';
    case 'depleted': return 'Depleted';
    case 'token_expired': return 'Expired';
    case 'error': return 'Error';
    case 'ineligible': return 'Ineligible';
    default: return s;
  }
}

function statusClass(s: AccountStatus): string {
  switch (s) {
    case 'active': return 'status-active';
    case 'low_balance': return 'status-low';
    case 'depleted': return 'status-depleted';
    case 'token_expired': return 'status-expired';
    case 'error': return 'status-error';
    case 'ineligible': return 'status-error';
    default: return 'status-active';
  }
}

function barColor(pct: number): string {
  if (pct > 50) { return 'var(--bar-green)'; }
  if (pct > 20) { return 'var(--bar-amber)'; }
  return 'var(--bar-red)';
}

function avatarInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) { return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase(); }
  return name.slice(0, 2).toUpperCase();
}

function formatResetTime(iso?: string): string {
  if (!iso) { return ''; }
  try {
    const d = new Date(iso);
    const now = new Date();
    const diffMs = d.getTime() - now.getTime();
    
    const pad = (n: number) => String(n).padStart(2, '0');
    const day = pad(d.getDate());
    const month = pad(d.getMonth() + 1);
    const year = d.getFullYear();
    
    let hours = d.getHours();
    const ampm = hours >= 12 ? 'pm' : 'am';
    hours = hours % 12;
    hours = hours ? hours : 12;
    const minutes = pad(d.getMinutes());
    
    const absoluteStr = `(${day}-${month}-${year} ${pad(hours)}:${minutes} ${ampm})`;

    if (diffMs < 0) { return `Reset: now ${absoluteStr}`; }
    const diffH = Math.floor(diffMs / 3600000);
    const diffM = Math.floor((diffMs % 3600000) / 60000);
    
    if (diffH >= 24) {
      return `Reset: ${Math.floor(diffH / 24)}d ${absoluteStr}`;
    }
    if (diffH > 0) {
      return `Reset: ${diffH}h ${diffM}m ${absoluteStr}`;
    }
    return `Reset: ${diffM}m ${absoluteStr}`;
  } catch {
    return '';
  }
}

export class AccountsWebviewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'antigravity-quota.accountsView';

  private _view: vscode.WebviewView | undefined;
  private _pinnedActiveEmail: string | null = null;
  private _refreshAbortController: AbortController | null = null;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly accountRepo: AccountRepository,
    private readonly accountService: AccountService,
  ) {
    this.accountService.onAccountsChanged(() => {
      this.detectAndPinActiveAccount().then(() => this.refresh());
    });
  }

  resolveWebviewView(webviewView: vscode.WebviewView) {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.onDidReceiveMessage(async (msg: Record<string, unknown>) => {
      switch (msg.command) {
        case 'addAccount':
          vscode.commands.executeCommand('antigravityQuota.addAccount');
          break;
        case 'deleteAccount':
          if (msg.email) {
            await this.accountService.removeAccountWorkflow(msg.email as string);
          }
          break;
        case 'reAuthenticate':
          if (msg.email) {
            await this.accountService.reAuthenticateWorkflow(msg.email as string);
          }
          break;
        case 'refreshAccounts':
          await this.handleProgressiveRefresh(true, msg.filteredEmails as string[] | undefined, true);
          break;
        case 'refreshSingleAccount':
          if (msg.email) {
            await this.handleSingleAccountRefresh(msg.email as string);
          }
          break;
        case 'cancelRefresh':
          this.accountService.cancelQueue();
          if (this._refreshAbortController) {
            this._refreshAbortController.abort();
            this._refreshAbortController = null;
          }
          break;
        case 'updateAlias':
          if (msg.email !== undefined) {
            await this.accountRepo.updateAccount(msg.email as string, {
              alias: msg.alias ? String(msg.alias).trim() || undefined : undefined,
            });
            this.accountService.emitAccountsChanged();
          }
          break;
      }
    });

    this.detectAndPinActiveAccount().then(async () => {
      await this.refresh();
      // Auto-refresh on open if enabled
      const cfg = vscode.workspace.getConfiguration('antigravityQuota');
      if (cfg.get<boolean>('autoRefreshEnabled', false)) {
        const accounts = await this.accountRepo.getAllAccounts();
        const needsRefresh = accounts.filter(
          a => !a.lastRefreshedAt || Object.keys(a.balances || {}).length === 0,
        );
        if (needsRefresh.length > 0) {
          await this.handleProgressiveRefresh(false, needsRefresh.map(a => a.email));
        }
      }
    });
  }

  async detectAndPinActiveAccount() {
    const accounts = await this.accountRepo.getAllAccounts();
    if (accounts.length === 0) { this._pinnedActiveEmail = null; return; }
    const activeEmail = await this.accountService.getActiveAntigravityEmail();
    if (activeEmail === undefined) { return; } // preserve current pin on read error
    if (!activeEmail) { this._pinnedActiveEmail = null; return; }
    const matched = accounts.find(a => a.email.toLowerCase() === activeEmail.toLowerCase());
    this._pinnedActiveEmail = matched ? matched.email.toLowerCase() : null;
  }

  async refresh() {
    if (this._view) {
      this._view.webview.html = await this._buildHtml();
    }
  }

  async handleProgressiveRefresh(notify = true, onlyEmails?: string[], force = false) {
    await this.detectAndPinActiveAccount();
    await this.refresh();

    const accounts = await this.accountRepo.getAllAccounts();
    let orderedEmails = accounts
      .slice()
      .sort((a, b) => {
        const ap = a.email.toLowerCase() === this._pinnedActiveEmail ? -1 : 0;
        const bp = b.email.toLowerCase() === this._pinnedActiveEmail ? -1 : 0;
        return ap - bp;
      })
      .map(a => a.email);

    if (onlyEmails && onlyEmails.length > 0) {
      const s = new Set(onlyEmails.map(e => e.toLowerCase()));
      orderedEmails = orderedEmails.filter(e => s.has(e.toLowerCase()));
    }

    this._refreshAbortController = new AbortController();
    const signal = this._refreshAbortController.signal;

    this._view?.webview.postMessage({ command: 'refreshStarted', totalAccounts: orderedEmails.length });

    try {
      await this.accountService.refreshBalancesWorkflow(notify, {
        signal,
        orderedEmails,
        onlyEmails,
        force,
        onAccountStart: (email) => {
          this._view?.webview.postMessage({ command: 'accountRefreshStart', email });
        },
        onAccountDone: async (email, updatedBalances, updatedStatus) => {
          const account = await this.accountRepo.getAccount(email);
          let cardHtml = '';
          if (account) {
            account.isActive = account.email.toLowerCase() === this._pinnedActiveEmail;
            const pinnedModels = vscode.workspace
              .getConfiguration('antigravityQuota')
              .get<string[]>('pinnedModels', []);
            cardHtml = this.renderAccountCard(account, pinnedModels);
          }
          this._view?.webview.postMessage({ command: 'accountRefreshDone', email, html: cardHtml });
        },
        onComplete: () => { this.refresh(); },
      });
    } finally {
      this._refreshAbortController = null;
      this._view?.webview.postMessage({ command: 'refreshFinished' });
    }
  }

  async handleSingleAccountRefresh(email: string) {
    this._view?.webview.postMessage({ command: 'refreshStarted', totalAccounts: 1 });
    try {
      await this.accountService.refreshSingleAccountBalance(email, {
        onStart: e => this._view?.webview.postMessage({ command: 'accountRefreshStart', email: e }),
        onDone: async (e, updatedBalances, updatedStatus) => {
          const account = await this.accountRepo.getAccount(e);
          let cardHtml = '';
          if (account) {
            account.isActive = account.email.toLowerCase() === this._pinnedActiveEmail;
            const pinnedModels = vscode.workspace
              .getConfiguration('antigravityQuota')
              .get<string[]>('pinnedModels', []);
            cardHtml = this.renderAccountCard(account, pinnedModels);
          }
          this._view?.webview.postMessage({ command: 'accountRefreshDone', email: e, html: cardHtml });
        },
      });
    } finally {
      this._view?.webview.postMessage({ command: 'refreshFinished' });
      await this.refresh();
    }
  }

  // ─── Card renderer ──────────────────────────────────────────────────────────

  renderAccountCard(account: StoredAccount, pinnedModels: string[]): string {
    const displayName = account.alias || account.name || account.email.split('@')[0];
    const initials = avatarInitials(displayName);
    const { models, credits } = filterBalances(account.balances || {}, pinnedModels);

    const statusCls = statusClass(account.status);
    const statusLbl = statusLabel(account.status);
    const isActive = account.isActive;
    const isAntigravityActive = account.isAntigravityActiveAccount;

    const modelBars = models.map(m => {
      const resetStr = formatResetTime(m.resetTime);
      const pinDot = m.isPinned ? '<span class="pin-dot" title="Pinned">⊛</span> ' : '';
      return `
        <div class="model-row">
          <div class="model-label">
            ${pinDot}<span class="model-name-text">${escHtml(m.key)}</span>
            ${resetStr ? `<span class="reset-time">${escHtml(resetStr)}</span>` : ''}
          </div>
          <span class="bar-pct">${m.value}%</span>
        </div>`;
    }).join('');

    const creditRows = credits.slice(0, 4).map(c => `
      <div class="credit-row">
        <span class="credit-key">${escHtml(c.key)}</span>
        <span class="credit-val">${c.value.toLocaleString()}</span>
      </div>`).join('');

    const noData = models.length === 0 && credits.length === 0;

    const activeIndicator = isActive
      ? `<span class="active-tag" title="Currently active in Antigravity IDE">▶ Active</span>` : '';
    const antigravityBadge = isAntigravityActive && !isActive
      ? `<span class="ag-tag" title="This account is logged into Antigravity IDE (safe mode: token auto-refresh disabled)">🔒 IDE</span>` : '';

    const actionReauth = (account.status === 'token_expired' || account.status === 'error')
      ? `<button class="btn-reauth" onclick="reAuth('${escAttr(account.email)}')" title="Re-authenticate">↺ Re-auth</button>` : '';

    return `
      <div class="account-card${isActive ? ' card-active' : ''}" id="card-${escAttr(account.email)}" data-email="${escAttr(account.email)}">
        <div class="card-header">
          <div class="avatar" style="background:${avatarColor(account.email)}">${escHtml(initials)}</div>
          <div class="card-info">
            <div class="card-name">${escHtml(displayName)} ${activeIndicator}${antigravityBadge}</div>
            <div class="card-email">${escHtml(account.email)}</div>
          </div>
          <div class="card-badges">
            <span class="badge-status ${statusCls}">${statusLbl}</span>
            ${account.plan !== 'unknown' ? `<span class="badge-plan">${escHtml(account.plan)}</span>` : ''}
          </div>
        </div>
        <div class="card-body">
          ${noData
            ? `<div class="no-data">No quota data — <button class="link-btn" onclick="refreshSingle('${escAttr(account.email)}')">refresh</button></div>`
            : `${modelBars}${creditRows}`
          }
          ${account.lastRefreshedAt
            ? `<div class="last-refresh">Updated ${timeSince(account.lastRefreshedAt)}</div>`
            : ''
          }
        </div>
        <div class="card-footer">
          ${actionReauth}
          <button class="btn-icon" onclick="refreshSingle('${escAttr(account.email)}')" title="Refresh this account">⟳</button>
          <button class="btn-icon btn-danger" onclick="deleteAccount('${escAttr(account.email)}')" title="Remove account">✕</button>
        </div>
        <div class="card-loading" id="loading-${escAttr(account.email)}" style="display:none">
          <div class="spinner"></div>
        </div>
      </div>`;
  }

  // ─── HTML builder ───────────────────────────────────────────────────────────

  private async _buildHtml(): Promise<string> {
    const accounts = await this.accountRepo.getAllAccounts();
    const pinnedModels = vscode.workspace
      .getConfiguration('antigravityQuota')
      .get<string[]>('pinnedModels', []);

    // Sort: active account first, then by email
    const sorted = [...accounts].sort((a, b) => {
      const aPin = a.email.toLowerCase() === this._pinnedActiveEmail;
      const bPin = b.email.toLowerCase() === this._pinnedActiveEmail;
      if (aPin && !bPin) { return -1; }
      if (!aPin && bPin) { return 1; }
      return a.email.localeCompare(b.email);
    });

    sorted.forEach(a => {
      a.isActive = a.email.toLowerCase() === this._pinnedActiveEmail;
    });

    const cardsHtml = sorted.length > 0
      ? sorted.map(a => this.renderAccountCard(a, pinnedModels)).join('\n')
      : `<div class="empty-state">
           <div class="empty-icon">📊</div>
           <div class="empty-title">No accounts yet</div>
           <div class="empty-sub">Add a Google account to start monitoring quota</div>
           <button class="btn-add-empty" onclick="addAccount()">+ Add Account</button>
         </div>`;

    const accountCount = accounts.length;

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src https: data:;">
<title>Antigravity Quota Monitor</title>
<style>
  :root {
    --bg: #0d1117;
    --surface: #161b22;
    --surface2: #1c2128;
    --border: #30363d;
    --text: #e6edf3;
    --text-muted: #8b949e;
    --accent: #7c3aed;
    --accent-soft: #5b21b6;
    --active-glow: rgba(124,58,237,.18);
    --bar-green: #3fb950;
    --bar-amber: #d29922;
    --bar-red: #f85149;
    --radius: 8px;
    --font: var(--vscode-font-family, -apple-system, 'Segoe UI', sans-serif);
  }

  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    background: transparent;
    color: var(--text);
    font-family: var(--font);
    font-size: 12px;
    line-height: 1.5;
    padding: 0;
  }

  /* ── Header ── */
  .header {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 12px 8px;
    border-bottom: 1px solid var(--border);
    position: sticky; top: 0;
    background: var(--vscode-sideBar-background, var(--bg));
    z-index: 10;
  }
  .header-title {
    flex: 1;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: .5px;
    text-transform: uppercase;
    color: var(--text-muted);
  }
  .header-count {
    font-size: 10px;
    background: var(--surface2);
    color: var(--text-muted);
    padding: 1px 6px;
    border-radius: 99px;
  }
  .btn-header {
    background: var(--accent);
    color: #fff;
    border: none;
    border-radius: 5px;
    padding: 3px 9px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    display: flex; align-items: center; gap: 4px;
    transition: opacity .15s;
  }
  .btn-header:hover { opacity: .85; }
  .btn-refresh-all {
    background: transparent;
    border: 1px solid var(--border);
    color: var(--text-muted);
    border-radius: 5px;
    padding: 3px 8px;
    font-size: 11px;
    cursor: pointer;
    transition: border-color .15s, color .15s;
  }
  .btn-refresh-all:hover { border-color: var(--accent); color: var(--text); }

  /* ── Progress banner ── */
  #progress-banner {
    display: none;
    padding: 6px 12px;
    background: var(--surface2);
    border-bottom: 1px solid var(--border);
    font-size: 11px;
    color: var(--text-muted);
    align-items: center;
    gap: 8px;
  }
  #progress-banner.visible { display: flex; }
  .progress-text { flex: 1; }
  .btn-cancel {
    background: none;
    border: 1px solid var(--border);
    color: var(--text-muted);
    border-radius: 4px;
    padding: 1px 7px;
    font-size: 10px;
    cursor: pointer;
  }
  .btn-cancel:hover { border-color: var(--bar-red); color: var(--bar-red); }

  /* ── Account list ── */
  #account-list { padding: 8px; display: flex; flex-direction: column; gap: 8px; }

  /* ── Account card ── */
  .account-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    overflow: hidden;
    position: relative;
    transition: border-color .2s, box-shadow .2s;
  }
  .account-card:hover { border-color: #484f58; }
  .card-active {
    border-color: var(--accent) !important;
    box-shadow: 0 0 0 1px var(--accent-soft), 0 0 12px var(--active-glow);
  }

  .card-header {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 10px 8px;
  }
  .avatar {
    width: 32px; height: 32px;
    border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    font-size: 11px; font-weight: 700; color: #fff;
    flex-shrink: 0;
  }
  .card-info { flex: 1; min-width: 0; }
  .card-name {
    font-size: 12px; font-weight: 600;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
  }
  .card-email {
    font-size: 10px; color: var(--text-muted);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .card-badges { display: flex; flex-direction: column; align-items: flex-end; gap: 3px; }

  .active-tag {
    font-size: 9px; font-weight: 700;
    color: var(--accent); letter-spacing: .3px;
  }
  .ag-tag {
    font-size: 9px; background: #1f2937;
    color: var(--text-muted); border-radius: 3px;
    padding: 0 4px;
  }

  .badge-status {
    font-size: 9px; font-weight: 700;
    padding: 1px 6px; border-radius: 99px;
    text-transform: uppercase; letter-spacing: .5px;
  }
  .status-active  { background: rgba(63,185,80,.15); color: #3fb950; }
  .status-low     { background: rgba(210,153,34,.15); color: #d29922; }
  .status-depleted{ background: rgba(248,81,73,.15);  color: #f85149; }
  .status-expired { background: rgba(248,81,73,.15);  color: #f85149; }
  .status-error   { background: rgba(248,81,73,.15);  color: #f85149; }

  .badge-plan {
    font-size: 9px;
    color: var(--text-muted);
    text-transform: capitalize;
  }

  /* ── Card body ── */
  .card-body { padding: 0 10px 6px; }

  .model-row {
    display: flex; align-items: center; gap: 8px;
    margin-bottom: 4px;
  }
  .model-label {
    flex: 1;
    min-width: 0;
    font-size: 10px; color: var(--text-muted);
    display: flex; align-items: center; gap: 6px;
  }
  .model-name-text {
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    flex: 1;
  }
  .bar-pct {
    font-size: 10px;
    font-weight: 600;
    color: var(--text);
    width: 32px; text-align: right; flex-shrink: 0;
  }
  .reset-time {
    color: var(--text-muted);
    font-size: 9px;
    opacity: .65;
    flex-shrink: 0;
    margin-left: auto;
  }
  .pin-dot { color: var(--accent); font-size: 10px; }

  .credit-row {
    display: flex; justify-content: space-between;
    font-size: 10px; color: var(--text-muted);
    margin-bottom: 2px;
  }
  .credit-val { color: var(--text); font-weight: 600; }

  .no-data { font-size: 11px; color: var(--text-muted); padding: 6px 0; }
  .link-btn {
    background: none; border: none; color: var(--accent);
    font-size: 11px; cursor: pointer; padding: 0;
    text-decoration: underline;
  }
  .last-refresh {
    font-size: 9px; color: var(--text-muted); opacity: .6;
    text-align: right; margin-top: 4px;
  }

  /* ── Card footer ── */
  .card-footer {
    display: flex; align-items: center; gap: 4px;
    padding: 4px 8px 7px;
  }
  .btn-reauth {
    font-size: 10px;
    background: rgba(248,81,73,.12);
    border: 1px solid rgba(248,81,73,.3);
    color: #f85149;
    border-radius: 4px;
    padding: 2px 7px;
    cursor: pointer;
    margin-right: auto;
    transition: background .15s;
  }
  .btn-reauth:hover { background: rgba(248,81,73,.22); }
  .btn-icon {
    background: transparent;
    border: 1px solid var(--border);
    color: var(--text-muted);
    border-radius: 4px;
    padding: 2px 7px;
    font-size: 12px;
    cursor: pointer;
    transition: border-color .15s, color .15s;
  }
  .btn-icon:hover { border-color: #484f58; color: var(--text); }
  .btn-danger:hover { border-color: var(--bar-red); color: var(--bar-red); }

  /* ── Card loading overlay ── */
  .card-loading {
    position: absolute; inset: 0;
    background: rgba(22,27,34,.75);
    backdrop-filter: blur(1px);
    display: flex; align-items: center; justify-content: center;
  }
  .spinner {
    width: 18px; height: 18px;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    animation: spin .7s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }

  /* ── Empty state ── */
  .empty-state {
    text-align: center;
    padding: 48px 24px;
  }
  .empty-icon { font-size: 40px; margin-bottom: 12px; opacity: .5; }
  .empty-title { font-size: 14px; font-weight: 600; margin-bottom: 6px; }
  .empty-sub { font-size: 11px; color: var(--text-muted); margin-bottom: 20px; }
  .btn-add-empty {
    background: var(--accent);
    color: #fff;
    border: none;
    border-radius: 6px;
    padding: 8px 20px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: opacity .15s;
  }
  .btn-add-empty:hover { opacity: .85; }
</style>
</head>
<body>
<!-- Header -->
<div class="header">
  <span class="header-title">Quota Monitor</span>
  ${accountCount > 0 ? `<span class="header-count">${accountCount}</span>` : ''}
  <button class="btn-refresh-all" onclick="refreshAll()" title="Refresh all accounts">⟳</button>
  <button class="btn-header" onclick="addAccount()">+ Add</button>
</div>

<!-- Progress banner -->
<div id="progress-banner">
  <span class="progress-text" id="progress-text">Refreshing…</span>
  <button class="btn-cancel" onclick="cancelRefresh()">Cancel</button>
</div>

<!-- Account list -->
<div id="account-list">
  ${cardsHtml}
</div>

<script>
(function() {
  const vscode = acquireVsCodeApi();

  function post(msg) { vscode.postMessage(msg); }

  window.addAccount    = () => post({ command: 'addAccount' });
  window.refreshAll    = () => post({ command: 'refreshAccounts' });
  window.cancelRefresh = () => post({ command: 'cancelRefresh' });
  window.refreshSingle = (email) => post({ command: 'refreshSingleAccount', email });
  window.deleteAccount = (email) => post({ command: 'deleteAccount', email });
  window.reAuth        = (email) => post({ command: 'reAuthenticate', email });

  // ── Handle messages from the extension ──
  window.addEventListener('message', e => {
    const msg = e.data;
    switch (msg.command) {
      case 'refreshStarted':
        document.getElementById('progress-banner').classList.add('visible');
        document.getElementById('progress-text').textContent = 'Refreshing ' + (msg.totalAccounts || '') + ' account(s)…';
        break;

      case 'accountRefreshStart':
        const loading = document.getElementById('loading-' + msg.email);
        if (loading) { loading.style.display = 'flex'; }
        break;

      case 'accountRefreshDone':
        const loadingDone = document.getElementById('loading-' + msg.email);
        if (loadingDone) { loadingDone.style.display = 'none'; }
        if (msg.html) {
          const oldCard = document.getElementById('card-' + msg.email);
          if (oldCard) {
            const tmp = document.createElement('div');
            tmp.innerHTML = msg.html.trim();
            const newCard = tmp.firstElementChild;
            if (newCard) { oldCard.replaceWith(newCard); }
          }
        }
        break;

      case 'refreshFinished':
        document.getElementById('progress-banner').classList.remove('visible');
        break;
    }
  });
})();
</script>
</body>
</html>`;
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escAttr(s: string): string {
  return s.replace(/'/g, '&#39;').replace(/"/g, '&quot;');
}

function avatarColor(email: string): string {
  const palette = [
    '#7c3aed','#4f46e5','#0891b2','#0d9488','#059669',
    '#d97706','#dc2626','#9333ea','#2563eb','#16a34a',
  ];
  let hash = 0;
  for (const c of email) { hash = ((hash << 5) - hash + c.charCodeAt(0)) | 0; }
  return palette[Math.abs(hash) % palette.length];
}

function timeSince(iso: string): string {
  try {
    const diff = Date.now() - new Date(iso).getTime();
    const min = Math.floor(diff / 60000);
    if (min < 1) { return 'just now'; }
    if (min < 60) { return `${min}m ago`; }
    const h = Math.floor(min / 60);
    if (h < 24) { return `${h}h ago`; }
    return `${Math.floor(h / 24)}d ago`;
  } catch {
    return '';
  }
}
