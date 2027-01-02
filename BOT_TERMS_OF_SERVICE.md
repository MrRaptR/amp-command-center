# AMP Status Bot — Terms of Service

**Effective Date:** January 2, 2027  
**Application:** AMP Status Bot (`amp-command-center`)

By inviting, authorizing, or using **AMP Status Bot** ("the Bot") in a Discord server, you agree to these Terms of Service.

## 1. Description of Service
The Bot is a lightweight status-display utility that reads game server instance status (such as online/offline state, player counts, game module name, and uptime) from a self-hosted CubeCoders AMP server configured by the server administrator and displays that information in a single auto-updating embed message inside a designated Discord channel.

## 2. Acceptable Use
You agree not to:
- Use the Bot for spam, harassment, abuse, or any activity that violates the [Discord Terms of Service](https://discord.com/terms) or [Discord Community Guidelines](https://discord.com/guidelines).
- Attempt to exploit, reverse engineer, overload, or bypass Discord or host-server rate limits and security controls through the Bot.
- Use the Bot in any server where you do not have proper administrative permission to install integrations.

## 3. Data Handling
- The Bot does **not** collect, sell, track, or store personal user data, message history contents, or Discord member profiles.
- It reads only the channel message list necessary to locate and update its own single status embed (and remove duplicate messages authored by itself when enabled).
- It persists only the target Discord channel ID and its own status message ID locally on the host running the Bot.

## 4. Availability & Warranty Disclaimer
The Bot is provided **"as is"** and **"as available"**, without warranties of any kind. Uptime, polling intervals, and accuracy of displayed game server metrics depend on the self-hosted AMP server, network connectivity, and Discord API availability. Features may be modified, paused, or discontinued at any time without notice.

## 5. Limitation of Liability
To the maximum extent permitted by applicable law, the Bot's maintainers and host administrators are not liable for any indirect, incidental, or consequential damages, data loss, or service interruptions resulting from the use or inability to use the Bot.

## 6. Removal & Termination
Server administrators may remove the Bot from their Discord server at any time via Discord Server Settings (`Integrations` or `Members` → `Kick`). Access may be suspended or revoked for misuse or violation of these terms.

## 7. Changes to These Terms
These Terms of Service may be updated from time to time. The latest version is always published at this repository URL. Continued use of the Bot after an update constitutes acceptance of the revised terms.
