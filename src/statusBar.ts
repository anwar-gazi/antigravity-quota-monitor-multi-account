import * as vscode from 'vscode';
import {QuotaSnapshot, ModelQuota} from './types';

function formatDuration(ms: number): string {
  if (ms <= 0) return 'now';
  const mins = Math.ceil(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return `${hours}h ${remMins}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

function formatResetClock(date: Date): string {
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusIcon(model: ModelQuota): string {
  if (model.isExhausted) return '$(error)';
  if (model.remainingPercent !== undefined && model.remainingPercent < 20) return '$(warning)';
  return '$(check)';
}

function progressBar(percent: number, width = 10): string {
  const filled = Math.round((Math.max(0, Math.min(100, percent)) / 100) * width);
  return '▓'.repeat(filled) + '░'.repeat(width - filled);
}

export class StatusBar implements vscode.Disposable {
  private item: vscode.StatusBarItem;
  private lastSnapshot?: QuotaSnapshot;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.command = 'antigravityQuota.showDetails';
    this.item.text = '$(rocket) Quota';
    this.item.show();
  }

  showLoading(): void {
    this.item.text = '$(sync~spin) Quota';
    this.item.tooltip = 'Detecting Antigravity…';
    this.item.backgroundColor = undefined;
    this.item.show();
  }

  showError(message: string): void {
    this.item.text = '$(error) Quota';
    this.item.tooltip = message;
    this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    this.item.show();
  }

  update(snapshot: QuotaSnapshot, pinnedModelIds: string[], showCredits: boolean): void {
    this.lastSnapshot = snapshot;
    const parts: string[] = [];

    if (showCredits && snapshot.credits) {
      const pct = snapshot.credits.remainingPercent;
      const icon = pct < 20 ? '$(warning)' : '$(check)';
      parts.push(`${icon} ${snapshot.credits.available.toLocaleString()}/${snapshot.credits.monthly.toLocaleString()}`);
    }

    const pinned = snapshot.models.filter(m => pinnedModelIds.includes(m.modelId));
    for (const m of pinned) {
      const pct = m.remainingPercent !== undefined ? `${m.remainingPercent.toFixed(0)}%` : 'N/A';
      parts.push(`${statusIcon(m)} ${m.label}: ${pct}`);
    }

    this.item.text = parts.length > 0 ? parts.join('  ') : '$(rocket) Quota';
    this.item.tooltip = 'Click for full Antigravity quota details';
    this.item.backgroundColor = undefined;
    this.item.show();
  }

  /** Quick-pick details view: every model's remaining %, reset time, and credits. */
  async showDetails(getPinned: () => string[], togglePinned: (modelId: string) => Promise<void>): Promise<void> {
    const snapshot = this.lastSnapshot;
    const pick = vscode.window.createQuickPick<vscode.QuickPickItem & {modelId?: string}>();
    pick.title = 'Antigravity Quota';
    pick.placeholder = 'Select a model to pin/unpin it in the status bar';

    const build = (): (vscode.QuickPickItem & {modelId?: string})[] => {
      const items: (vscode.QuickPickItem & {modelId?: string})[] = [];
      const pinned = getPinned();

      if (snapshot?.credits) {
        items.push({label: 'Prompt Credits', kind: vscode.QuickPickItemKind.Separator});
        const c = snapshot.credits;
        items.push({
          label: `$(credit-card) ${c.available.toLocaleString()} / ${c.monthly.toLocaleString()} remaining`,
          description: `${progressBar(c.remainingPercent)} ${c.remainingPercent.toFixed(1)}%`,
        });
      }

      items.push({label: 'Models', kind: vscode.QuickPickItemKind.Separator});

      if (!snapshot || snapshot.models.length === 0) {
        items.push({label: '$(info) No model data yet', description: 'Waiting for the first successful refresh…'});
        return items;
      }

      for (const m of snapshot.models) {
        const pinIcon = pinned.includes(m.modelId) ? '$(check)' : '$(circle-outline)';
        const pct = m.remainingPercent;
        const pctLabel = pct !== undefined ? `${pct.toFixed(1)}%` : 'N/A';
        const bar = pct !== undefined ? progressBar(pct) : '░'.repeat(10);
        items.push({
          label: `${pinIcon} ${statusIcon(m)} ${m.label}`,
          description: `${bar} ${pctLabel}`,
          detail: `    Resets in ${formatDuration(m.resetInMs)} — ${formatResetClock(m.resetAt)}`,
          modelId: m.modelId,
        });
      }

      if (snapshot) {
        items.push({label: '', kind: vscode.QuickPickItemKind.Separator});
        items.push({label: `$(clock) Last refreshed ${snapshot.fetchedAt.toLocaleTimeString()}`});
      }

      return items;
    };

    pick.items = build();

    let active: vscode.QuickPickItem & {modelId?: string} | undefined;
    pick.onDidChangeActive(items => (active = items[0]));
    pick.onDidAccept(async () => {
      if (active?.modelId) {
        await togglePinned(active.modelId);
        pick.items = build();
      }
    });
    pick.onDidHide(() => pick.dispose());
    pick.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}
