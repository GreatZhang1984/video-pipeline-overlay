#!/usr/bin/env node
/**
 * 完整成片合成:透明动效 MOV + 底色 + 配音 voice.wav → 有声 MP4。
 *
 * 用法: node scripts/compose.mjs <集目录> [--bg #0f1115] [--overlay <集名>_voiced_overlay.mov]
 *
 * 前置: 集目录有 voice/voice.wav(tts.mjs 产物)和透明 MOV(export-mov.mjs 产物;
 *       走过 remap 流程就传 --overlay <集名>_voiced_overlay.mov)。
 * 音频混法: 旁白(voice.wav)为主,MOV 自带音轨(卡片音效)压低混合。
 *
 * 产出: episodes/<集>/output/<集名>_成片.mp4(H.264+AAC,双击可播,可直接发布)
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig, engineUrl, probeEngine } from "./lib.mjs";

const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--bg") flags.bg = argv[++i];
  else if (a === "--overlay") flags.overlay = argv[++i];
  else positional.push(a);
}
const epDir = path.resolve(positional[0] ?? "");
if (!positional[0] || !fs.existsSync(epDir)) {
  console.error("用法: node scripts/compose.mjs <集目录> [--bg #0f1115] [--overlay <集名>_voiced_overlay.mov]");
  process.exit(2);
}
const epName = path.basename(epDir);
const cfg = loadConfig();

const voiceWav = path.join(epDir, "voice", "voice.wav");
if (!fs.existsSync(voiceWav)) {
  console.error(`缺配音:${voiceWav}\n先跑 node scripts/tts.mjs ${epName}`);
  process.exit(2);
}
// 优先 voiced 版 MOV(时间轴与配音对齐),否则回退纯动效版
const movCandidates = [
  flags.overlay && path.join(epDir, "output", flags.overlay),
  path.join(epDir, "output", `${epName}_voiced_overlay.mov`),
  path.join(epDir, "output", `${epName}_overlay.mov`),
].filter(Boolean);
const mov = movCandidates.find((f) => fs.existsSync(f));
if (!mov) {
  console.error(`缺透明动效 MOV(找过:${movCandidates.join(", ")})\n先跑 export-mov.mjs。`);
  process.exit(2);
}
const usingVoiced = /_voiced_overlay\.mov$/.test(path.basename(mov));
if (!usingVoiced) {
  console.log("⚠️ 用的是纯动效版 MOV(时间轴=原 SRT),未与配音对齐;建议先跑 remap.mjs + export-mov --overlay overlay.voiced.json。");
}

const bg = flags.bg ?? cfg.compose?.bg ?? "0x101010";

// 读 MOV 分辨率,底色画布同尺寸
function probeWH(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], {
    windowsHide: true, encoding: "utf8", timeout: 30_000,
  });
  const [w, h] = (r.stdout?.trim() ?? "").split(",").map(Number);
  if (!w || !h) throw new Error("读不到 MOV 分辨率");
  return { w, h };
}
function hasAudio(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", file], {
    windowsHide: true, encoding: "utf8", timeout: 30_000,
  });
  return Boolean(r.stdout?.trim());
}
const { w, h } = probeWH(mov);
const sfx = hasAudio(mov);
const outPath = path.join(epDir, "output", `${epName}_成片.mp4`);

console.log(`── 合成完整成片 ────────────────────`);
console.log(`动效层:${path.basename(mov)}${sfx ? "(含音效轨)" : "(无音轨)"}`);
console.log(`配音:voice.wav · 底色:${bg} · 画幅:${w}x${h}`);

const filter = [
  `color=c=${bg}:s=${w}x${h}:r=30:d=99999[bg]`,
  `[bg][0:v]overlay=0:0:shortest=1[v]`,
  ...(sfx
    ? [`[1:a]volume=1.0[vio]`, `[0:a]volume=0.45[sfx]`, `[vio][sfx]amix=inputs=2:duration=longest:dropout_transition=3[a]`]
    : [`[1:a]volume=1.0[a]`]),
].join(";");

const args = [
  "-y", "-v", "error",
  "-i", mov,
  "-i", voiceWav,
  "-filter_complex", filter,
  "-map", "[v]", "-map", "[a]",
  "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-pix_fmt", "yuv420p",
  "-c:a", "aac", "-b:a", "160k",
  "-t", String(Math.max(1, voiceMapTotalSec(epDir))),
  "-movflags", "+faststart",
  outPath,
];
const r = spawnSync("ffmpeg", args, { windowsHide: true, timeout: 600_000 });
if (r.status !== 0) {
  console.error(`合成失败:${r.stderr?.toString().slice(-800)}`);
  process.exit(1);
}
const mb = (fs.statSync(outPath).size / 1024 / 1024).toFixed(1);
console.log(`\n✅ ${outPath}`);
console.log(`   ${mb} MB · H.264+AAC · 双击可播,可直接发布`);

function voiceMapTotalSec(dir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dir, "voice", "voice-map.json"), "utf8"));
    return Number(m.totalSec) || 0;
  } catch {
    return 0;
  }
}
