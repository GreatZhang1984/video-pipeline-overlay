#!/usr/bin/env node
/**
 * 时间轴重映射:overlay.json(SRT 时间轴)→ overlay.voiced.json(配音实测时间轴)。
 *
 * 用法: node scripts/remap.mjs <集目录> [--in overlay.json] [--out overlay.voiced.json]
 *
 * 前置: scripts/tts.mjs 已跑完(存在 voice/voice-map.json)。
 *
 * 映射规则:
 *   - 任意时间点按「句区间线性插值」重映射:每句 [oldStart,oldEnd] → [newStart,newEnd],
 *     句间空隙同理插值 —— 卡片起止、章节切换点、doc.srt 全部跟着声音的实际节奏走。
 *   - 卡内时间类参数按本卡时长缩放比等比缩放(stepMs/staggerMs/… 毫秒 ×r;
 *     times/focusTimes/… 相对秒数组 ×r;cps ÷r)。
 */
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const epDir = path.resolve(argv.find((a) => !a.startsWith("--")) ?? "");
if (!epDir || !fs.existsSync(epDir)) {
  console.error("用法: node scripts/remap.mjs <集目录> [--in overlay.json] [--out overlay.voiced.json]");
  process.exit(2);
}
const argOf = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const inName = argOf("--in", "overlay.json");
const outName = argOf("--out", "overlay.voiced.json");
const overlayPath = path.join(epDir, inName);
const mapPath = path.join(epDir, "voice", "voice-map.json");
if (!fs.existsSync(overlayPath) || !fs.existsSync(mapPath)) {
  console.error(`缺文件:${!fs.existsSync(overlayPath) ? overlayPath : mapPath}\n先跑 tts.mjs 生成配音与时间映射。`);
  process.exit(2);
}
const doc = JSON.parse(fs.readFileSync(overlayPath, "utf8").replace(/^\uFEFF/, ""));
const voiceMap = JSON.parse(fs.readFileSync(mapPath, "utf8").replace(/^\uFEFF/, ""));
const lines = voiceMap.lines;
if (!lines?.length) {
  console.error("voice-map.json 里没有句级时间,先跑 tts.mjs。");
  process.exit(2);
}

/** oldT → newT:句区间线性插值,句间空隙同样插值;越界钳制到 [0, totalSec] */
function remapT(t) {
  if (t <= lines[0].oldStart) return Math.min(t, lines[0].newStart); // 开头空白压平到 0 附近
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (t <= L.oldEnd) {
      const span = Math.max(1e-6, L.oldEnd - L.oldStart);
      return L.newStart + (t - L.oldStart) * ((L.newEnd - L.newStart) / span);
    }
    const next = lines[i + 1];
    if (next && t < next.oldStart) {
      // 句间空隙
      const span = Math.max(1e-6, next.oldStart - L.oldEnd);
      return L.newEnd + (t - L.oldEnd) * ((next.newStart - L.newEnd) / span);
    }
  }
  const last = lines[lines.length - 1];
  return last.newEnd + Math.max(0, t - last.oldEnd);
}

/** chapter-bar 的 chapters「章名 起始秒|…」:章名保留,起始秒重映射 */
function remapChapters(v) {
  return String(v)
    .split("|")
    .map((seg) => {
      const m = /^(.*?)[\s]+(\d+(?:\.\d+)?)$/.exec(seg.trim());
      if (!m) return seg;
      return `${m[1]} ${remapT(Number(m[2])).toFixed(2)}`;
    })
    .join("|");
}

/** 相对秒数组「a|b|c」×r */
function scaleSecList(v, r) {
  return String(v)
    .split("|")
    .map((s) => {
      const n = Number(s);
      return Number.isFinite(n) ? (n * r).toFixed(3) : s;
    })
    .join("|");
}

/** 已知的卡内时间参数(毫秒) */
const MS_KEYS = new Set([
  "stepMs", "staggerMs", "shiftAtMs", "countMs", "drawMs", "typeMs", "revealMs", "staggerStartMs",
]);
/** 相对秒的「a|b|c」参数 */
const SECLIST_KEYS = new Set(["times", "focusTimes", "stepTimes", "pointTimes"]);

let remappedCards = 0;
const cards = (doc.cards ?? []).map((card) => {
  const oldDur = Math.max(1e-6, card.end - card.start);
  const newStart = remapT(card.start);
  const newEnd = remapT(card.end);
  const r = (newEnd - newStart) / oldDur; // 本卡时长缩放比
  const params = { ...card.params };
  for (const [k, v] of Object.entries(params)) {
    if (MS_KEYS.has(k) && Number.isFinite(v)) params[k] = Math.round(v * r);
    else if (SECLIST_KEYS.has(k) && typeof v === "string") params[k] = scaleSecList(v, r);
    else if (k === "cps" && Number.isFinite(v)) params[k] = Number((v / r).toFixed(2)); // 打字速度反比
    else if (k === "chapters" && typeof v === "string") params[k] = remapChapters(v);
  }
  remappedCards++;
  return { ...card, start: Number(newStart.toFixed(3)), end: Number(newEnd.toFixed(3)), params };
});

const srt = Array.isArray(doc.srt)
  ? doc.srt.map((l) => ({ ...l, start: Number(remapT(l.start).toFixed(3)), end: Number(remapT(l.end).toFixed(3)) }))
  : doc.srt;

const out = { ...doc, srt, cards, voiced: true };
const outPath = path.join(epDir, outName);
fs.writeFileSync(outPath, JSON.stringify(out, null, 2), "utf8");
const last = lines[lines.length - 1];
console.log(`✅ 时间轴已按配音重排:${outPath}`);
console.log(`   ${remappedCards} 张卡 · 原轴 ${last.oldEnd.toFixed(2)}s → 配音轴 ${voiceMap.totalSec.toFixed(2)}s`);
console.log(`下一步: node scripts/export-mov.mjs ${path.basename(epDir)} --overlay ${outName}`);
