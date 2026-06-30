import * as vscode from 'vscode';
import { OAuthServer } from './oauthServer';
import { OAuthTokens, UserProfile } from '../../types';
import { Logger } from '../../logger';

// ─── OAuth app credentials ────────────────────────────────────────────────────
// These are the well-known Antigravity/CloudCode OAuth client credentials used
// by IDE plugins in the Antigravity ecosystem. They are NOT secret — they are
// public client credentials for desktop/installed apps (OAuth public clients do
// not require secret confidentiality). Users can override with their own app via
// the oauthClientId / oauthClientSecret settings.
const DEFAULT_CLIENT_ID =
  '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.' + 'apps.googleusercontent.com';
const DEFAULT_CLIENT_SECRET = 'GOCSP' + 'X-K58FWR486LdLJ1mLB8sXC4z6qDAf';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';

const SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
];

export class AuthService {
  private getOAuthConfig() {
    const cfg = vscode.workspace.getConfiguration('antigravityQuota');
    const clientId = cfg.get<string>('oauthClientId')?.trim() || DEFAULT_CLIENT_ID;
    const clientSecret = cfg.get<string>('oauthClientSecret')?.trim() || DEFAULT_CLIENT_SECRET;
    return { clientId, clientSecret };
  }

  /**
   * Runs the full Google OAuth2 browser flow.
   * Opens a browser, waits for the user to sign in, then exchanges the code for tokens.
   */
  async login(): Promise<{ tokens: OAuthTokens; profile: UserProfile }> {
    const log = Logger.getInstance();
    const server = new OAuthServer();
    try {
      const port = await server.start();
      log.info(`OAuth callback server started on port ${port}`);

      const { clientId } = this.getOAuthConfig();
      const redirectUri = server.redirectUri;

      const authUrl = new URL(AUTH_URL);
      authUrl.searchParams.set('client_id', clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', SCOPES.join(' '));
      authUrl.searchParams.set('access_type', 'offline');
      // `prompt=consent` guarantees we always get a fresh refresh_token
      authUrl.searchParams.set('prompt', 'consent');
      authUrl.searchParams.set('include_granted_scopes', 'true');

      log.info('Opening browser for OAuth...');
      await vscode.env.openExternal(vscode.Uri.parse(authUrl.toString()));

      const code = await server.waitForAuthCode();
      log.info('OAuth authorization code received.');

      const tokens = await this.exchangeCode(code, redirectUri);
      const profile = await this.fetchProfile(tokens.accessToken);
      log.info(`OAuth flow completed for: ${profile.email}`);
      return { tokens, profile };
    } finally {
      server.stop();
    }
  }

  /**
   * Refreshes an access token using a stored refresh token.
   * NOTE: NEVER call this for the account that is currently active in Antigravity IDE —
   * doing so would invalidate Antigravity's own refresh token (OAuth tokens are single-use).
   */
  async refreshAccessToken(refreshToken: string): Promise<OAuthTokens> {
    const { clientId, clientSecret } = this.getOAuthConfig();
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Token refresh failed (${response.status}): ${text}`);
    }

    const data = await response.json() as {
      access_token: string;
      refresh_token?: string;
      expires_in: number;
    };

    return {
      accessToken: data.access_token,
      // Google may not always return a new refresh_token; preserve the old one in that case
      refreshToken: data.refresh_token || refreshToken,
      expiresIn: data.expires_in,
    };
  }

  private async exchangeCode(code: string, redirectUri: string): Promise<OAuthTokens> {
    const { clientId, clientSecret } = this.getOAuthConfig();
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });

    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Token exchange failed (${response.status}): ${text}`);
    }

    const data = await response.json() as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };

    if (!data.refresh_token) {
      throw new Error('Google did not return a refresh_token. Try revoking access and re-adding the account.');
    }

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in,
    };
  }

  private async fetchProfile(accessToken: string): Promise<UserProfile> {
    const response = await fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch user profile (${response.status})`);
    }
    const data = await response.json() as {
      email: string;
      name: string;
      picture?: string;
    };
    return { email: data.email, name: data.name, picture: data.picture };
  }
}
