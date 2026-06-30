document.addEventListener('DOMContentLoaded', async () => {
  // ─── DOM References ────────────────────────────────────────────────────────
  const btnAddAccount = document.getElementById('btn-add-account');
  const btnRefreshAll = document.getElementById('btn-refresh-all');
  const btnAddEmpty = document.getElementById('btn-add-empty');
  const progressBanner = document.getElementById('progress-banner');
  const accountList = document.getElementById('account-list');
  const emptyState = document.getElementById('empty-state');

  // ─── Setup Event Listeners ──────────────────────────────────────────────────
  btnAddAccount.addEventListener('click', addAccount);
  btnAddEmpty.addEventListener('click', addAccount);
  btnRefreshAll.addEventListener('click', refreshAll);

  // Initial load
  await render();

  // Listen for changes in chrome.storage (updates UI live if background changes it)
  chrome.storage.onChanged.addListener(async (changes) => {
    if (changes.accounts || changes.activeAccountEmail) {
      await render();
    }
  });

  // ─── Actions ────────────────────────────────────────────────────────────────

  async function addAccount() {
    try {
      showProgress('Opening Google Sign-in...');
      chrome.runtime.sendMessage({ command: 'addAccount' });
      // The service worker opens the login page and closes it upon redirection.
      // The storage listener will trigger the render automatically.
      setTimeout(hideProgress, 4000);
    } catch (err) {
      console.error(err);
      hideProgress();
    }
  }

  async function refreshAll() {
    showProgress('Refreshing all balances...');
    btnRefreshAll.disabled = true;
    try {
      await chrome.runtime.sendMessage({ command: 'refreshAllAccounts' });
    } catch (err) {
      console.error('Refresh all failed:', err);
    } finally {
      btnRefreshAll.disabled = false;
      hideProgress();
      await render();
    }
  }

  async function refreshSingle(email) {
    showCardOverlay(email);
    try {
      await chrome.runtime.sendMessage({ command: 'refreshSingleAccount', email });
    } catch (err) {
      console.error(`Refresh failed for ${email}:`, err);
    } finally {
      hideCardOverlay(email);
      await render();
    }
  }

  async function removeAccount(email) {
    if (!confirm(`Remove "${email}" from Quota Monitor?`)) return;

    const result = await chrome.storage.local.get(['accounts', 'activeAccountEmail']);
    let accounts = result.accounts || [];
    accounts = accounts.filter(a => a.email.toLowerCase() !== email.toLowerCase());

    const updates = { accounts };
    if (result.activeAccountEmail && result.activeAccountEmail.toLowerCase() === email.toLowerCase()) {
      updates.activeAccountEmail = accounts.length > 0 ? accounts[0].email : null;
    }

    await chrome.storage.local.set(updates);

    // Tell service worker to update badge
    await updateBadgeInWorker();
    await render();
  }

  async function setActiveAccount(email) {
    await chrome.storage.local.set({ activeAccountEmail: email });
    await updateBadgeInWorker();
    await render();
  }

  async function updateBadgeInWorker() {
    // Reading active account updates the badge in background
    try {
      await chrome.runtime.sendMessage({ command: 'updateBadge' });
    } catch {}
  }

  // ─── UI Renderers ───────────────────────────────────────────────────────────

  async function render() {
    const result = await chrome.storage.local.get(['accounts', 'activeAccountEmail']);
    const accounts = result.accounts || [];
    const activeEmail = result.activeAccountEmail;

    if (accounts.length === 0) {
      accountList.style.display = 'none';
      emptyState.style.display = 'flex';
      btnRefreshAll.style.display = 'none';
      return;
    }

    accountList.style.display = 'flex';
    emptyState.style.display = 'none';
    btnRefreshAll.style.display = 'flex';

    accountList.innerHTML = '';

    // Sort: active account first
    const sorted = [...accounts].sort((a, b) => {
      const aAct = activeEmail && a.email.toLowerCase() === activeEmail.toLowerCase();
      const bAct = activeEmail && b.email.toLowerCase() === activeEmail.toLowerCase();
      return (bAct ? 1 : 0) - (aAct ? 1 : 0);
    });

    sorted.forEach(account => {
      const card = createAccountCard(account, activeEmail);
      accountList.appendChild(card);
    });
  }

  function createAccountCard(account, activeEmail) {
    const isActive = activeEmail && account.email.toLowerCase() === activeEmail.toLowerCase();
    const displayName = account.name || account.email.split('@')[0];
    const initials = avatarInitials(displayName);
    const { models, credits } = filterBalances(account.balances || {});

    const card = document.createElement('div');
    card.className = `account-card ${isActive ? 'card-active' : ''}`;
    card.id = `card-${escapeId(account.email)}`;

    const modelRowsHtml = models.map(m => {
      const resetStr = formatResetTime(m.resetTime);
      return `
        <div class="model-row">
          <div class="model-label">
            <span class="model-name-text">${escHtml(m.key)}</span>
            ${resetStr ? `<span class="reset-time">${escHtml(resetStr)}</span>` : ''}
          </div>
          <span class="bar-pct">${m.value}%</span>
        </div>
      `;
    }).join('');

    const creditRowsHtml = credits.map(c => `
      <div class="credit-row">
        <span>${escHtml(c.key)}</span>
        <span class="credit-val">${c.value.toLocaleString()}</span>
      </div>
    `).join('');

    const noData = models.length === 0 && credits.length === 0;

    card.innerHTML = `
      <div class="card-header">
        <div class="avatar" style="background: ${avatarColor(account.email)}">${escHtml(initials)}</div>
        <div class="card-info">
          <div class="card-name">
            ${escHtml(displayName)}
            ${isActive ? '<span class="active-tag">Active</span>' : ''}
          </div>
          <div class="card-email" title="${account.email}">${escHtml(account.email)}</div>
        </div>
        <div class="card-badges">
          <span class="badge-status ${statusClass(account.status)}">${statusLabel(account.status)}</span>
          ${account.plan !== 'unknown' ? `<span class="badge-plan">${escHtml(account.plan)}</span>` : ''}
        </div>
      </div>
      <div class="card-body">
        ${noData
          ? '<div class="no-data">No balance info available</div>'
          : `${modelRowsHtml}${creditRowsHtml}`
        }
        ${account.lastRefreshedAt
          ? `<div class="last-refreshed">Updated ${timeSince(account.lastRefreshedAt)}</div>`
          : ''
        }
      </div>
      <div class="card-footer">
        ${!isActive
          ? `<button class="btn-card btn-set-active" data-email="${account.email}">Show Badge</button>`
          : `<button class="btn-card btn-card-active" disabled>Badge Active</button>`
        }
        <button class="btn-card btn-refresh" data-email="${account.email}">Refresh</button>
        <button class="btn-card btn-card-danger btn-remove" data-email="${account.email}">Remove</button>
      </div>
      <div class="card-overlay" id="overlay-${escapeId(account.email)}">
        <div class="spinner"></div>
      </div>
    `;

    // Bind event listeners to card-specific buttons inside the shadow/card context
    card.querySelector('.btn-refresh').addEventListener('click', () => refreshSingle(account.email));
    card.querySelector('.btn-remove').addEventListener('click', () => removeAccount(account.email));
    
    const btnSetActive = card.querySelector('.btn-set-active');
    if (btnSetActive) {
      btnSetActive.addEventListener('click', () => setActiveAccount(account.email));
    }

    return card;
  }

  // ─── Utility Helpers ────────────────────────────────────────────────────────

  function showProgress(text) {
    progressBanner.textContent = text;
    progressBanner.classList.add('visible');
  }

  function hideProgress() {
    progressBanner.classList.remove('visible');
  }

  function showCardOverlay(email) {
    const overlay = document.getElementById(`overlay-${escapeId(email)}`);
    if (overlay) overlay.classList.add('visible');
  }

  function hideCardOverlay(email) {
    const overlay = document.getElementById(`overlay-${escapeId(email)}`);
    if (overlay) overlay.classList.remove('visible');
  }

  function escapeId(email) {
    return email.replace(/[@.]/g, '-');
  }

  function avatarInitials(name) {
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  }

  function avatarColor(email) {
    const palette = [
      '#7c3aed', '#4f46e5', '#0891b2', '#0d9488', '#059669',
      '#d97706', '#dc2626', '#9333ea', '#2563eb', '#16a34a'
    ];
    let hash = 0;
    for (let i = 0; i < email.length; i++) {
      hash = email.charCodeAt(i) + ((hash << 5) - hash);
    }
    return palette[Math.abs(hash) % palette.length];
  }

  function escHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function statusLabel(status) {
    switch (status) {
      case 'active': return 'Active';
      case 'low_balance': return 'Low';
      case 'depleted': return 'Depleted';
      case 'token_expired': return 'Expired';
      case 'error': return 'Error';
      case 'ineligible': return 'Ineligible';
      default: return status || 'Active';
    }
  }

  function statusClass(status) {
    switch (status) {
      case 'active': return 'status-active';
      case 'low_balance': return 'status-low';
      case 'depleted': return 'status-depleted';
      case 'token_expired': return 'status-expired';
      case 'error': return 'status-error';
      case 'ineligible': return 'status-error';
      default: return 'status-active';
    }
  }

  function barColor(value) {
    if (value > 50) return 'var(--bar-green)';
    if (value > 20) return 'var(--bar-amber)';
    return 'var(--bar-red)';
  }

  const MODEL_ORDER = [
    'Claude Sonnet',
    'Claude Opus',
    'Claude Haiku',
    'Gemini Pro',
    'Gemini Flash',
    'GPT-4o',
    'GPT',
  ];

  function getTierSuffix(key) {
    const k = key.toLowerCase();
    if (k.endsWith('-extra-low') || k.endsWith('-extra_low')) return ' (Extra Low)';
    if (k.endsWith('-low')) return ' (Low)';
    if (k.endsWith('-high')) return ' (High)';
    if (k.endsWith('-medium') || k.endsWith('-med')) return ' (Medium)';
    return '';
  }

  function getFriendlyName(key) {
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

  function getBaseModelName(name) {
    let s = name.replace(/\s+\((Low|High|Medium|Extra\s+Low)\)$/i, '');
    s = s.replace(/\s+\(Thinking\)$/i, '');
    s = s.replace(/\s+\d+(?:\.\d+)?/g, '');
    return s;
  }

  function filterBalances(balances) {
    const credits = [];
    const modelMap = new Map();

    for (const [k, v] of Object.entries(balances)) {
      if (!k) continue;
      const lower = k.toLowerCase();
      
      if (typeof v === 'object' && v !== null && 'value' in v) {
        if (/[-_\s]?lite$/i.test(lower)) continue;
        
        const friendly = getFriendlyName(k);
        if (friendly) {
          const existing = modelMap.get(friendly);
          // Keep minimum if exact duplicates matched
          if (!existing || v.value < existing.value) {
            modelMap.set(friendly, {
              key: friendly,
              value: v.value,
              resetTime: v.resetTime
            });
          }
        }
      } else if (typeof v === 'number') {
        credits.push({ key: k, value: v });
      }
    }

    const models = Array.from(modelMap.values())
      .sort((a, b) => {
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

  function timeSince(iso) {
    try {
      const diff = Date.now() - new Date(iso).getTime();
      const min = Math.floor(diff / 60000);
      if (min < 1) return 'just now';
      if (min < 60) return `${min}m ago`;
      const h = Math.floor(min / 60);
      if (h < 24) return `${h}h ago`;
      return `${Math.floor(h / 24)}d ago`;
    } catch {
      return '';
    }
  }

  function formatResetTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      const now = new Date();
      const diffMs = d.getTime() - now.getTime();
      
      const pad = (n) => String(n).padStart(2, '0');
      const day = pad(d.getDate());
      const month = pad(d.getMonth() + 1);
      const year = d.getFullYear();
      
      let hours = d.getHours();
      const ampm = hours >= 12 ? 'pm' : 'am';
      hours = hours % 12;
      hours = hours ? hours : 12;
      const minutes = pad(d.getMinutes());
      
      const absoluteStr = `(${day}-${month}-${year} ${pad(hours)}:${minutes} ${ampm})`;

      if (diffMs < 0) return `Reset: now ${absoluteStr}`;
      const diffH = Math.floor(diffMs / 3600000);
      const diffM = Math.floor((diffMs % 3600000) / 60000);
      if (diffH >= 24) return `Reset: ${Math.floor(diffH / 24)}d ${absoluteStr}`;
      if (diffH > 0) return `Reset: ${diffH}h ${diffM}m ${absoluteStr}`;
      return `Reset: ${diffM}m ${absoluteStr}`;
    } catch {
      return '';
    }
  }
});
