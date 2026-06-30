# Antigravity Quota Monitor (Multi-Account)

An unofficial multi-account quota monitor for the **Google Antigravity** IDE, available as both a **VS Code/Antigravity Extension** and a **Google Chrome Extension**.

It monitors your account's model quotas (remaining percentage, reset time) and prompt credits via Google's cloud APIs, displaying them in a sleek, customizable sidebar and status bar/toolbar badge.

---

## 🚀 Two Options for Quota Monitoring

### Option 1: VS Code / Antigravity Extension
Integrates directly into your Antigravity IDE sidebar and status bar.

#### Features
- **Multi-Account Support**: Add and monitor multiple Google accounts simultaneously via secure Google OAuth2 sign-in.
- **Sleek Sidebar UI**: A dark-purple themed list showing credentials and per-model remaining quota bars (Claude Sonnet/Opus/Haiku, Gemini Pro/Flash).
- **Status Bar Integration**: Displays the currently active Antigravity account's name and quota summary. Colors change (amber/red) when credits run low or are depleted.
- **Safety Lock**: Never auto-refreshes tokens for the account currently active in Antigravity IDE, guaranteeing zero session collisions or authorization loop malfunctions.

#### How to Install (VS Code/Antigravity)
1. Run compilation and packaging:
   ```bash
   npm install
   npm run package:vsix
   ```
2. Open Antigravity IDE.
3. Go to the Extensions view (`Ctrl+Shift+X`).
4. Click the `...` menu (More Actions) at the top right of the sidebar.
5. Select **Install from VSIX...**
6. Select `antigravity-quota-monitor-multi-account.vsix` in this directory.

---

### Option 2: Google Chrome Extension
Keep an eye on your quotas from your browser toolbar without needing your IDE open.

#### Features
- **Same Beautiful Design**: A popup UI styled identically to the VS Code sidebar view.
- **Toolbar Badge**: Pins the credit count or model quota average of your chosen active account directly onto the extension icon badge.
- **Background Auto-Refresh**: Periodically checks and updates balances in the background.

#### How to Install (Chrome)
1. Open Google Chrome.
2. Navigate to `chrome://extensions`.
3. Enable **Developer Mode** using the toggle switch at the top right.
4. Click the **Load unpacked** button at the top left.
5. Select the `chrome-extension` directory inside this repository.
6. Pin the extension to your toolbar for easy access.

---

## 🔒 Security & Privacy

Both extensions connect directly to Google APIs using the official Google Cloud Code companion endpoints.
- All credentials and OAuth tokens are stored **exclusively on your local device** (using VS Code's `SecretStorage` or Chrome's `chrome.storage.local`).
- No data is ever transmitted to third-party servers.
- **Zero Collision Guarantee**: The VS Code extension reads the active Antigravity session from `state.vscdb` strictly in **read-only** mode and locks out token refreshing for that account to avoid OAuth session invalidation.

---

## 🛠️ Commands (VS Code)

| Command | What it does |
|---|---|
| `Add Account` | Initiates OAuth flow to add a new account |
| `Refresh All Balances` | Manually triggers balance updates for all added accounts |
| `Open Quota Panel` | Focuses the Quota Monitor sidebar view |
| `Show Logs` | Opens the Output Channel for troubleshooting |

---

## ⚙️ Settings (VS Code)

| Setting | Default | Description |
|---|---|---|
| `antigravityQuota.pinnedModels` | `[]` | Model IDs to highlight and pin to the top of the list. |
| `antigravityQuota.showCreditsInStatusBar` | `true` | Show prompt credits alongside pinned models in the status bar. |
| `antigravityQuota.autoRefreshEnabled` | `false` | Enable automatic background polling when the panel is open. |
| `antigravityQuota.refreshIntervalMinutes` | `30` | Polling interval for background refreshes. |
| `antigravityQuota.lowCreditThreshold` | `100` | Warn and highlight text in orange when prompt credits fall below this number. |
| `antigravityQuota.oauthClientId` | `""` | Customize with your own Google Cloud OAuth Client ID if desired. |
| `antigravityQuota.oauthClientSecret` | `""` | Customize with your own Google Cloud OAuth Client Secret. |
