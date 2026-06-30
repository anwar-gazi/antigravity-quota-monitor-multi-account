/**
 * Calls Antigravity's local language-server RPC endpoint to fetch account
 * status, then normalizes it into the QuotaSnapshot shape the UI consumes.
 *
 * The raw response shape (camelCase via the proto-to-JSON gateway):
 *
 * {
 *   userStatus: {
 *     planStatus: {
 *       planInfo: { monthlyPromptCredits: number, ... },
 *       availablePromptCredits: number
 *     },
 *     cascadeModelConfigData: {
 *       clientModelConfigs: [
 *         {
 *           label: string,
 *           modelOrAlias: { model: string },
 *           quotaInfo: { remainingFraction?: number, resetTime?: string }
 *         }, ...
 *       ]
 *     }
 *   }
 * }
 */

import * as https from 'https';
import {ConnectionInfo, ModelQuota, PromptCredits, QuotaSnapshot} from './types';
import {log} from './logger';

function request(conn: ConnectionInfo, path: string, body: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port: conn.port,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          'Connect-Protocol-Version': '1',
          'X-Codeium-Csrf-Token': conn.csrfToken,
        },
        rejectUnauthorized: false,
        timeout: 6000,
      },
      res => {
        let raw = '';
        res.on('data', chunk => (raw += chunk));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          try {
            resolve(JSON.parse(raw));
          } catch {
            reject(new Error('Invalid JSON in response'));
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
    req.write(data);
    req.end();
  });
}

function parseModel(raw: any): ModelQuota {
  const quota = raw.quotaInfo ?? raw.quota_info ?? {};
  const remainingFraction: number | undefined = quota.remainingFraction ?? quota.remaining_fraction;
  const resetRaw: string | undefined = quota.resetTime ?? quota.reset_time;
  const resetAt = resetRaw ? new Date(resetRaw) : new Date(0);

  return {
    label: raw.label ?? 'Unknown model',
    modelId: raw.modelOrAlias?.model ?? raw.model_or_alias?.model ?? raw.label ?? 'unknown',
    remainingPercent: remainingFraction !== undefined ? remainingFraction * 100 : undefined,
    isExhausted: remainingFraction === 0,
    resetAt,
    resetInMs: resetAt.getTime() - Date.now(),
  };
}

function parseCredits(userStatus: any): PromptCredits | undefined {
  const planInfo = userStatus.planStatus?.planInfo;
  const available = userStatus.planStatus?.availablePromptCredits;
  if (!planInfo || available === undefined) return undefined;

  const monthly = Number(planInfo.monthlyPromptCredits);
  if (!monthly || monthly <= 0) return undefined;

  return {
    available: Number(available),
    monthly,
    remainingPercent: (Number(available) / monthly) * 100,
  };
}

export async function fetchQuotaSnapshot(conn: ConnectionInfo): Promise<QuotaSnapshot> {
  const response = await request(conn, '/exa.language_server_pb.LanguageServerService/GetUserStatus', {
    metadata: {ideName: 'antigravity', extensionName: 'antigravity', locale: 'en'},
  });

  const userStatus = response.userStatus ?? {};
  const rawModels: any[] = userStatus.cascadeModelConfigData?.clientModelConfigs ?? [];

  log(`Got status for ${rawModels.length} model config(s)`);

  const models = rawModels.map(parseModel).sort((a, b) => a.label.localeCompare(b.label));

  return {
    fetchedAt: new Date(),
    credits: parseCredits(userStatus),
    models,
  };
}
