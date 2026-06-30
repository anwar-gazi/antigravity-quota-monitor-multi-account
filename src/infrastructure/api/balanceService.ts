import { BalanceMap, BalanceResult, ModelBalance } from '../../types';
import { Logger } from '../../logger';

const LOAD_CODE_ASSIST_URL =
  'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const LOAD_CODE_ASSIST_DAILY_URL =
  'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const FETCH_MODELS_URLS = [
  'https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:fetchAvailableModels',
  'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
  'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
];

/**
 * Fetches quota and credit balances for an account from Google's internal cloud APIs.
 * Uses a 3-strategy fallback chain.
 *
 * These are the same endpoints that Antigravity's language_server calls locally —
 * we just call them directly with the account's bearer token from the cloud side.
 */
export class BalanceService {
  async getBalanceInfo(accessToken: string): Promise<BalanceResult> {
    const log = Logger.getInstance();
    const result: BalanceResult = {
      balances: {},
      plan: 'unknown',
      hasError: false,
    };

    try {
      // ── Strategy 1: Primary loadCodeAssist ──
      log.info('Fetching balances via primary loadCodeAssist...');
      const primary = await this.tryLoadCodeAssist(accessToken);
      if (primary) {
        if (primary.ineligible) {
          result.status = 'ineligible';
          result.hasError = true;
          return result;
        }
        result.plan = this.parsePlan(primary.planName);
        if (primary.projectId) { result.projectId = primary.projectId; }
        if (primary.balances && Object.keys(primary.balances).length > 0) {
          result.balances = primary.balances;
        }
      }

      // ── Strategy 2: Fallback daily loadCodeAssist ──
      if (Object.keys(result.balances).length === 0) {
        log.info('Primary loadCodeAssist returned no balances, trying daily fallback...');
        const fallback = await this.tryDailyLoadCodeAssist(accessToken);
        if (fallback) {
          if (fallback.ineligible) {
            result.status = 'ineligible';
            result.hasError = true;
            return result;
          }
          if (result.plan === 'unknown') { result.plan = this.parsePlan(fallback.planName); }
          if (!result.projectId && fallback.projectId) { result.projectId = fallback.projectId; }
          if (fallback.balances && Object.keys(fallback.balances).length > 0) {
            result.balances = fallback.balances;
          }
        }
      }

      // ── Strategy 3: fetchAvailableModels (quota percentages) ──
      log.info('Fetching per-model quota via fetchAvailableModels...');
      const modelBalances = await this.tryFetchModels(accessToken, result.projectId);
      if (Object.keys(modelBalances).length > 0) {
        result.balances = { ...result.balances, ...modelBalances };
      }

      if (Object.keys(result.balances).length === 0) {
        log.warn('No balance data returned from any API endpoint.');
        result.hasError = true;
      } else {
        log.info(`Balance fetch successful. Models: ${Object.keys(result.balances).join(', ')}`);
      }
    } catch (err) {
      log.error('Critical error in getBalanceInfo', err as Error);
      result.hasError = true;
    }

    return result;
  }

  // ─── Internal strategies ────────────────────────────────────────────────────

  private getUserAgent(): string {
    const version = '1.22.2';
    const platform = process.platform === 'win32' ? 'windows' :
                     process.platform === 'darwin' ? 'darwin' : 'linux';
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    return `antigravity/${version} ${platform}/${arch}`;
  }

  private async tryLoadCodeAssist(accessToken: string) {
    try {
      const data = await this.apiPost(LOAD_CODE_ASSIST_URL, accessToken, {
        metadata: { ideType: 'ANTIGRAVITY' },
      });
      return this.parseCodeAssistResponse(data);
    } catch (err: unknown) {
      const log = Logger.getInstance();
      const e = err as { status?: number; message?: string };
      log.info(`Primary loadCodeAssist failed: ${e.status || 'unknown'} - ${e.message || ''}`);
      if (e.status === 403 || e.status === 400) {
        return { ineligible: true } as const;
      }
      return null;
    }
  }

  private async tryDailyLoadCodeAssist(accessToken: string) {
    try {
      const data = await this.apiPost(LOAD_CODE_ASSIST_DAILY_URL, accessToken, {
        metadata: { ide_type: 'ANTIGRAVITY', ide_version: '1.22.2', ide_name: 'antigravity' },
      });
      return this.parseCodeAssistResponse(data);
    } catch (err: unknown) {
      const log = Logger.getInstance();
      const e = err as { status?: number; message?: string };
      log.info(`Daily loadCodeAssist failed: ${e.status || 'unknown'} - ${e.message || ''}`);
      if (e.status === 403 || e.status === 400) {
        return { ineligible: true } as const;
      }
      return null;
    }
  }

  private async tryFetchModels(
    accessToken: string,
    projectId?: string,
  ): Promise<BalanceMap> {
    const body = projectId ? { project: projectId } : {};
    for (const url of FETCH_MODELS_URLS) {
      try {
        const data = await this.apiPost(url, accessToken, body) as {
          models?: Record<string, {
            quotaInfo?: { remainingFraction?: number; resetTime?: string };
          }>;
        };
        if (data?.models) {
          const out: BalanceMap = {};
          for (const [id, info] of Object.entries(data.models)) {
            if (info.quotaInfo) {
              const fraction = info.quotaInfo.remainingFraction ?? 0;
              out[id] = {
                value: Math.round(fraction * 100),
                resetTime: info.quotaInfo.resetTime,
              } satisfies ModelBalance;
            }
          }
          if (Object.keys(out).length > 0) {
            Logger.getInstance().info(`fetchAvailableModels succeeded from ${url}`);
            return out;
          }
        }
      } catch (err: unknown) {
        const e = err as { status?: number; message?: string };
        Logger.getInstance().info(`fetchAvailableModels failed for ${url}: ${e.status || 'unknown'} - ${e.message || ''}`);
      }
    }
    return {};
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async apiPost(url: string, accessToken: string, body: unknown): Promise<unknown> {
    const headers: Record<string, string> = {
      'User-Agent': this.getUserAgent(),
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${accessToken}`,
    };

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      let detail = '';
      try {
        detail = await response.text();
      } catch {}
      const err: { status: number; message?: string } = {
        status: response.status,
        message: `API error ${response.status} from ${url}. Details: ${detail}`,
      };
      throw err;
    }

    return response.json();
  }

  private parseCodeAssistResponse(data: unknown): {
    balances?: BalanceMap;
    planName?: string;
    projectId?: string;
    ineligible?: boolean;
  } | null {
    if (!data || typeof data !== 'object') { return null; }
    const d = data as Record<string, unknown>;
    const balances: BalanceMap = {};
    let planName: string | undefined;

    // Extract credits from paidTier
    if (d.paidTier && typeof d.paidTier === 'object') {
      const tier = d.paidTier as Record<string, unknown>;
      planName = tier.name as string | undefined;
      const credits = tier.availableCredits;
      if (Array.isArray(credits)) {
        for (const c of credits) {
          if (!c || typeof c !== 'object') { continue; }
          const cr = c as Record<string, unknown>;
          const name = String(
            cr.creditType || cr.modelName || cr.modelId || cr.id || cr.name || 'default'
          ).toLowerCase();
          const raw = cr.creditAmount ?? cr.amount ?? cr.remaining ?? cr.credits ?? 0;
          const val = parseInt(String(raw), 10);
          if (!isNaN(val)) { balances[name] = val; }
        }
      }
    }

    // Fallback for plan name from currentTier
    if (!planName && d.currentTier && typeof d.currentTier === 'object') {
      planName = (d.currentTier as Record<string, unknown>).name as string | undefined;
    }

    return {
      balances: Object.keys(balances).length > 0 ? balances : undefined,
      planName,
      projectId: d.cloudaicompanionProject as string | undefined,
    };
  }

  private parsePlan(name?: string): BalanceResult['plan'] {
    if (!name) { return 'unknown'; }
    const lower = name.toLowerCase();
    if (lower.includes('ultra')) { return 'ultra'; }
    if (lower.includes('premium')) { return 'premium'; }
    if (lower.includes('free') || lower.includes('standard')) { return 'free'; }
    return 'unknown';
  }
}
