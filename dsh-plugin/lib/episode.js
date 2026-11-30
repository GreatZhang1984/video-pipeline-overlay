/**
 * 集目录骨架与体检/编排通用工具:SRT 解析、新建集、lint 调用(引擎)。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const text = (value) => [{ type: 'text', text: value }]
export { text }

export function fail(message) {
  throw new Error(message)
}

/** 解析 SRT 文本 → [{start,end,text}](秒)。 */
export function parseSrt(raw) {
  const out = []
  const blocks = raw.replace(/\r/g, '').split(/\n\n+/)
  const toSec = (s) => {
    const [h, m, rest] = s.split(':')
    return Number(h) * 3600 + Number(m) * 60 + Number(rest.replace(',', '.'))
  }
  for (const b of blocks) {
    const lines = b.split('\n').filter(Boolean)
    if (lines.length < 2) continue
    const m = /(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})/.exec(lines[1] ?? '')
    if (!m) continue
    out.push({ start: toSec(m[1]), end: toSec(m[2]), text: lines.slice(2).join(' ').trim() })
  }
  return out
}

/** 新建集目录:episodes/<name>/{output, source.srt 占位, STATUS.md}。已存在拒绝。 */
export function newEpisode(workspaceRoot, name) {
  if (!isSafeName(name)) fail(`集名不合法(不含路径分隔符与特殊字符):${name}`)
  const epDir = path.join(workspaceRoot, 'episodes', name)
  if (fs.existsSync(epDir)) fail(`集目录已存在,不覆盖:${epDir}`)
  fs.mkdirSync(path.join(epDir, 'output'), { recursive: true })
  fs.writeFileSync(
    path.join(epDir, 'source.srt'),
    '1\n00:00:00,000 --> 00:00:00,001\n(把你的 SRT 内容整体粘贴进本文件,覆盖这一行)\n\n',
    'utf8',
  )
  const tpl = path.join(PKG_DIR, 'templates', 'STATUS.template.md')
  if (fs.existsSync(tpl)) {
    fs.writeFileSync(path.join(epDir, 'STATUS.md'), fs.readFileSync(tpl, 'utf8').replaceAll('<期名>', name), 'utf8')
  }
  return epDir
}

function isSafeName(name) {
  return isNonEmptyString(name) && !/[\\/:*?"<>|]/.test(name)
}
function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== ''
}

/** 集目录校验与解析。 */
export function resolveEpisodeDir(workspaceRoot, dir) {
  const resolved = path.resolve(dir)
  if (!fs.existsSync(resolved)) fail(`集目录不存在:${resolved}`)
  return resolved
}

/** 跑引擎的 overlay 体检(node + tsx 直调,不经 npm.cmd)。 */
export function runLint(engineRoot, overlayPath, durationSec) {
  const tsxCli = path.join(engineRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
  const tsconfig = path.join(engineRoot, 'tsconfig.app.json')
  if (!fs.existsSync(tsxCli)) {
    return { status: null, error: `引擎依赖不完整(找不到 ${tsxCli})。去引擎目录跑一次 npm ci。` }
  }
  const rel = path.resolve(overlayPath).split(path.sep).join('/')
  const args = [tsxCli, '--tsconfig', tsconfig, 'scripts/lint-overlay.ts', rel]
  if (Number.isFinite(durationSec)) args.push('--duration', String(Math.floor(durationSec)))
  const r = spawnSync(process.execPath, args, {
    cwd: engineRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120_000,
  })
  if (r.error) return { status: null, error: String(r.error) }
  return { status: r.status ?? 1, output: (r.stdout ?? '') + (r.stderr ?? '') }
}

/** 读编排 JSON 并做最小校验(完整校验交给引擎 lint)。 */
export function readOverlayDoc(epDir, overlayFile) {
  const overlayPath = path.join(epDir, overlayFile)
  if (!fs.existsSync(overlayPath)) fail(`没找到编排:${overlayPath}`)
  let doc
  try {
    doc = JSON.parse(fs.readFileSync(overlayPath, 'utf8').replace(/^\uFEFF/, ''))
  } catch (e) {
    fail(`编排不是合法 JSON:${e}`)
  }
  if (!Array.isArray(doc?.cards) || !doc.cards.length) fail('编排缺 cards 数组(或为空),不是可导出的编排。')
  return { doc, overlayPath }
}

export function fmtSize(bytes) {
  const mb = bytes / 1024 / 1024
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`
}
