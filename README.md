# Simple Email Client NEXT

[![Electron](https://img.shields.io/badge/Electron-43.3.0-47848F?style=flat&logo=electron)](https://www.electronjs.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20+-339933?style=flat&logo=node.js)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-GPL--3.0-orange?style=flat)](LICENSE)
[![GitHub release](https://img.shields.io/github/v/release/ASimpUsr/SimpleEmailClientNEXT?include_prereleases&style=flat)](https://github.com/ASimpUsr/SimpleEmailClientNEXT/releases)
[![GitHub stars](https://img.shields.io/github/stars/ASimpUsr/SimpleEmailClientNEXT?style=flat)](https://github.com/ASimpUsr/SimpleEmailClientNEXT/stargazers)
[![GitHub issues](https://img.shields.io/github/issues/ASimpUsr/SimpleEmailClientNEXT?style=flat)](https://github.com/ASimpUsr/SimpleEmailClientNEXT/issues)
[![Last commit](https://img.shields.io/github/last-commit/ASimpUsr/SimpleEmailClientNEXT?style=flat)](https://github.com/ASimpUsr/SimpleEmailClientNEXT/commits/main)

---

A lightweight, cross-platform desktop email client built with Electron. Supports IMAP/SMTP and Microsoft Graph (Outlook/Office 365) accounts.

## Features

- **Multi-Account Support** - Add multiple email accounts via custom IMAP/SMTP or Microsoft OAuth
- **Paginated Mail List** - Configurable page size with "load more" pagination
- **Secure Mail Preview** - Sandboxed iframe preview with optional JavaScript support
- **Standalone Preview Window** - Double-click to open a dedicated preview window
- **Message Management** - Move messages between folders, delete messages
- **Send Emails** - Compose and send emails with attachments
- **Rich Text Editor** - Bold, italic, lists, colors, links, and more
- **Attachment Handling** - Preview and download attachments
- **Dark Mode** - Follows system theme or manual preference
- **Multi-language** - Supports English and Simplified Chinese
- **MailTo Protocol** - Register to open mailto links directly in the app

## Download

Get the latest release from [GitHub Releases](https://github.com/ASimpUsr/SimpleEmailClientNEXT/releases)

## Quick Start

```bash
# Install dependencies
npm install

# Run in development mode
npm run dev

# Build for Windows
npm run build

# Build portable version
npm run build:portable
```

## Supported Providers

- **Custom IMAP/SMTP** - Any email provider with IMAP/SMTP support (Gmail, Outlook, Yahoo, etc.)
- **Microsoft Graph** - Outlook.com, Office 365, Hotmail, Live.com

## Configuration

Settings can be configured in the app:
- Language selection (System / English / 简体中文)
- Theme (System / Light / Dark)
- Auto-refresh interval
- Mail page size
- Security options (credential encryption, sandbox settings, DevTools)
- MailTo protocol registration

## Security

- Credentials are encrypted using system keychain (safeStorage)
- Mail preview runs in sandboxed iframe by default
- Context isolation enabled
- No telemetry or external data collection

## Tech Stack

- **Electron** 43.x - Desktop framework
- **Node.js** 20+ - Runtime
- **imapflow** - IMAP client
- **nodemailer** - SMTP client
- **@microsoft/microsoft-graph-client** - Microsoft Graph API
- **i18next** - Internationalization

## Contributing

Contributions are welcome! Please open an issue before submitting pull requests for major changes.

## License

GPL-3.0 License - See [LICENSE](LICENSE) file for details.

## Author

[ASimpUsr](https://github.com/ASimpUsr)

---

**Copyright © 2026** ***ASimpUsr***

**License:** ***GPL-3.0***

[Webside](https://asimpusr.github.io/SECNWebside/)
|
[Privacy Policy](https://asimpusr.github.io/SECNWebside/privacy.html)

