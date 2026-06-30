# Chrome Web Store Listing — Antigravity Quota Monitor (Multi Account)

> Last Updated: 2026-06-30

## Store Listing

**Extension Name**
Antigravity Quota Monitor (Multi Account)

**Short Description**
Monitor your Google Antigravity model quotas and prompt credits from Chrome. Supports multiple accounts and background updates.

**Detailed Description**
Antigravity Quota Monitor (Multi Account) is a utility extension for developers utilizing Google Antigravity IDE and associated Gemini and Claude AI models. It brings credit tracking out of the IDE and directly to your Chrome toolbar, providing real-time visibility into prompt credits and rate limits.

Features:
- Multi-Account Support: Add and track multiple Google accounts simultaneously using secure OAuth2 authorization.
- Real-Time Quotas: View remaining percentage bars and reset times for Claude (Sonnet, Opus, Haiku) and Gemini (Pro, Flash) models.
- Toolbar Badge indicator: Pin a specific account to show remaining prompt credits or model averages directly on the extension icon badge.
- Automatic Background Refreshing: Periodic status check keeps your credit balance updated even when the popup is closed.
- High Health Alerts: Highlights warnings and errors in orange and red when your quotas are depleted or tokens expire.

How to use it:
1. Click the Antigravity Quota Monitor icon in your Chrome toolbar.
2. Click "+ Add" in the top header.
3. Sign in to your Google Account in the browser tab. The tab will automatically close upon successful sign-in.
4. Your account card with model percentages and credits will appear. Repeat to add other accounts.
5. Click "Show Badge" on any card to pin its credits to the toolbar icon badge.

Privacy Note:
All authorization tokens are stored locally on your device via chrome.storage.local. No tokens or account data are ever sent to third-party servers. All connections are made directly and securely to Google APIs.

**Category**
Developer Tools

**Single Purpose**
Monitors Google Antigravity model quotas and prompt credits.

**Primary Language**
English

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon | 128×128 PNG | ✅ Ready | `chrome-extension/icons/icon-128.png` |
| Screenshot 1 | 1280×800 or 640×400 | ⬜ Not created | |
| Small Promo Tile | 440×280 | ⬜ Not created | |

### Screenshot Notes
- Screenshot 1: Active popup listing two logged-in accounts showing Gemini and Claude model quota progress bars and action badges.

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Used to persist account user profiles, model balances, active configuration, and OAuth tokens on the local device. |
| `tabs` | permissions | Used to monitor tab loading events to intercept the local Google OAuth redirect URL (`http://localhost:8888/oauth-callback`) and close the tab automatically after credentials are saved. |
| `alarms` | permissions | Used to schedule background updates to automatically refresh the model quotas and credits balances. |
| `https://oauth2.googleapis.com/*` | host_permissions | Required to exchange the OAuth2 authorization code for access and refresh tokens. |
| `https://www.googleapis.com/*` | host_permissions | Required to retrieve the authenticated user's Google profile information (email, name, avatar). |
| `https://cloudcode-pa.googleapis.com/*` | host_permissions | Required to query Google's primary cloud code companion APIs to fetch available credits. |
| `https://daily-cloudcode-pa.googleapis.com/*` | host_permissions | Required to query Google's daily cloud code companion APIs as a fallback balance retrieval strategy. |

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Authentication info | Yes | Yes (to Google OAuth) | Exclusively used to authenticate the developer with Google APIs to retrieve their quota balances. Stored strictly in local chrome.storage. | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL**
https://github.com/minhajulanwar/antigravity-quota-monitor/blob/main/PRIVACY.md

## Distribution

**Visibility**: Public
**Regions**: All regions
**Pricing**: Free

## Developer Info

**Publisher Name**
Minhajul Anwar

**Contact Email**
minhaj.me.bd@gmail.com

**Support URL / Email**
minhaj.me.bd@gmail.com

**Homepage URL**
https://github.com/minhajulanwar/antigravity-quota-monitor

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 0.2.0 | 2026-06-30 | Initial Chrome Extension release porting multi-account tracking and dark-purple UI. | Draft |

## Review Notes

### Known Issues / Limitations
- None. Fully compatible with Manifest V3.
