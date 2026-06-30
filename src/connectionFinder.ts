/**
 * Antigravity runs a local "language_server" process per window. It exposes a
 * Connect-RPC style HTTPS API on 127.0.0.1, secured with a CSRF token that is
 * passed to it on the command line. Antigravity is not Anthropic's product
 * and does not publish this API; everything below was determined by
 * inspecting the running process and is not guaranteed to stay stable across
 * Antigravity releases.
 *
 * Strategy:
 *   1. Find the language_server process for this OS/arch.
 *   2. Pull --csrf_token and --extension_server_port off its command line.
 *   3. Enumerate the TCP ports that process is actually listening on (the
 *      "extension_server_port" flag is not always the right port to call).
 *   4. Probe each candidate port with a lightweight RPC call until one
 *      responds with valid JSON.
 */

import {exec} from 'child_process';
import * as https from 'https';
import * as os from 'os';
import {promisify} from 'util';
import {ConnectionInfo} from './types';
import {log} from './logger';

const execAsync = promisify(exec);

function languageServerProcessName(): string {
  const arch = os.arch(); // 'x64' | 'arm64' | ...
  if (process.platform === 'win32') {
    return `language_server_windows_${arch === 'arm64' ? 'arm' : 'x64'}.exe`;
  }
  if (process.platform === 'darwin') {
    return `language_server_macos${arch === 'arm64' ? '_arm' : ''}`;
  }
  return `language_server_linux${arch === 'arm64' ? '_arm' : '_x64'}`;
}

function looksLikeAntigravity(commandLine: string): boolean {
  const lower = commandLine.toLowerCase();
  return /--app_data_dir\s+antigravity\b/i.test(commandLine) || lower.includes('antigravity');
}

interface RawProcessMatch {
  pid: number;
  csrfToken: string;
}

function extractFromCommandLine(pid: number, commandLine: string): RawProcessMatch | null {
  if (!looksLikeAntigravity(commandLine)) return null;
  const tokenMatch = commandLine.match(/--csrf_token[=\s]+([a-zA-Z0-9-]+)/);
  if (!tokenMatch) return null;
  return {pid, csrfToken: tokenMatch[1]};
}

async function findProcessWindows(processName: string): Promise<RawProcessMatch | null> {
  const cmd = `powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"name='${processName}'\\" | Select-Object ProcessId,CommandLine | ConvertTo-Json"`;
  const {stdout} = await execAsync(cmd);
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  const parsed = JSON.parse(trimmed);
  const candidates = Array.isArray(parsed) ? parsed : [parsed];
  for (const c of candidates) {
    if (!c.CommandLine) continue;
    const match = extractFromCommandLine(c.ProcessId, c.CommandLine);
    if (match) return match;
  }
  return null;
}

async function findProcessUnix(processName: string): Promise<RawProcessMatch | null> {
  const flag = process.platform === 'darwin' ? '-fl' : '-af';
  // LC_ALL=C avoids pgrep choking on non-UTF8 bytes in unrelated processes.
  const cmd = `LC_ALL=C pgrep ${flag} ${processName}`;
  let stdout = '';
  try {
    ({stdout} = await execAsync(cmd));
  } catch {
    // pgrep exits non-zero when nothing matches
    return null;
  }
  const lines = stdout.split('\n').filter(l => l.trim().length > 0);
  for (const line of lines) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) continue;
    const pid = parseInt(line.slice(0, spaceIdx), 10);
    const commandLine = line.slice(spaceIdx + 1);
    const match = extractFromCommandLine(pid, commandLine);
    if (match) return match;
  }
  return null;
}

async function listListeningPortsWindows(pid: number): Promise<number[]> {
  const cmd = `powershell -NoProfile -Command "Get-NetTCPConnection -OwningProcess ${pid} -State Listen | Select-Object -ExpandProperty LocalPort | ConvertTo-Json"`;
  try {
    const {stdout} = await execAsync(cmd);
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    const ports = Array.isArray(parsed) ? parsed : [parsed];
    return [...new Set(ports.filter((p: unknown) => typeof p === 'number'))] as number[];
  } catch {
    return [];
  }
}

async function listListeningPortsUnix(pid: number): Promise<number[]> {
  const ports = new Set<number>();
  try {
    if (process.platform === 'darwin') {
      const {stdout} = await execAsync(`lsof -nP -a -iTCP -sTCP:LISTEN -p ${pid}`);
      for (const line of stdout.split('\n')) {
        const m = line.match(/(?:\*|[\d.]+|\[[\da-f:]+\]):(\d+)\s+\(LISTEN\)/i);
        if (m) ports.add(parseInt(m[1], 10));
      }
    } else {
      const {stdout} = await execAsync(`ss -tlnp 2>/dev/null | grep "pid=${pid}," || true`);
      for (const line of stdout.split('\n')) {
        const m = line.match(/(?:\*|[\d.]+|\[[\da-f:]*\]):(\d+)\s/);
        if (m) ports.add(parseInt(m[1], 10));
      }
      if (ports.size === 0) {
        const {stdout: lsofOut} = await execAsync(`lsof -nP -a -iTCP -sTCP:LISTEN -p ${pid} 2>/dev/null || true`);
        for (const line of lsofOut.split('\n')) {
          const m = line.match(/(?:\*|[\d.]+|\[[\da-f:]+\]):(\d+)\s+\(LISTEN\)/i);
          if (m) ports.add(parseInt(m[1], 10));
        }
      }
    }
  } catch {
    // ignore — we'll just return whatever we have
  }
  return [...ports].sort((a, b) => a - b);
}

/** POST a minimal RPC call to see if this port is the language server's API port. */
function probePort(port: number, csrfToken: string): Promise<boolean> {
  return new Promise(resolve => {
    const body = JSON.stringify({});
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/exa.language_server_pb.LanguageServerService/GetUnleashData',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'Connect-Protocol-Version': '1',
          'X-Codeium-Csrf-Token': csrfToken,
        },
        rejectUnauthorized: false, // local language server uses a self-signed cert
        timeout: 4000,
      },
      res => {
        let data = '';
        res.on('data', chunk => (data += chunk));
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve(false);
          try {
            JSON.parse(data);
            resolve(true);
          } catch {
            resolve(false);
          }
        });
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.write(body);
    req.end();
  });
}

export async function findAntigravityConnection(): Promise<ConnectionInfo | null> {
  const processName = languageServerProcessName();
  log(`Looking for process: ${processName}`);

  let match: RawProcessMatch | null;
  try {
    match = process.platform === 'win32' ? await findProcessWindows(processName) : await findProcessUnix(processName);
  } catch (err: any) {
    log(`Process lookup failed: ${err.message}`);
    return null;
  }

  if (!match) {
    log('No running Antigravity language_server process found.');
    return null;
  }
  log(`Found candidate process PID ${match.pid}`);

  const ports = process.platform === 'win32' ? await listListeningPortsWindows(match.pid) : await listListeningPortsUnix(match.pid);
  log(`Listening ports for PID ${match.pid}: [${ports.join(', ')}]`);

  for (const port of ports) {
    if (await probePort(port, match.csrfToken)) {
      log(`Port ${port} responded successfully — using it.`);
      return {port, csrfToken: match.csrfToken};
    }
  }

  log('None of the candidate ports responded to a health check.');
  return null;
}
