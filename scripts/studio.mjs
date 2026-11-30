#!/usr/bin/env node
/**
 * 引擎(overlay-studio)服务管理与环境体检。
 *
 * 用法:
 *   node scripts/studio.mjs check            全环境体检(node/ffmpeg/引擎/依赖/Chromium/端口)
 *   node scripts/studio.mjs start            后台拉起引擎 dev 服务并等待就绪
 *   node scripts/studio.mjs stop             停掉本流水线拉起的服务
 *   node scripts/studio.mjs status           探测引擎是否在跑
 *   node scripts/studio.mjs install-browser  下载渲染用 Chromium(首次导出前需要一次)
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  loadConfig,
  engineUrl,
  probeEngine,
  ensureEngine,
  stopEngine,
  chromiumStatus,
  requireEngineRoot,
  PID_FILE,
  LOG_FILE,
} from "./lib.mjs";

const cmd = process.argv[2] ?? "status";

function binOk(bin) {
  return spawnSync(bin, ["-version"], { stdio: "ignore", timeout: 10_000, windowsHide: true }).status === 0;
}

async function check() {
  const cfg = loadConfig();
  const root = cfg.engine.root;
  const rows = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  rows.push([
    `Node ≥ 22.12`,
    nodeMajor >= 22 ? "✓" : "✗",
    `当前 ${process.versions.node}`,
  ]);
  rows.push(["ffmpeg", binOk("ffmpeg") ? "✓" : "✗", "导出编码必需(winget install --id Gyan.FFmpeg -e)"]);
  rows.push(["ffprobe", binOk("ffprobe") ? "✓" : "✗", "与 ffmpeg 一起装,读视频时长"]);
  rows.push(["引擎目录", fs.existsSync(root) ? "✓" : "✗", root]);
  rows.push([
    "引擎依赖(node_modules)",
    fs.existsSync(path.join(root, "node_modules", "puppeteer")) ? "✓" : "✗",
    "缺则去引擎目录 npm ci",
  ]);
  const chrome = chromiumStatus(root);
  rows.push(["渲染 Chromium", chrome.installed ? `✓ ${chrome.version}` : "✗", chrome.installed ? "" : chrome.hint]);
  const url = engineUrl(cfg);
  const running = await probeEngine(url);
  rows.push([
    `引擎服务 ${url}`,
    running ? "✓ 运行中" : "— 未运行",
    running ? "" : "导出前会自动拉起,或手动 node scripts/studio.mjs start",
  ]);

  let bad = false;
  for (const [name, mark, note] of rows) {
    if (mark === "✗") bad = true;
    console.log(`${mark} ${name}${note ? `  · ${note}` : ""}`);
  }
  if (bad) {
    console.log("\n有缺失项:补齐后重跑 check。");
    process.exitCode = 1;
  } else {
    console.log("\n环境就绪,可以跑流水线。");
  }
}

async function main() {
  const cfg = loadConfig();
  const url = engineUrl(cfg);
  switch (cmd) {
    case "check":
      await check();
      break;
    case "start": {
      requireEngineRoot(cfg);
      if (await probeEngine(url)) {
        console.log(`引擎已在跑:${url}(复用,不重复启动)`);
        break;
      }
      const { started } = await ensureEngine(cfg);
      console.log(started ? `引擎已就绪:${url}\n停止:node scripts/studio.mjs stop` : `引擎已就绪:${url}`);
      break;
    }
    case "stop": {
      const r = stopEngine();
      console.log(r.stopped ? "引擎服务已停止。" : `未停止:${r.reason}`);
      break;
    }
    case "install-browser": {
      requireEngineRoot(cfg);
      console.log("下载渲染用 Chromium(约 150MB,一次即可)…");
      const cli = path.join(cfg.engine.root, "node_modules", "puppeteer", "lib", "puppeteer", "node", "cli.js");
      if (!fs.existsSync(cli)) {
        console.error(`引擎依赖不完整(找不到 ${cli})。去引擎目录跑一次 npm ci。`);
        process.exitCode = 1;
        break;
      }
      const r = spawnSync(process.execPath, [cli, "browsers", "install", "chrome"], {
        cwd: cfg.engine.root,
        stdio: "inherit",
        windowsHide: true,
      });
      if (r.status !== 0) {
        console.error("下载失败,请检查网络后重试。");
        process.exitCode = 1;
      } else {
        const s = chromiumStatus(cfg.engine.root);
        console.log(s.installed ? `Chromium 就绪:${s.version}` : "下载完成但未检测到缓存,请重跑 check。");
      }
      break;
    }
    case "status": {
      const running = await probeEngine(url);
      console.log(running ? `运行中:${url}` : `未运行:${url}`);
      if (fs.existsSync(PID_FILE)) console.log(`本流水线记录的 pid:${fs.readFileSync(PID_FILE, "utf8").trim()}(日志 ${LOG_FILE})`);
      break;
    }
    default:
      console.error(`未知命令:${cmd}。可用:check | start | stop | status | install-browser`);
      process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exitCode = 1;
});
