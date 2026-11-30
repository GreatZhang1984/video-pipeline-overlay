#!/usr/bin/env node
/**
 * 独立体检:跑引擎的 lint:overlay(node + tsx 直调,不经 npm.cmd)。
 *
 * 用法: node scripts/lint.mjs <overlay.json> [--duration 秒]
 * 退出码:有 error 时非零。export-mov 导出前自动跑同一套,这个脚本供单独修编排时用。
 */
import fs from "node:fs";
import path from "node:path";
import { loadConfig, runLint } from "./lib.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const durIdx = args.indexOf("--duration");
if (!file || !fs.existsSync(path.resolve(file))) {
  console.error("用法: node scripts/lint.mjs <overlay.json> [--duration 秒]");
  process.exit(2);
}
const cfg = loadConfig();
const duration = durIdx >= 0 ? Number(args[durIdx + 1]) : undefined;
const r = runLint(cfg, file, duration, "inherit");
if (r.status === null) {
  console.error(r.error ?? "lint 进程启动失败");
  process.exit(1);
}
process.exit(r.status);
