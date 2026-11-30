/**
 * 公共库:读配置、引擎探测、引擎服务管理、lint 调用。
 * 所有 scripts/*.mjs 都从这里拿引擎相关能力,保证「起服务/探服务/停服务/体检」只有一份实现。
 *
 * Windows 注意:新版 Node 拒绝直接 spawn .cmd/.bat(EINVAL,CVE-2024-27980 后的加固),
 * 所以一律不经过 npm/npx,直接 node + 各包的 js 入口(vite.js / tsx cli / puppeteer cli)。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const PIPELINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const RUN_DIR = path.join(PIPELINE_ROOT, ".run");
export const PID_FILE = path.join(RUN_DIR, "studio.pid");
export const LOG_FILE = path.join(RUN_DIR, "studio.log");

export function loadConfig() {
  const file = path.join(PIPELINE_ROOT, "pipeline.config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!cfg?.engine?.root) throw new Error(`pipeline.config.json 缺 engine.root`);
  return cfg;
}

/** 引擎目录校验:只有真正用到引擎的环节(导出/体检/服务管理)才需要 */
export function engineRootExists(cfg) {
  return fs.existsSync(cfg.engine.root);
}

export function requireEngineRoot(cfg) {
  if (!engineRootExists(cfg)) {
    throw new Error(
      `引擎目录不存在:${cfg.engine.root}\n` +
        `本环节需要 overlay-studio 作为渲染引擎。获取方式:\n` +
        `  git clone https://github.com/jeszhou/overlay-studio.git\n` +
        `  cd overlay-studio/motion-playground && npm ci\n` +
        `然后把实际路径填进 pipeline.config.json 的 engine.root。`,
    );
  }
}

export function engineUrl(cfg) {
  return `http://localhost:${cfg.engine.port ?? 5177}`;
}

/** 探测引擎 dev 服务是否已就绪(vite 对任意路径都回页面,能连上就算活着) */
export async function probeEngine(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
    return res.ok || res.status === 404 || res.status === 304;
  } catch {
    return false;
  }
}

export async function waitEngine(url, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeEngine(url)) return true;
    await new Promise((r) => setTimeout(r, 600));
  }
  return false;
}

/**
 * 确保引擎服务在跑:已就绪直接返回;没跑就后台拉起并等待就绪。
 * 直接 node + vite/bin/vite.js(不经 npm.cmd,见文件头说明)。
 * 返回 {started:boolean} —— false 表示复用了已在跑的服务(不动它,也不在 stop 时杀它)。
 */
export async function ensureEngine(cfg, log = console.log) {
  const url = engineUrl(cfg);
  if (await probeEngine(url)) return { started: false, url };
  const viteJs = path.join(cfg.engine.root, "node_modules", "vite", "bin", "vite.js");
  if (!fs.existsSync(viteJs)) {
    throw new Error(`引擎依赖不完整(找不到 ${viteJs})。去引擎目录跑一次 npm ci。`);
  }
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const out = fs.openSync(LOG_FILE, "a");
  const child = spawn(process.execPath, [viteJs], {
    cwd: cfg.engine.root,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", out, out],
    env: process.env,
  });
  child.unref();
  fs.writeFileSync(PID_FILE, String(child.pid), "utf8");
  log(`引擎服务启动中(pid ${child.pid}),日志:${LOG_FILE}`);
  const ok = await waitEngine(url);
  if (!ok) {
    throw new Error(
      `引擎服务 ${url} 在 90 秒内没有就绪。看日志排查:${LOG_FILE}\n` +
        `常见原因:5177 端口被占(引擎故意不顺延端口)、依赖没装(去引擎目录 npm ci)。`,
    );
  }
  return { started: true, url };
}

/** 停掉本流水线拉起的服务(只杀自己 pid 文件里记的,不碰用户手动开的) */
export function stopEngine() {
  if (!fs.existsSync(PID_FILE)) {
    return { stopped: false, reason: "没有本流水线记录的服务 pid(引擎可能没在跑,或是你手动开的,请自行关闭)" };
  }
  const pid = Number(fs.readFileSync(PID_FILE, "utf8").trim());
  fs.rmSync(PID_FILE, { force: true });
  if (!Number.isFinite(pid) || pid <= 0) return { stopped: false, reason: "pid 文件内容无效" };
  try {
    if (process.platform === "win32") {
      const r = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true });
      if (r.status !== 0) return { stopped: false, reason: `taskkill 失败(exit ${r.status}),进程可能已自行退出` };
    } else {
      process.kill(-pid, "SIGTERM");
    }
    return { stopped: true };
  } catch (e) {
    return { stopped: false, reason: String(e?.message ?? e) };
  }
}

/**
 * 跑引擎的 overlay 体检。
 * 返回 {status, ok} —— status 为 null 表示连进程都没起来(错误在 error 字段)。
 */
export function runLint(cfg, overlayPath, durationSec, mode = "pipe") {
  const engineRoot = cfg.engine.root;
  if (!fs.existsSync(engineRoot)) {
    return { status: null, error: `引擎目录不存在:${engineRoot}(体检需要 overlay-studio 作渲染引擎,见 README)` };
  }
  const tsxCli = path.join(engineRoot, "node_modules", "tsx", "dist", "cli.mjs");
  const tsconfig = path.join(engineRoot, "tsconfig.app.json");
  if (!fs.existsSync(tsxCli)) {
    return { status: null, error: `引擎依赖不完整(找不到 ${tsxCli})。去引擎目录跑一次 npm ci。` };
  }
  const rel = path.resolve(overlayPath).split(path.sep).join("/");
  const args = [tsxCli, "--tsconfig", tsconfig, "scripts/lint-overlay.ts", rel];
  if (Number.isFinite(durationSec)) args.push("--duration", String(Math.floor(durationSec)));
  const r = spawnSync(process.execPath, args, {
    cwd: engineRoot,
    stdio: mode === "inherit" ? "inherit" : ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
  });
  if (r.error) return { status: null, error: String(r.error) };
  return { status: r.status ?? 1, output: (r.stdout ?? "") + (r.stderr ?? "") };
}

/** 查 puppeteer 的 Chromium 是否已缓存(引擎导出用它;没装时给出一键安装命令) */
export function chromiumStatus(engineRoot) {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  const cache = path.join(home, ".cache", "puppeteer");
  const chromeDir = path.join(cache, "chrome");
  if (fs.existsSync(chromeDir)) {
    const versions = fs.readdirSync(chromeDir).filter((n) => /^win|^mac|^linux/i.test(n));
    if (versions.length) return { installed: true, version: versions[0] };
  }
  return {
    installed: false,
    hint: `在引擎目录运行:npx puppeteer browsers install chrome (cwd=${engineRoot})`,
  };
}
