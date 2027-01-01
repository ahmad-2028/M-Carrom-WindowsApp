# M-Carrom Windows App

M-Carrom is a Windows desktop version of the carrom game, built with Electron. This repository contains the Windows app source code only; the web app and Android app are maintained separately.

## What is included

- Electron app source and UI pages
- Windows app icon
- Build configuration and lockfile

Packaged installers, generated build files, dependencies, web app files, Android files, and credentials are intentionally not included.

## Requirements

- Windows 10 or later
- Node.js 22 LTS or later
- npm (included with Node.js)

## Run from source

Open PowerShell or Command Prompt in the `desktop` folder:

```powershell
npm ci
npm start
```

The app supports offline play. Online features require a compatible M-Carrom server. The default server URL is in `desktop/config.json`; change it to a server you are authorized to use.

## Build Windows installers

From the `desktop` folder:

```powershell
npm ci
npm run build
```

The Windows installer and portable executable are generated in `desktop/dist/`. The `build:nsis` and `build:portable` scripts can be used to build only one installer format.

## Project layout

```text
desktop/
  assets/          App icon and other desktop resources
  main.js          Electron main process
  preload.js       Secure renderer bridge
  offline.html     Offline game UI
  server-dialog.html
  config.json      Default server URL
```

## License and use

This project uses the custom terms in [LICENSE](LICENSE): you may download, use, modify, and share it for free, but you may not sell it, charge for access, or add advertisements. Please read the license before distributing modified copies.

This project is provided as-is, without warranty or guaranteed support.
