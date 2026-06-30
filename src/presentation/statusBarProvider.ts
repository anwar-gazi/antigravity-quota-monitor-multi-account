import * as vscode from 'vscode';
import { AccountRepository } from '../infrastructure/storage/accountRepository';
import { AccountService } from '../features/accounts/accountService';
import { StoredAccount, NormalisedModel, NormalisedCredit, BalanceMap } from '../types';

/**
 * Status bar item showing the active Antigravity account's quota summary.
 * Updates whenever accounts change.
 */
export class StatusBarProvider {
  private readonly item: vscode.StatusBarItem;

  constructor(
    private readonly accountRepo: AccountRepository,
    private readonly accountService: AccountService,
  ) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.command = 'antigravityQuota.openPanel';
    this.update();
  }

  async update() {
    const activeEmail = await this.accountService.getActiveAntigravityEmail();
    if (activeEmail === undefined) {
      // DB read error — preserve current state
      return;
    }

    if (!activeEmail) {
      this.item.text = '$(hubot) Quota';
      this.item.tooltip = 'Antigravity Quota Monitor — click to open panel';
      this.item.backgroundColor = undefined;
      this.item.show();
      return;
    }

    const accounts = await this.accountRepo.getAllAccounts();
    const active = accounts.find(a => a.email.toLowerCase() === activeEmail.toLowerCase());
    if (!active) {
      this.item.text = '$(hubot) Quota';
      this.item.tooltip = 'Active Antigravity account not in quota monitor. Add it via the sidebar.';
      this.item.backgroundColor = undefined;
      this.item.show();
      return;
    }

    const displayName = active.alias || active.email.split('@')[0];
    const { models, credits } = this.filterBalances(active.balances);

    let creditsText = '—';
    if (models.length > 0 || credits.length > 0) {
      const allVals = [
        ...credits.map(c => c.value.toLocaleString()),
        ...models.map(m => `${m.value}%`),
      ];
      creditsText = allVals.slice(0, 3).join(' · ');
      if (allVals.length > 3) { creditsText += '…'; }
    }

    this.item.text = `$(hubot) ${displayName} | ${creditsText}`;

    // Tooltip: detailed breakdown
    const lines: string[] = [`Account: ${active.email}`];
    for (const c of credits) {
      lines.push(`  💳 ${c.key}: ${c.value.toLocaleString()}`);
    }
    for (const m of models) {
      const reset = m.resetTime
        ? ` (resets ${new Date(m.resetTime).toLocaleDateString()})`
        : '';
      lines.push(`  🤖 ${m.key}: ${m.value}%${reset}`);
    }
    lines.push('');
    lines.push('Click to open Quota Monitor panel');
    this.item.tooltip = lines.join('\n');

    // Color coding
    if (['depleted', 'error', 'token_expired'].includes(active.status)) {
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    } else if (active.status === 'low_balance') {
      this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    } else {
      this.item.backgroundColor = undefined;
    }

    this.item.show();
  }

  private filterBalances(balances: BalanceMap): { models: NormalisedModel[]; credits: NormalisedCredit[] } {
    const credits: NormalisedCredit[] = [];
    const modelMap = new Map<string, NormalisedModel>();

    for (const [k, v] of Object.entries(balances)) {
      if (!k) { continue; }
      const lower = k.toLowerCase();
      if (typeof v === 'object' && v !== null && 'value' in v) {
        // Skip noise: chat*, tap*, tab*, gemini-2.5, lite models
        if (lower.startsWith('chat') || lower.startsWith('tap') || lower.startsWith('tab')) { continue; }
        if (lower.includes('gemini-2.5')) { continue; }
        if (/[-_\s]?lite$/i.test(lower)) { continue; }

        const friendly = getFriendlyName(k);
        if (friendly && !modelMap.has(friendly)) {
          modelMap.set(friendly, { key: friendly, value: v.value, resetTime: v.resetTime });
        }
      } else if (typeof v === 'number') {
        credits.push({ key: k, value: v });
      }
    }

    const models = Array.from(modelMap.values())
      .sort((a, b) => b.value - a.value);

    return { models, credits };
  }

  dispose() {
    this.item.dispose();
  }
}

/** Maps raw model IDs to friendly display names */
function getFriendlyName(key: string): string | null {
  const k = key.toLowerCase();
  if (k.includes('claude-sonnet')) { return 'Claude Sonnet'; }
  if (k.includes('claude-opus')) { return 'Claude Opus'; }
  if (k.includes('claude-haiku')) { return 'Claude Haiku'; }
  if (k.includes('gemini-2.0-flash')) { return 'Gemini 2.0 Flash'; }
  if (k.includes('gemini-1.5-pro')) { return 'Gemini 1.5 Pro'; }
  if (k.includes('gemini-1.5-flash')) { return 'Gemini 1.5 Flash'; }
  if (k.includes('gemini-exp') || k.includes('gemini-2.5-pro')) { return 'Gemini Exp'; }
  if (k.includes('gpt')) { return 'GPT'; }
  // Return as-is for unknown models (stripped of suffix noise)
  return key.replace(/-(low|high|med|medium)$/i, '');
}
