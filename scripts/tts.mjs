#!/usr/bin/env node
/**
 * MiniMax 克隆音色 TTS:集目录 SRT → 逐句合成 → 实测时长 → 拼接 voice.wav + voice-map.json。
 *
 * 用法: node scripts/tts.mjs <集目录> [--gap 0.12] [--speed 1]
 *
 * 配置(pipeline.config.json → minimax):
 *   host       默认 https://api.minimax.cn(国际版用 https://api.minimax.io)
 *   model      默认 speech-2.8-hd
 *   voiceId    克隆音色 ID(必填;先在开放平台网页/API 克隆得到)
 *   apiKeyFile 密钥文件路径,默认 .run/minimax.key(gitignore);也认环境变量 MINIMAX_API_KEY
 *   speed      语速,默认 1
 *   gapSec     句间停顿秒,默认 0.12
 *
 * 产出:
 *   episodes/<集>/voice/line-NN.mp3|wav  逐句音频(32000Hz mono)
 *   episodes/<集>/voice/voice.wav        拼接后的整条口播
 *   episodes/<集>/voice/voice-map.json   每句新旧时间(remap.mjs 靠它重排时间轴)
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig, PIPELINE_ROOT } from "./lib.mjs";

// ---- 参数 ----
const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--gap") flags.gap = Number(argv[++i]);
  else if (a === "--speed") flags.speed = Number(argv[++i]);
  else positional.push(a);
}
const epDir = path.resolve(positional[0] ?? "");
if (!positional[0] || !fs.existsSync(epDir)) {
  console.error("用法: node scripts/tts.mjs <集目录> [--gap 0.12] [--speed 1]");
  process.exit(2);
}
const srtPath = path.join(epDir, "source.srt");
if (!fs.existsSync(srtPath)) {
  console.error(`没找到 ${srtPath}`);
  process.exit(2);
}

const cfg = loadConfig();
const mm = cfg.minimax ?? {};
const host = (mm.host ?? "https://api.minimax.cn").replace(/\/$/, "");
const model = mm.model ?? "speech-2.8-hd";
const gapSec = flags.gap ?? mm.gapSec ?? 0.12;
const speed = flags.speed ?? mm.speed ?? 1;
let apiKey = process.env.MINIMAX_API_KEY ?? "";
if (!apiKey && mm.apiKeyFile) {
  const f = path.isAbsolute(mm.apiKeyFile) ? mm.apiKeyFile : path.join(PIPELINE_ROOT, mm.apiKeyFile);
  if (fs.existsSync(f)) apiKey = fs.readFileSync(f, "utf8").trim();
}
if (!apiKey) {
  console.error("没有 MiniMax API Key。把 key 存进 .run/minimax.key(gitignore)或设环境变量 MINIMAX_API_KEY。");
  process.exit(2);
}
const voiceId = mm.voiceId ?? "";
if (!voiceId) {
  console.error('pipeline.config.json 的 minimax.voiceId 为空。先在 MiniMax 开放平台克隆音色,把得到的 voice_id 填进来。');
  process.exit(2);
}

// ---- 解析 SRT ----
function parseSrt(text) {
  const out = [];
  const blocks = text.replace(/\r/g, "").split(/\n\n+/);
  const toSec = (s) => {
    const [h, m, rest] = s.split(":");
    return Number(h) * 3600 + Number(m) * 60 + Number(rest.replace(",", "."));
  };
  for (const b of blocks) {
    const lines = b.split("\n").filter(Boolean);
    if (lines.length < 2) continue;
    const m = /(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})/.exec(lines[1] ?? "");
    if (!m) continue;
    out.push({ start: toSec(m[1]), end: toSec(m[2]), text: lines.slice(2).join(" ").trim() });
  }
  return out;
}
const lines = parseSrt(fs.readFileSync(srtPath, "utf8"));
if (!lines.length) {
  console.error("SRT 解析结果为空");
  process.exit(2);
}
console.log(`SRT ${lines.length} 句 · 音色 ${voiceId} · 模型 ${model} · 语速 ${speed} · 句间 ${gapSec}s`);

// ---- 逐句合成 ----
const voiceDir = path.join(epDir, "voice");
fs.mkdirSync(voiceDir, { recursive: true });

async function synthLine(text, idx) {
  const body = {
    model,
    text,
    stream: false,
    voice_setting: { voice_id: voiceId, speed, ...(mm.emotion ? { emotion: mm.emotion } : {}) },
    audio_setting: { sample_rate: 32000, format: "mp3" },
  };
  let lastErr = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${host}/v1/t2a_v2`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      const json = await res.json();
      if (json?.base_resp?.status_code !== 0) {
        lastErr = `status_code ${json?.base_resp?.status_code}: ${json?.base_resp?.status_msg ?? "未知错误"}`;
      } else if (typeof json?.data?.audio !== "string" || !json.data.audio) {
        lastErr = "响应缺 data.audio";
      } else {
        return Buffer.from(json.data.audio, "hex");
      }
    } catch (e) {
      lastErr = String(e?.message ?? e);
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  throw new Error(`第 ${idx + 1} 句合成失败(重试 3 次):${lastErr}`);
}

function runFfmpeg(args) {
  const r = spawnSync("ffmpeg", ["-y", "-v", "error", ...args], { windowsHide: true, timeout: 120_000 });
  if (r.status !== 0) throw new Error(`ffmpeg 失败: ${r.stderr?.toString().slice(0, 400)}`);
}
function probeSec(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], {
    windowsHide: true,
    encoding: "utf8",
    timeout: 30_000,
  });
  return Number(r.stdout?.trim()) || 0;
}

const map = [];
for (let i = 0; i < lines.length; i++) {
  const mp3 = path.join(voiceDir, `line-${String(i + 1).padStart(2, "0")}.mp3`);
  if (!fs.existsSync(mp3) || fs.statSync(mp3).size < 2000) {
    const buf = await synthLine(lines[i].text, i);
    fs.writeFileSync(mp3, buf);
    await new Promise((r) => setTimeout(r, 300)); // 轻微限速,避免触发限流
  }
  const wav = mp3.replace(/\.mp3$/, ".wav");
  if (!fs.existsSync(wav)) runFfmpeg(["-i", mp3, "-ar", "32000", "-ac", "1", wav]);
  const dur = probeSec(wav);
  map.push({ index: i + 1, text: lines[i].text, oldStart: lines[i].start, oldEnd: lines[i].end, file: wav, durMs: Math.round(dur * 1000) });
  console.log(`  [${i + 1}/${lines.length}] ${dur.toFixed(2)}s  ${lines[i].text.slice(0, 22)}`);
}

// ---- 拼接(句间 gap 静音) ----
const silence = path.join(voiceDir, "gap.wav");
runFfmpeg(["-f", "lavfi", "-t", String(gapSec), "-i", "anullsrc=r=32000:cl=mono", silence]);
let t = 0;
const listFile = path.join(voiceDir, "concat.txt");
const listLines = [];
map.forEach((m, i) => {
  m.newStart = Number(t.toFixed(3));
  t += m.durMs / 1000;
  m.newEnd = Number(t.toFixed(3));
  listLines.push(`file '${m.file.split(path.sep).join("/")}'`);
  if (i < map.length - 1) {
    t += gapSec;
    listLines.push(`file '${silence.split(path.sep).join("/")}'`);
  }
});
fs.writeFileSync(listFile, listLines.join("\n"), "utf8");
const voiceWav = path.join(voiceDir, "voice.wav");
runFfmpeg(["-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", voiceWav]);
const totalSec = probeSec(voiceWav);
fs.writeFileSync(
  path.join(voiceDir, "voice-map.json"),
  JSON.stringify({ totalSec, gapSec, lines: map }, null, 2),
  "utf8",
);
console.log(`\n✅ 口播音频:${voiceWav}(${totalSec.toFixed(2)}s;原 SRT ${lines[lines.length - 1].end.toFixed(2)}s)`);
console.log(`   时间映射:${path.join(voiceDir, "voice-map.json")}`);
console.log(`下一步: node scripts/remap.mjs ${path.basename(epDir)}  → 重排编排时间轴`);
