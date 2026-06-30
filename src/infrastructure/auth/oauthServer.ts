import * as http from 'http';
import * as net from 'net';

const CANDIDATE_PORTS = [8888, 8889, 8890, 8891, 8892];
const CALLBACK_PATH = '/oauth-callback';
const TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

/** Checks if a port is free by trying to bind briefly */
async function isPortFree(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => { srv.close(); resolve(true); });
    srv.listen(port, '127.0.0.1');
  });
}

/**
 * Temporary local HTTP server that captures the OAuth2 redirect code.
 * Starts on the first available port from the candidate list,
 * resolves with the auth code, then self-destructs.
 */
export class OAuthServer {
  private server: http.Server | null = null;
  private port: number = 0;

  /** Starts the server. Returns the port it's listening on. */
  async start(): Promise<number> {
    for (const candidate of CANDIDATE_PORTS) {
      if (await isPortFree(candidate)) {
        this.port = candidate;
        break;
      }
    }
    if (!this.port) {
      throw new Error('No free port available for OAuth callback (tried 8888–8892).');
    }

    return new Promise((resolve, reject) => {
      this.server = http.createServer();
      this.server.once('error', reject);
      this.server.listen(this.port, '127.0.0.1', () => resolve(this.port));
    });
  }

  get redirectUri(): string {
    return `http://localhost:${this.port}${CALLBACK_PATH}`;
  }

  /**
   * Waits for Google to redirect to the callback URL and returns the auth code.
   * Times out after 5 minutes.
   */
  waitForAuthCode(): Promise<string> {
    if (!this.server) {
      return Promise.reject(new Error('OAuth server not started.'));
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.stop();
        reject(new Error('OAuth login timed out (5 minutes). Please try again.'));
      }, TIMEOUT_MS);

      this.server!.on('request', (req, res) => {
        const url = new URL(req.url || '/', `http://localhost:${this.port}`);
        if (url.pathname !== CALLBACK_PATH) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }

        const code = url.searchParams.get('code');
        const error = url.searchParams.get('error');

        // Send a friendly HTML response to close the browser tab
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><title>Antigravity Quota Monitor</title>
<style>
  body { font-family: -apple-system, sans-serif; display: flex; align-items: center;
         justify-content: center; min-height: 100vh; margin: 0;
         background: #0d1117; color: #e6edf3; text-align: center; }
  .card { background: #161b22; border: 1px solid #30363d; border-radius: 12px;
          padding: 40px 48px; max-width: 400px; }
  h2 { font-size: 1.3rem; margin: 0 0 12px; }
  p  { opacity: .7; margin: 0; font-size: .95rem; }
  .ok  { color: #3fb950; font-size: 2rem; }
  .err { color: #f85149; font-size: 2rem; }
</style></head>
<body><div class="card">
  ${error
    ? `<div class="err">✗</div><h2>Authentication Cancelled</h2><p>${error}</p>`
    : `<div class="ok">✓</div><h2>Authenticated!</h2><p>You can close this tab and return to Antigravity IDE.</p>`
  }
</div></body></html>`);

        clearTimeout(timeout);
        this.stop();

        if (code) {
          resolve(code);
        } else {
          reject(new Error(`OAuth error: ${error || 'no code received'}`));
        }
      });
    });
  }

  stop() {
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }
}
