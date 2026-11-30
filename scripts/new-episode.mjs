#!/usr/bin/env node
/**
 * 新建一集的流水线目录。
 *
 * 用法: node scripts/new-episode.mjs <集名>
 * 例:   node scripts/new-episode.mjs EP01_为什么你的视频没人看
 *
 * 产出:
 *   episodes/<集名>/
 *   ├── source.srt    口播字幕(把 SRT 内容粘进来;文件名固定,流水线认它)
 *   ├── STATUS.md     本期接力状态(开工先读,收工必更)
 *   └── output/       导出产物落这里
 *
 * 已存在同名集目录时拒绝(不覆盖任何文件)。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PIPELINE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const epName = process.argv[2];
if (!epName || /[\\/:*?"<>|]/.test(epName)) {
  console.error("用法: node scripts/new-episode.mjs <集名>(不含路径分隔符)");
  process.exit(2);
}
const epDir = path.join(PIPELINE_ROOT, "episodes", epName);
if (fs.existsSync(epDir)) {
  console.error(`集目录已存在,不覆盖:${epDir}`);
  process.exit(1);
}
fs.mkdirSync(path.join(epDir, "output"), { recursive: true });
fs.writeFileSync(
  path.join(epDir, "source.srt"),
  "1\n00:00:00,000 --> 00:00:00,001\n(把你的 SRT 内容整体粘贴进本文件,覆盖这一行)\n\n",
  "utf8",
);
const tpl = fs.readFileSync(path.join(PIPELINE_ROOT, "STATUS.template.md"), "utf8");
fs.writeFileSync(path.join(epDir, "STATUS.md"), tpl.replaceAll("<期名>", epName), "utf8");
console.log(`集目录已创建:${epDir}`);
console.log(`下一步:把 SRT 粘进 source.srt,然后按 SKILL.md 编排。`);
