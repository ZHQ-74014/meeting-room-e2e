// Local-process stack for E2E runs when Docker is unavailable.
// Topology matches compose.yaml: API on :3000, static Web on :8080 with /api proxy.
// Starts child processes, runs the project-local Playwright CLI, and always cleans up.
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const e2eRoot = path.resolve(here, "..");
const workspaceRoot = path.resolve(e2eRoot, "..");
const apiRoot = path.join(workspaceRoot, "meeting-room-api");
const webDist = path.join(workspaceRoot, "meeting-room-web", "dist");
const apiPort = Number(process.env.API_PORT ?? 3000);
const webPort = Number(process.env.MEETING_ROOM_PORT ?? 8080);
const baseURL = `http://127.0.0.1:${webPort}`;
const playwrightCli = path.join(e2eRoot, "node_modules", "@playwright", "test", "cli.js");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

let apiChild = null;
let webServer = null;
let stopping = false;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(url, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // service not up yet
    }
    await delay(200);
  }
  throw new Error(`等待 ${label} 超时：${url}`);
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function proxyToApi(request, response, url) {
  const headers = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (["host", "connection", "content-length", "transfer-encoding"].includes(name)) continue;
    headers[name] = value;
  }
  headers.host = `127.0.0.1:${apiPort}`;

  const hasBody = !["GET", "HEAD"].includes(request.method);
  return readBody(request)
    .then((body) => fetch(`http://127.0.0.1:${apiPort}${url.pathname}${url.search}`, {
      method: request.method,
      headers,
      body: hasBody ? body : undefined,
      duplex: hasBody ? "half" : undefined
    }))
    .then(async (upstream) => {
      const responseHeaders = {};
      for (const [name, value] of upstream.headers.entries()) {
        if (["connection", "transfer-encoding"].includes(name)) continue;
        responseHeaders[name] = value;
      }
      const payload = Buffer.from(await upstream.arrayBuffer());
      response.writeHead(upstream.status, responseHeaders);
      response.end(payload);
    })
    .catch((error) => {
      response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: `API 代理失败：${error.message}` }));
    });
}

async function serveStatic(response, pathname) {
  const requested = pathname.endsWith("/") ? `${pathname}index.html` : pathname;
  const filePath = path.join(webDist, decodeURIComponent(requested));
  if (filePath !== webDist && !filePath.startsWith(`${webDist}${path.sep}`)) {
    response.writeHead(403);
    response.end();
    return;
  }

  let target = filePath;
  let data;
  try {
    data = await fs.readFile(target);
  } catch {
    target = path.join(webDist, "index.html");
    data = await fs.readFile(target);
  }
  const contentType = mimeTypes[path.extname(target)] ?? "application/octet-stream";
  response.writeHead(200, { "content-type": contentType });
  response.end(data);
}

function createWebServer() {
  return http.createServer((request, response) => {
    const url = new URL(request.url, baseURL);
    if (url.pathname.startsWith("/api/")) {
      void proxyToApi(request, response, url);
      return;
    }
    void serveStatic(response, url.pathname).catch((error) => {
      response.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: `静态资源读取失败：${error.message}` }));
    });
  });
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  if (apiChild && apiChild.exitCode === null) {
    apiChild.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => apiChild.once("exit", resolve)),
      delay(3000)
    ]);
    if (apiChild.exitCode === null) apiChild.kill("SIGKILL");
    console.log("[local-stack] API child stopped");
  }
  if (webServer?.listening) {
    await new Promise((resolve) => webServer.close(resolve));
    console.log("[local-stack] Web server stopped");
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    void shutdown().finally(() => process.exit(130));
  });
}

async function main() {
  await fs.access(path.join(apiRoot, "src", "server.js"));
  await fs.access(path.join(webDist, "index.html"));

  apiChild = spawn(process.execPath, ["src/server.js"], {
    cwd: apiRoot,
    env: { ...process.env, PORT: String(apiPort) },
    stdio: "inherit"
  });
  apiChild.on("exit", (code, signal) => {
    if (!stopping) console.error(`[local-stack] API 提前退出 code=${code} signal=${signal}`);
  });

  webServer = createWebServer();
  await new Promise((resolve, reject) => {
    webServer.once("error", reject);
    webServer.listen(webPort, "127.0.0.1", resolve);
  });

  await waitFor(`http://127.0.0.1:${apiPort}/api/health`, "API 健康检查");
  await waitFor(`${baseURL}/`, "Web 首页");
  console.log(`[local-stack] ready: API=http://127.0.0.1:${apiPort} Web=${baseURL}`);

  const extraArgs = process.argv.slice(2);
  const exitCode = await new Promise((resolve) => {
    const testChild = spawn(process.execPath, [playwrightCli, "test", ...extraArgs], {
      cwd: e2eRoot,
      env: {
        ...process.env,
        BASE_URL: baseURL,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? "/ms-playwright"
      },
      stdio: "inherit"
    });
    testChild.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    testChild.on("error", (error) => {
      console.error(`[local-stack] Playwright 启动失败：${error.message}`);
      resolve(1);
    });
  });
  return exitCode;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (error) {
  console.error(`[local-stack] 启动失败：${error.stack ?? error}`);
  exitCode = 1;
} finally {
  await shutdown();
}
console.log(`[local-stack] playwright exit code: ${exitCode}`);
process.exit(exitCode);
