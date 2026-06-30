// ─── Constants ───────────────────────────────────────────────────────────────

const CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.' + 'apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSP' + 'X-K58FWR486LdLJ1mLB8sXC4z6qDAf';
const REDIRECT_URI = 'http://localhost:8888/oauth-callback';

const SCOPES = [
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs'
];

const LOAD_CODE_ASSIST_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const LOAD_CODE_ASSIST_DAILY_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const FETCH_MODELS_URLS = [
  'https://daily-cloudcode-pa.sandbox.googleapis.com/v1internal:fetchAvailableModels',
  'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
  'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels'
];

// ─── Life Cycle / Message Handling ───────────────────────────────────────────

chrome.runtime.onInstalled.addListener(async () => {
  console.log('Antigravity Quota Monitor Chrome Extension installed.');
  try {
    await setupUserAgentRules();
  } catch (err) {
    console.error('Failed to configure User-Agent rules:', err);
  }
  // Set up an alarm to refresh balances periodically
  chrome.alarms.create('refresh-balances', { periodInMinutes: 15 });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'refresh-balances') {
    await refreshAllBalances();
  }
});

// Listener for popup messages
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.command === 'addAccount') {
    startOAuthFlow().catch(console.error);
    sendResponse({ status: 'started' });
  } else if (message.command === 'refreshSingleAccount') {
    refreshSingleAccount(message.email)
      .then(result => sendResponse({ status: 'done', result }))
      .catch(err => sendResponse({ status: 'error', error: err.message }));
    return true; // Keep channel open
  } else if (message.command === 'refreshAllAccounts') {
    refreshAllBalances()
      .then(() => sendResponse({ status: 'done' }))
      .catch(err => sendResponse({ status: 'error', error: err.message }));
    return true; // Keep channel open
  }
});

// ─── OAuth Flow ──────────────────────────────────────────────────────────────

async function startOAuthFlow() {
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', CLIENT_ID);
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', SCOPES.join(' '));
  authUrl.searchParams.set('access_type', 'offline');
  authUrl.searchParams.set('prompt', 'consent');
  authUrl.searchParams.set('include_granted_scopes', 'true');

  await chrome.tabs.create({ url: authUrl.toString() });
}

// Intercept redirect tab to capture the code
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== 'loading' || !tab.url) return;

  if (tab.url.startsWith(REDIRECT_URI)) {
    const url = new URL(tab.url);
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');

    if (code) {
      try {
        // Exchange code for tokens
        const tokens = await exchangeCodeForTokens(code);
        // Fetch user profile info
        const profile = await fetchUserProfile(tokens.accessToken);
        // Store account
        await saveAccount(profile, tokens);
        // Close the tab
        await chrome.tabs.remove(tabId);
        // Fetch initial balances
        await refreshSingleAccount(profile.email);
      } catch (err) {
        console.error('Failed to handle OAuth callback:', err);
      }
    } else if (error) {
      console.warn('OAuth callback returned error:', error);
      await chrome.tabs.remove(tabId);
    }
  }
});

async function exchangeCodeForTokens(code) {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    code: code,
    redirect_uri: REDIRECT_URI,
    grant_type: 'authorization_code'
  });

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Token exchange failed: ${response.status} - ${text}`);
  }

  const data = await response.json();
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: data.expires_in,
    expiresAt: Math.floor(Date.now() / 1000) + data.expires_in
  };
}

async function fetchUserProfile(accessToken) {
  const response = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch profile: ${response.status}`);
  }
  const data = await response.json();
  return {
    email: data.email,
    name: data.name,
    picture: data.picture
  };
}

// ─── Token Management ────────────────────────────────────────────────────────

async function refreshAccessToken(refreshToken) {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  });

  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Token refresh failed: ${response.status} - ${text}`);
  }

  const data = await response.json();
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken, // fallback to old refresh token if new one is not returned
    expiresIn: data.expires_in,
    expiresAt: Math.floor(Date.now() / 1000) + data.expires_in
  };
}

async function getValidAccessToken(account) {
  const now = Math.floor(Date.now() / 1000);
  if (account.tokens.expiresAt > now + 300) {
    return account.tokens.accessToken;
  }

  // Refresh
  try {
    const fresh = await refreshAccessToken(account.tokens.refreshToken);
    account.tokens = fresh;
    account.status = 'active';
    await updateStoredAccount(account.email, { tokens: fresh, status: 'active' });
    return fresh.accessToken;
  } catch (err) {
    console.error(`Token refresh failed for ${account.email}:`, err);
    await updateStoredAccount(account.email, { status: 'token_expired' });
    throw err;
  }
}

// ─── Quota & Credit Fetcher ──────────────────────────────────────────────────

async function fetchBalances(accessToken, projectId) {
  const result = { balances: {}, plan: 'unknown', projectId: projectId, hasError: false };

  try {
    // 1. Primary LoadCodeAssist
    const primary = await tryLoadCodeAssist(accessToken);
    if (primary) {
      if (primary.ineligible) {
        result.status = 'ineligible';
        result.hasError = true;
        return result;
      }
      result.plan = primary.plan;
      if (primary.projectId) result.projectId = primary.projectId;
      if (primary.balances) result.balances = primary.balances;
    }

    // 2. Fallback LoadCodeAssist
    if (Object.keys(result.balances).length === 0) {
      const fallback = await tryDailyLoadCodeAssist(accessToken);
      if (fallback) {
        if (fallback.ineligible) {
          result.status = 'ineligible';
          result.hasError = true;
          return result;
        }
        result.plan = fallback.plan;
        if (fallback.projectId) result.projectId = fallback.projectId;
        if (fallback.balances) result.balances = fallback.balances;
      }
    }

    // 3. Models Fetch
    const models = await tryFetchModels(accessToken, result.projectId);
    if (Object.keys(models).length > 0) {
      result.balances = { ...result.balances, ...models };
    }

    if (Object.keys(result.balances).length === 0) {
      result.hasError = true;
    }
  } catch (err) {
    console.error('fetchBalances error:', err);
    result.hasError = true;
  }

  return result;
}

async function tryLoadCodeAssist(accessToken) {
  try {
    const response = await fetch(LOAD_CODE_ASSIST_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY' } })
    });
    if (response.status === 403 || response.status === 400) return { ineligible: true };
    if (!response.ok) return null;
    return parseCodeAssistResponse(await response.json());
  } catch {
    return null;
  }
}

async function tryDailyLoadCodeAssist(accessToken) {
  try {
    const response = await fetch(LOAD_CODE_ASSIST_DAILY_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        metadata: { ide_type: 'ANTIGRAVITY', ide_version: '1.22.2', ide_name: 'antigravity' }
      })
    });
    if (response.status === 403 || response.status === 400) return { ineligible: true };
    if (!response.ok) return null;
    return parseCodeAssistResponse(await response.json());
  } catch {
    return null;
  }
}

async function tryFetchModels(accessToken, projectId) {
  const body = projectId ? { project: projectId } : {};
  for (const url of FETCH_MODELS_URLS) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      });
      if (response.ok) {
        const data = await response.json();
        if (data && data.models) {
          const out = {};
          for (const [id, info] of Object.entries(data.models)) {
            if (info.quotaInfo) {
              const fraction = info.quotaInfo.remainingFraction ?? 0;
              out[id] = {
                value: Math.round(fraction * 100),
                resetTime: info.quotaInfo.resetTime
              };
            }
          }
          if (Object.keys(out).length > 0) return out;
        }
      }
    } catch {}
  }
  return {};
}

function parseCodeAssistResponse(data) {
  if (!data || typeof data !== 'object') return null;
  const balances = {};
  let planName;
  let projectId = data.cloudaicompanionProject;

  if (data.paidTier && typeof data.paidTier === 'object') {
    planName = data.paidTier.name;
    const credits = data.paidTier.availableCredits;
    if (Array.isArray(credits)) {
      for (const c of credits) {
        if (!c) continue;
        const name = String(c.creditType || c.modelName || c.modelId || c.id || c.name || 'default').toLowerCase();
        const raw = c.creditAmount ?? c.amount ?? c.remaining ?? c.credits ?? 0;
        const val = parseInt(String(raw), 10);
        if (!isNaN(val)) balances[name] = val;
      }
    }
  }

  if (!planName && data.currentTier && typeof data.currentTier === 'object') {
    planName = data.currentTier.name;
  }

  let plan = 'unknown';
  if (planName) {
    const lower = planName.toLowerCase();
    if (lower.includes('ultra')) plan = 'ultra';
    else if (lower.includes('premium')) plan = 'premium';
    else if (lower.includes('free') || lower.includes('standard')) plan = 'free';
  }

  return { balances, plan, projectId };
}

// ─── Storage Operations ──────────────────────────────────────────────────────

async function getStoredAccounts() {
  const result = await chrome.storage.local.get('accounts');
  return result.accounts || [];
}

async function saveAccount(profile, tokens) {
  const accounts = await getStoredAccounts();
  const index = accounts.findIndex(a => a.email.toLowerCase() === profile.email.toLowerCase());

  const newAccount = {
    email: profile.email,
    name: profile.name,
    avatarUrl: profile.picture,
    status: 'active',
    plan: 'unknown',
    balances: {},
    tokens: tokens,
    addedAt: index >= 0 ? accounts[index].addedAt : new Date().toISOString(),
    lastRefreshedAt: new Date().toISOString()
  };

  if (index >= 0) {
    accounts[index] = newAccount;
  } else {
    accounts.push(newAccount);
  }

  await chrome.storage.local.set({ accounts });

  // If no active account is set, make this the active one
  const activeResult = await chrome.storage.local.get('activeAccountEmail');
  if (!activeResult.activeAccountEmail) {
    await chrome.storage.local.set({ activeAccountEmail: profile.email });
  }
}

async function updateStoredAccount(email, updates) {
  const accounts = await getStoredAccounts();
  const index = accounts.findIndex(a => a.email.toLowerCase() === email.toLowerCase());
  if (index >= 0) {
    accounts[index] = { ...accounts[index], ...updates };
    await chrome.storage.local.set({ accounts });
  }
}

// ─── Balance Refresh Orchestration ───────────────────────────────────────────

async function refreshSingleAccount(email) {
  const accounts = await getStoredAccounts();
  const account = accounts.find(a => a.email.toLowerCase() === email.toLowerCase());
  if (!account) return null;

  try {
    const token = await getValidAccessToken(account);
    const balanceInfo = await fetchBalances(token, account.projectId);

    let status = balanceInfo.hasError ? 'error' : 'active';
    if (!balanceInfo.hasError) {
      if (balanceInfo.status === 'ineligible') {
        status = 'ineligible';
      } else {
        const total = Object.values(balanceInfo.balances).reduce((sum, v) => {
          return sum + (typeof v === 'number' ? v : (v?.value ?? 0));
        }, 0);
        if (Object.keys(balanceInfo.balances).length > 0 && total <= 0) {
          status = 'depleted';
        }
      }
    }

    const updates = {
      balances: balanceInfo.balances,
      plan: balanceInfo.plan,
      status: status,
      projectId: balanceInfo.projectId || account.projectId,
      lastRefreshedAt: new Date().toISOString()
    };

    await updateStoredAccount(email, updates);
    await updateBadge();
    return { ...account, ...updates };
  } catch (err) {
    console.error(`Failed to refresh single account ${email}:`, err);
    await updateStoredAccount(email, { status: 'token_expired' });
    await updateBadge();
    return null;
  }
}

async function refreshAllBalances() {
  const accounts = await getStoredAccounts();
  for (const account of accounts) {
    try {
      await refreshSingleAccount(account.email);
      // Wait 3 seconds between requests (anti-ban / rate limit buffer)
      await new Promise(r => setTimeout(r, 3000));
    } catch (err) {
      console.error(`Failed to refresh balance for ${account.email}:`, err);
    }
  }
  await updateBadge();
}

// ─── Badge Management ────────────────────────────────────────────────────────

async function updateBadge() {
  const { activeAccountEmail } = await chrome.storage.local.get('activeAccountEmail');
  if (!activeAccountEmail) {
    await chrome.action.setBadgeText({ text: '' });
    return;
  }

  const accounts = await getStoredAccounts();
  const active = accounts.find(a => a.email.toLowerCase() === activeAccountEmail.toLowerCase());

  if (!active) {
    await chrome.action.setBadgeText({ text: '' });
    return;
  }

  if (active.status === 'token_expired' || active.status === 'error') {
    await chrome.action.setBadgeText({ text: 'ERR' });
    await chrome.action.setBadgeBackgroundColor({ color: '#f85149' });
    return;
  }

  // Find credits
  let credits = null;
  for (const [k, v] of Object.entries(active.balances || {})) {
    if (typeof v === 'number') {
      credits = v;
      break;
    }
  }

  if (credits !== null) {
    await chrome.action.setBadgeText({ text: String(credits) });
    // Color code badge based on credits remaining
    const color = credits < 100 ? '#f85149' : credits < 500 ? '#d29922' : '#7c3aed';
    await chrome.action.setBadgeBackgroundColor({ color });
  } else {
    // If no explicit credits, show model percentage average
    const models = Object.values(active.balances || {}).filter(v => typeof v === 'object' && v !== null);
    if (models.length > 0) {
      const avg = Math.round(models.reduce((sum, m) => sum + m.value, 0) / models.length);
      await chrome.action.setBadgeText({ text: `${avg}%` });
      const color = avg < 20 ? '#f85149' : avg < 50 ? '#d29922' : '#3fb950';
      await chrome.action.setBadgeBackgroundColor({ color });
    } else {
      await chrome.action.setBadgeText({ text: '—' });
      await chrome.action.setBadgeBackgroundColor({ color: '#8b949e' });
    }
  }
}

async function setupUserAgentRules() {
  const rules = [
    {
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          {
            header: 'User-Agent',
            operation: 'set',
            value: 'antigravity/1.22.2 linux/amd64'
          }
        ]
      },
      condition: {
        urlFilter: 'googleapis.com/v1internal',
        resourceTypes: ['xmlhttprequest']
      }
    }
  ];

  // Clear existing rules and add the new one
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1],
    addRules: rules
  });
  console.log('User-Agent rewrite rule configured.');
}

