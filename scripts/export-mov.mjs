#!/usr/bin/env node
/**
 * 端到端导出:集目录 overlay.json → 透明 MOV(ProRes 4444 alpha)。
 *
 * 渲染完全复用引擎(overlay-studio)的 scripts/export-frames.mjs:
 * 无头 Chrome + CDP 虚拟时间逐帧截透明 PNG → FFmpeg 编码 → 音效自动混轨。
 *
 * 用法:
 *   node scripts/export-mov.mjs <集目录> [选项]
 * 选项:
 *   --skip-lint       跳过导出前体检(默认必跑,error 会拦下)
 *   --fps 30          覆盖导出帧率
 *   --outputs mov     mov 或 mov,webm(MOV 必选)
 *   --speed 1         动画速度倍率
 *   --duration 61     覆盖成片时长(默认取编排最晚 end 向上取整 + 0.3s 余量)
 *   --keep-frames     保留 PNG 中间产物(排障用,占数 GB)
 *
 * 产物:<集目录>/output/<集名>_overlay.mov(附音效清单 txt / 音效轨 m4a)
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { loadConfig, ensureEngine, engineUrl, runLint, requireEngineRoot, PIPELINE_ROOT, RUN_DIR } from "./lib.mjs";

// ---- 参数解析 ----
const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--skip-lint") flags.skipLint = true;
  else if (a === "--keep-frames") flags.keepFrames = true;
  else if (a === "--fps") flags.fps = Number(argv[++i]);
  else if (a === "--outputs") flags.outputs = argv[++i];
  else if (a === "--speed") flags.speed = Number(argv[++i]);
  else if (a === "--duration") flags.duration = Number(argv[++i]);
  else if (a === "--overlay") flags.overlay = argv[++i];
  else positional.push(a);
}
const epDir = path.resolve(positional[0] ?? "");
if (!positional[0] || !fs.existsSync(epDir)) {
  console.error("用法: node scripts/export-mov.mjs <集目录> [--skip-lint] [--fps 30] [--outputs mov|mov,webm] [--speed 1] [--duration 秒] [--keep-frames] [--overlay overlay.voiced.json]");
  process.exit(2);
}
const epName = path.basename(epDir);

// ---- 读编排 ----
const overlayPath = path.join(epDir, flags.overlay ?? "overlay.json");
if (!fs.existsSync(overlayPath)) {
  console.error(`没找到编排:${overlayPath}\n先让 AI 按 SKILL.md 生成 overlay.json 放进集目录。`);
  process.exit(2);
}
let doc;
try {
  doc = JSON.parse(fs.readFileSync(overlayPath, "utf8"));
} catch (e) {
  console.error(`overlay.json 不是合法 JSON:${e}`);
  process.exit(2);
}
if (!Array.isArray(doc?.cards) || !doc.cards.length) {
  console.error("overlay.json 缺 cards 数组(或为空),这不是一份可导出的编排。");
  process.exit(2);
}

const cfg = loadConfig();
requireEngineRoot(cfg);
const engineRoot = cfg.engine.root;
const exportCfg = cfg.export ?? {};
const fps = flags.fps ?? exportCfg.fps ?? 30;
const speed = flags.speed ?? exportCfg.speed ?? 1;
const outputs =
  flags.outputs === undefined
    ? (exportCfg.outputs ?? ["mov"])
    : flags.outputs.split(",").map((s) => s.trim()).filter(Boolean);
if (!outputs.includes("mov")) {
  console.error('outputs 必须含 mov(引擎约定 MOV 必选):--outputs mov 或 --outputs mov,webm');
  process.exit(2);
}

// 时长:编排最晚 end 向上取整 + 0.3s 余量(卡在 end 前完成淡出,余量防帧边界截尾)
const maxEnd = Math.max(...doc.cards.map((c) => Number(c.end) || 0));
const duration = flags.duration ?? Math.ceil(maxEnd + 0.3);
if (!Number.isFinite(duration) || duration <= 0 || duration > 86400) {
  console.error(`时长非法:${duration}(卡片最晚 end=${maxEnd})`);
  process.exit(2);
}

if (!flags.skipLint) {
  console.log(`\n── 体检(lint)${epName} ─────────────────────`);
  const r = runLint(cfg, overlayPath, Math.floor(duration), "inherit");
  if (r.status === null) {
    console.error(`lint 没能运行:${r.error ?? "(未知原因)"}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error("\n体检有 error(上面 ❌ 项),修完再导出。确认是误报可在对应卡加 \"lintOff\": [\"规则名\"] 后用 --skip-lint。");
    process.exit(1);
  }
}

// ---- 确保引擎服务 ----
console.log(`\n── 引擎 ─────────────────────────────`);
const { started } = await ensureEngine(cfg);
console.log(started ? "引擎服务已由本脚本拉起。" : "复用已在运行的引擎服务。");

// ---- 构造 job,直调引擎导出脚本 ----
const outDir = path.join(epDir, "output");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(RUN_DIR, { recursive: true });
const job = {
  mode: "timeline",
  doc,
  fps,
  duration,
  speed,
  base: engineUrl(cfg),
  outputDir: outDir,
  outputs,
  ...(flags.keepFrames ? { keepFrames: true } : {}),
};
const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "") + "-" + process.pid;
const jobFile = path.join(RUN_DIR, `job-${stamp}.json`);
fs.writeFileSync(jobFile, JSON.stringify(job));

console.log(`\n── 导出 ─────────────────────────────`);
console.log(`编排:${path.relative(PIPELINE_ROOT, overlayPath)}`);
console.log(`卡片:${doc.cards.length} 张 · 时长:${duration}s · ${fps}fps · 画幅:${doc.ratio === "v" ? "竖屏 9:16" : doc.ratio === "4:3" ? "4:3" : "横屏 16:9"}`);
console.log(`产物目录:${outDir}\n`);

const child = spawn(process.execPath, ["scripts/export-frames.mjs", jobFile], {
  cwd: engineRoot,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

let stdoutBuf = "";
let stderrTail = "";
let result = null;
const lineReader = (onLine) => {
  let buf = "";
  return (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      onLine(buf.slice(0, idx).replace(/\r$/, ""));
      buf = buf.slice(idx + 1);
    }
    return buf;
  };
};
const consume = lineReader((line) => {
  stdoutBuf += line + "\n";
  // 引擎对人类可读日志打 [export] 前缀的进度行,原样转发给用户看
  if (line && !line.startsWith("{")) console.log(`  ${line}`);
  try {
    const parsed = JSON.parse(line);
    if (parsed && typeof parsed.ok === "boolean") result = parsed;
  } catch {
    /* 非 JSON 行(进度日志)忽略 */
  }
});
child.stdout.setEncoding("utf8");
child.stdout.on("data", (d) => { consume(d); });
child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => { stderrTail = (stderrTail + d).slice(-8000); });

const exitCode = await new Promise((resolve) => {
  child.on("close", (code) => resolve(code ?? 1));
  child.on("error", (e) => {
    console.error(`导出进程启动失败:${e}`);
    resolve(1);
  });
});

// ---- 结果处理 ----
if (!result || result.ok !== true || !result.mov) {
  console.error(`\n【导出失败】(引擎 exit ${exitCode})`);
  const human = stderrTail.split("\n").filter((s) => s.trim()).slice(-6).join("\n");
  if (human) console.error(human);
  if (result && !result.ok) {
    console.error(`引擎原因:${result.error ?? "(未给出)"}`);
    if (result.hint) console.error(`建议:${result.hint}`);
  }
  process.exit(1);
}

// ---- 产物改名归位:timeline-<stamp>.mov → <集名>_overlay.mov(voiced 版带 _voiced 前缀) ----
const stem = flags.overlay && flags.overlay !== "overlay.json" ? `${epName}_voiced` : epName;
function renameAligned(from, to) {
  if (from && fs.existsSync(from)) fs.renameSync(from, to);
}
const movFinal = path.join(outDir, `${stem}_overlay.mov`);
renameAligned(result.mov, movFinal);
if (result.webm) renameAligned(result.webm, path.join(outDir, `${stem}_overlay.webm`));
// 音效副产物与 MOV 同 stem,一并改名对齐
const oldStem = path.basename(result.mov).replace(/\.mov$/i, "");
for (const suffix of ["-音效清单.txt", "-音效轨.m4a", "-合成说明.txt"]) {
  const f = path.join(outDir, oldStem + suffix);
  if (fs.existsSync(f)) fs.renameSync(f, path.join(outDir, `${stem}_overlay${suffix}`));
}

const sizeMB = (fs.statSync(movFinal).size / 1024 / 1024).toFixed(1);
console.log(`\n── 交付 ─────────────────────────────`);
console.log(`✅ ${movFinal}`);
console.log(`   ${sizeMB} MB · ${duration}s · ${fps}fps · 透明通道 ProRes 4444${result.sfxNote ? " · 含音效(清单同名 txt)" : ""}`);
console.log(`\n回剪辑软件:把 MOV 拖到口播轨道【上方】,对齐第 0 帧即可;想微调可在编辑台打开 overlay.json 重导。`);
