"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const {
  app,
  BrowserWindow,
  Menu,
  dialog,
  ipcMain,
  safeStorage,
  shell
} = require("electron");

const DEFAULT_CONFIG = readJsonSafe(path.join(__dirname, "config.json"), {
  defaultServerUrl: "http://localhost:3000"
});

const DEFAULT_SERVER_URL = normalizeServerUrl(DEFAULT_CONFIG.defaultServerUrl) || "http://localhost:3000";

let mainWindow = null;
let serverDialog = null;
let activeOAuthServer = null;

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJsonSafe(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

function getSettingsPath() {
  return path.join(app.getPath("userData"), "settings.json");
}

function getTokenPath() {
  return path.join(app.getPath("userData"), "auth-token.json");
}

function normalizeServerUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  return parsed.origin;
}

function getServerUrl() {
  const settings = readJsonSafe(getSettingsPath(), {});
  return normalizeServerUrl(settings.serverUrl) || DEFAULT_SERVER_URL;
}

function setServerUrl(raw) {
  const normalized = normalizeServerUrl(raw);
  if (!normalized) {
    throw new Error("Enter a valid http:// or https:// server URL (e.g. https://your-domain.com).");
  }
  const settings = readJsonSafe(getSettingsPath(), {});
  const previous = normalizeServerUrl(settings.serverUrl) || DEFAULT_SERVER_URL;
  settings.serverUrl = normalized;
  writeJsonSafe(getSettingsPath(), settings);
  if (previous !== normalized) {
    clearStoredToken();
  }
  return normalized;
}

function saveStoredToken(token) {
  if (typeof token !== "string" || !token) return;
  const payload = safeStorage.isEncryptionAvailable()
    ? { encrypted: true, value: safeStorage.encryptString(token).toString("base64") }
    : { encrypted: false, value: token };
  writeJsonSafe(getTokenPath(), payload);
}

function loadStoredToken() {
  const payload = readJsonSafe(getTokenPath(), null);
  if (!payload || typeof payload.value !== "string") return "";
  try {
    if (payload.encrypted) {
      if (!safeStorage.isEncryptionAvailable()) return "";
      return safeStorage.decryptString(Buffer.from(payload.value, "base64"));
    }
    return payload.value;
  } catch {
    return "";
  }
}

function clearStoredToken() {
  try {
    fs.unlinkSync(getTokenPath());
  } catch {
    // Ignore missing file.
  }
}

function isSameOriginUrl(targetUrl, originUrl) {
  try {
    return new URL(targetUrl).origin === new URL(originUrl).origin;
  } catch {
    return false;
  }
}

function base64Url(buffer) {
  return buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function createOAuthCallbackHtml(success, message) {
  const accent = success ? "#2f9e66" : "#d94f3d";
  const title = success ? "Signed in to M-carrom" : "Sign-in could not finish";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <style>
    body {
      margin: 0; min-height: 100vh; display: grid; place-items: center;
      font-family: "Segoe UI", system-ui, sans-serif;
      background: radial-gradient(circle at top, #2c1f16, #140d09 70%);
      color: #f6e7d0;
    }
    .card {
      max-width: 420px; padding: 32px; border-radius: 16px; text-align: center;
      background: rgba(34, 24, 17, 0.96); border: 1px solid rgba(226, 177, 94, 0.35);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
    }
    .badge {
      display: inline-grid; place-items: center; width: 52px; height: 52px;
      border-radius: 50%; background: ${accent}; color: #fff; font-size: 26px; margin-bottom: 14px;
    }
    h1 { margin: 0 0 10px; font-size: 22px; }
    p { margin: 0; color: #ccb698; line-height: 1.5; }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">${success ? "✓" : "!"}</div>
    <h1>${title}</h1>
    <p>${message}</p>
  </main>
</body>
</html>`;
}

async function runDesktopGoogleSignIn() {
  if (activeOAuthServer) {
    try { activeOAuthServer.close(); } catch {}
    activeOAuthServer = null;
  }

  const serverUrl = getServerUrl();
  let config;
  try {
    const cfgRes = await fetch(`${serverUrl}/api/config`);
    config = await cfgRes.json();
    if (!cfgRes.ok) {
      throw new Error(config.error || `Server returned HTTP ${cfgRes.status}.`);
    }
  } catch (error) {
    throw new Error(`Could not reach M-carrom server at ${serverUrl}. Check Server URL or your internet connection.`);
  }

  const clientId = config && typeof config.googleDesktopClientId === "string"
    ? config.googleDesktopClientId.trim()
    : "";
  if (!clientId) {
    throw new Error(
      "Desktop Google Sign-In is not configured on this server. Set GOOGLE_DESKTOP_CLIENT_ID and GOOGLE_DESKTOP_CLIENT_SECRET in the server's .env file."
    );
  }

  const state = base64Url(crypto.randomBytes(24));
  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());

  const { code, redirectUri } = await new Promise((resolve, reject) => {
    let settled = false;
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
        if (reqUrl.pathname !== "/oauth/callback") {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const err = reqUrl.searchParams.get("error");
        const returnedCode = reqUrl.searchParams.get("code");
        const returnedState = reqUrl.searchParams.get("state");

        if (err) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(createOAuthCallbackHtml(false, "Google sign-in was cancelled. You can close this tab and return to M-carrom."));
          finish(reject, new Error("Google sign-in was cancelled."));
          return;
        }
        if (!returnedCode || returnedState !== state) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end(createOAuthCallbackHtml(false, "Invalid sign-in response. Please close this tab and try again from M-carrom."));
          finish(reject, new Error("Invalid Google sign-in response."));
          return;
        }

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(createOAuthCallbackHtml(true, "You can close this browser tab and return to the M-carrom desktop app."));
        finish(resolve, { code: returnedCode, redirectUri: callbackUrl });
      } catch (error) {
        finish(reject, error);
      }
    });

    activeOAuthServer = server;
    const timeoutId = setTimeout(() => {
      finish(reject, new Error("Google sign-in timed out. Please try again."));
    }, 3 * 60 * 1000);

    let callbackUrl = "";
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      if (activeOAuthServer === server) activeOAuthServer = null;
      try { server.close(); } catch {}
      fn(value);
    };

    server.on("error", (error) => finish(reject, error));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      callbackUrl = `http://127.0.0.1:${address.port}/oauth/callback`;
      const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authUrl.searchParams.set("client_id", clientId);
      authUrl.searchParams.set("redirect_uri", callbackUrl);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("scope", "openid email profile");
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("code_challenge", codeChallenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      authUrl.searchParams.set("prompt", "select_account");
      shell.openExternal(authUrl.toString()).catch((error) => {
        finish(reject, new Error(`Could not open your web browser: ${error.message}`));
      });
    });
  });

  const tokenRes = await fetch(`${serverUrl}/api/auth/google/desktop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, redirectUri, codeVerifier })
  });
  const result = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok) {
    throw new Error(result.error || "Could not verify Google sign-in with the server.");
  }

  saveStoredToken(result.token);
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  return result;
}

function loadOfflineFallback(errorText = "") {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const serverUrl = getServerUrl();
  mainWindow.loadFile(path.join(__dirname, "offline.html"), {
    query: { serverUrl, error: errorText }
  });
}

function loadGameFromServer() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const serverUrl = getServerUrl();
  mainWindow.loadURL(serverUrl).catch((error) => {
    loadOfflineFallback(error && error.message ? error.message : "Server unreachable.");
  });
}

function openServerUrlDialog() {
  if (serverDialog && !serverDialog.isDestroyed()) {
    serverDialog.focus();
    return;
  }
  serverDialog = new BrowserWindow({
    width: 460,
    height: 290,
    resizable: false,
    minimizable: false,
    maximizable: false,
    parent: mainWindow || undefined,
    modal: Boolean(mainWindow),
    title: "M-carrom Server URL",
    icon: path.join(__dirname, "assets", "icon.ico"),
    backgroundColor: "#1a120d",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  serverDialog.setMenuBarVisibility(false);
  serverDialog.loadFile(path.join(__dirname, "server-dialog.html"), {
    query: {
      currentUrl: getServerUrl(),
      defaultUrl: DEFAULT_SERVER_URL
    }
  });
  serverDialog.on("closed", () => {
    serverDialog = null;
  });
}

function buildAppMenu() {
  const template = [
    {
      label: "Game",
      submenu: [
        { label: "Reload", accelerator: "CmdOrCtrl+R", click: () => loadGameFromServer() },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "quit" }
      ]
    },
    {
      label: "Server",
      submenu: [
        { label: "Set Server URL…", click: () => openServerUrlDialog() },
        {
          label: `Reset to Default (${DEFAULT_SERVER_URL})`,
          click: () => {
            setServerUrl(DEFAULT_SERVER_URL);
            loadGameFromServer();
          }
        },
        { type: "separator" },
        {
          label: "Check Server Health",
          click: async () => {
            const url = getServerUrl();
            try {
              const res = await fetch(`${url}/api/health`);
              const ok = res.ok;
              dialog.showMessageBox(mainWindow, {
                type: ok ? "info" : "warning",
                title: "Server Status",
                message: ok
                  ? `Connected to ${url}`
                  : `Server responded with HTTP ${res.status} at ${url}.`
              });
            } catch (error) {
              dialog.showMessageBox(mainWindow, {
                type: "error",
                title: "Server Status",
                message: `Could not reach ${url}\n\n${error.message}`
              });
            }
          }
        }
      ]
    },
    {
      label: "Help",
      submenu: [
        {
          label: "Toggle DevTools",
          accelerator: "F12",
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.toggleDevTools();
            }
          }
        },
        {
          label: "About M-carrom",
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: "info",
              title: "About M-carrom",
              message: `M-carrom Desktop v${app.getVersion()}`,
              detail: `Server: ${getServerUrl()}\nSupports offline play, Bot AI, online friend matches, and Google Sign-In.`
            });
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 680,
    title: "M-carrom",
    icon: path.join(__dirname, "assets", "icon.ico"),
    backgroundColor: "#140d09",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith("file://")) return;
    if (!isSameOriginUrl(url, getServerUrl())) {
      event.preventDefault();
      if (url.startsWith("http://") || url.startsWith("https://")) {
        shell.openExternal(url).catch(() => {});
      }
    }
  });

  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // Ignore aborted loads.
    if (validatedURL && validatedURL.startsWith("file://")) return;
    loadOfflineFallback(`${errorDescription} (${errorCode})`);
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  loadGameFromServer();
}

ipcMain.handle("mcarrom:get-server-url", () => getServerUrl());
ipcMain.handle("mcarrom:set-server-url", (_event, rawUrl) => {
  const saved = setServerUrl(rawUrl);
  if (serverDialog && !serverDialog.isDestroyed()) {
    serverDialog.close();
  }
  loadGameFromServer();
  return saved;
});
ipcMain.handle("mcarrom:open-server-dialog", () => {
  openServerUrlDialog();
});
ipcMain.handle("mcarrom:retry-connection", () => {
  loadGameFromServer();
});
ipcMain.handle("mcarrom:google-signin", () => runDesktopGoogleSignIn());
ipcMain.handle("mcarrom:load-auth-token", () => loadStoredToken());
ipcMain.handle("mcarrom:save-auth-token", (_event, token) => {
  saveStoredToken(token);
  return true;
});
ipcMain.handle("mcarrom:clear-auth-token", () => {
  clearStoredToken();
  return true;
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    buildAppMenu();
    createMainWindow();
  });

  app.on("window-all-closed", () => {
    if (activeOAuthServer) {
      try { activeOAuthServer.close(); } catch {}
    }
    if (process.platform !== "darwin") app.quit();
  });
}
