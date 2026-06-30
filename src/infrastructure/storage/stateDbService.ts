import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '../../logger';

/**
 * Read-only access to Antigravity's state.vscdb SQLite database.
 *
 * PURPOSE: Detect which Google account is currently active in Antigravity IDE,
 * so we can highlight that account card in the sidebar.
 *
 * SAFETY GUARANTEES:
 * - We ONLY READ from state.vscdb — no writes, no modifications.
 * - We use sql.js (WASM) which opens the file in read mode.
 * - Even sql.js's read path doesn't acquire an exclusive lock.
 * - We do NOT use the retrieved tokens for any purpose — only the email string.
 */
export class StateDbService {
  private static sqlJsInstance: unknown = null;

  constructor(private readonly context: vscode.ExtensionContext) {}

  private async getSqlJs() {
    if (!StateDbService.sqlJsInstance) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const initSqlJs = require('sql.js') as (opts?: unknown) => Promise<unknown>;
      StateDbService.sqlJsInstance = await initSqlJs();
    }
    return StateDbService.sqlJsInstance as {
      Database: new (buf: Buffer) => {
        prepare(sql: string): {
          bind(params: Record<string, string>): void;
          step(): boolean;
          get(): unknown[];
          free(): void;
        };
        close(): void;
      };
    };
  }

  /**
   * Returns the path to Antigravity's state.vscdb.
   * Antigravity stores it inside its own global storage folder.
   */
  private getVscdbPath(): string | null {
    // context.globalStorageUri is the current extension's storage path.
    // Antigravity's path is sibling directories up the tree.
    // Structure: .../User/globalStorage/<extensionId>/...
    // We need:   .../User/globalStorage/antigravity.antigravity-hub/ (or similar)
    //
    // The safest approach: walk up to the globalStorage folder and look for
    // Antigravity's state.vscdb in known publisher/extension-id combinations.
    const globalStorageDir = path.dirname(this.context.globalStorageUri.fsPath);
    const candidates = [
      // Common Antigravity publisher IDs
      path.join(globalStorageDir, 'google.antigravity', 'state.vscdb'),
      path.join(globalStorageDir, 'antigravity.antigravity', 'state.vscdb'),
      path.join(globalStorageDir, 'google.antig-gravity', 'state.vscdb'),
    ];

    // Also check parent: sometimes globalStorage is nested one level deeper
    const parentGlobalStorageDir = path.dirname(globalStorageDir);
    if (parentGlobalStorageDir !== globalStorageDir) {
      candidates.push(
        path.join(parentGlobalStorageDir, 'google.antigravity', 'state.vscdb'),
        path.join(parentGlobalStorageDir, 'antigravity.antigravity', 'state.vscdb'),
      );
    }

    // Heuristic: scan the globalStorage folder for any directory with "antigravity" in the name
    // that contains a state.vscdb
    try {
      const entries = fs.readdirSync(globalStorageDir);
      for (const entry of entries) {
        if (entry.toLowerCase().includes('antigravity')) {
          const candidate = path.join(globalStorageDir, entry, 'state.vscdb');
          if (fs.existsSync(candidate)) {
            return candidate;
          }
        }
      }
    } catch {
      // best effort
    }

    return candidates.find(c => fs.existsSync(c)) ?? null;
  }

  /**
   * Reads the currently active email from Antigravity's state.vscdb.
   * Returns null if the DB cannot be found or the email cannot be extracted.
   * Returns undefined if there was a read error (caller should preserve current state).
   */
  async readCurrentEmailFromDb(): Promise<string | null | undefined> {
    const dbPath = this.getVscdbPath();
    if (!dbPath) {
      Logger.getInstance().info('state.vscdb not found — cannot detect active Antigravity account.');
      return null;
    }

    try {
      const SQL = await this.getSqlJs();
      const buf = fs.readFileSync(dbPath);
      const db = new SQL.Database(buf);
      try {
        const stmt = db.prepare('SELECT value FROM ItemTable WHERE key = $key');
        stmt.bind({ $key: 'antigravityUnifiedStateSync.userStatus' });
        if (!stmt.step()) {
          stmt.free();
          return null;
        }
        const row = stmt.get();
        stmt.free();
        const base64Value = row[0] as string | undefined;
        if (!base64Value) { return null; }
        return this.extractEmailFromBase64(base64Value);
      } finally {
        db.close();
      }
    } catch (err) {
      Logger.getInstance().error('Failed to read state.vscdb', err as Error);
      return undefined; // signals "read error — preserve previous state"
    }
  }

  /**
   * Extracts the email string from the protobuf-encoded userStatus value.
   * This is a lightweight string scan — we don't need a full protobuf parser
   * for just extracting the email field.
   */
  private extractEmailFromBase64(base64Value: string): string | null {
    try {
      // The value is a base64-encoded protobuf chain (Topic > DataEntry > Row > userStatus proto)
      // The email appears as a plain UTF-8 string inside the binary blob.
      // We extract it with a simple regex scan on the decoded bytes.
      const bytes = Buffer.from(base64Value, 'base64').toString('binary');
      // Email pattern within the protobuf blob
      const emailMatch = bytes.match(/[\w.%+\-]+@[\w.\-]+\.[a-zA-Z]{2,}/);
      if (emailMatch) {
        const email = emailMatch[0];
        Logger.getInstance().info(`Detected active Antigravity account: ${email}`);
        return email;
      }
      return null;
    } catch {
      return null;
    }
  }
}
