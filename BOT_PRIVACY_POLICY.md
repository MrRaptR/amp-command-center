# AMP Status Bot — Privacy Policy

**Effective Date:** January 2, 2027  
**Application:** AMP Status Bot (`amp-command-center`)

This Privacy Policy explains how **AMP Status Bot** ("the Bot") handles information when operating in a Discord server.

## 1. Information We Collect
**AMP Status Bot does not collect, store, or process personal user data.** Specifically, the Bot does **not**:
- Collect Discord usernames, user IDs, email addresses, IP addresses, or member profiles.
- Read, store, or log user message content, attachments, or reactions.
- Use analytics trackers, cookies, advertisements, or third-party profiling services.

## 2. Information Processed Temporarily
To display and refresh its single game-server status embed, the Bot transiently processes only:
- **Configured target Discord Channel ID** (provided by the server administrator).
- **Its own status embed Message ID** (used solely to edit the existing message in place and avoid duplicate posts).
- **Recent message metadata** returned by Discord when locating/cleaning up duplicate messages authored exclusively by the Bot itself.
- **Game server status metrics** (online/offline state, player counts, game module name, and uptime) fetched from the administrator's self-hosted CubeCoders AMP server.

## 3. Data Storage & Retention
- Only two identifiers are saved locally on the host running the Bot: the configured `channel_id` and the Bot's own status `message_id` (in `/var/lib/amp-discord-bot/state.json`).
- No data is transmitted to external databases, third-party servers, or advertising networks — the Bot communicates solely with the administrator's configured local AMP server and the official Discord REST API.

## 4. Data Sharing & Selling
Because no personal data is collected, **no personal data is ever shared, sold, or disclosed** to third parties.

## 5. Data Removal & User Rights
Server administrators can immediately stop all processing and remove the Bot by kicking it from their Discord server (`Server Settings → Integrations` or `Members → Kick`) and optionally deleting its status message and local `state.json` file on the host machine.

## 6. Children's Privacy
The Bot does not knowingly collect any personal information from anyone, including children under 13 (or the applicable minimum age required by Discord).

## 7. Contact & Updates
This Privacy Policy may be updated from time to time. The latest version is always published at this repository URL. For questions, issues, or removal requests, please open an issue on the project's public GitHub repository (`https://github.com/MrRaptR/amp-command-center/issues`).
