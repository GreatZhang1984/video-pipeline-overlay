/**
 * 时间轴重映射:overlay.json(SRT 轴)→ overlay.voiced.json(配音实测轴)。
 * 卡片起止/章节切换点/doc.srt 按句区间线性插值;卡内时间参数按本卡时长缩放比等比缩放。
 * 改编自流水线 scripts/remap.mjs。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fail } from './episode.js'

/** 已知的卡内时间参数(毫秒) */
const MS_KEYS = new Set(['stepMs', 'staggerMs', 'shiftAtMs', 'countMs', 'drawMs', 'typeMs', 'revealMs', 'staggerStartMs'])
/** 相对秒的「a|b|c」参数 */
const SECLIST_KEYS = new Set(['times', 'focusTimes', 'stepTimes', 'pointTimes'])

export function remapOverlay(epDir, inFile = 'overlay.json', outFile = 'overlay.voiced.json') {
  const overlayPath = path.join(epDir, inFile)
  const mapPath = path.join(epDir, 'voice', 'voice-map.json')
  if (!fs.existsSync(overlayPath)) fail(`没找到编排:${overlayPath}`)
  if (!fs.existsSync(mapPath)) fail(`缺配音时间映射:${mapPath}\n先跑 overlay_pipeline_tts。`)
  const doc = JSON.parse(fs.readFileSync(overlayPath, 'utf8').replace(/^\uFEFF/, ''))
  const voiceMap = JSON.parse(fs.readFileSync(mapPath, 'utf8').replace(/^\uFEFF/, ''))
  const lines = voiceMap.lines
  if (!Array.isArray(lines) || !lines.length) fail('voice-map.json 里没有句级时间,先跑 overlay_pipeline_tts。')

  /** oldT → newT:句区间线性插值,句间空隙同样插值;开头压平。 */
  const remapT = (t) => {
    if (t <= lines[0].oldStart) return Math.min(t, lines[0].newStart)
    for (let i = 0; i < lines.length; i++) {
      const L = lines[i]
      if (t <= L.oldEnd) {
        const span = Math.max(1e-6, L.oldEnd - L.oldStart)
        return L.newStart + (t - L.oldStart) * ((L.newEnd - L.newStart) / span)
      }
      const next = lines[i + 1]
      if (next && t < next.oldStart) {
        const span = Math.max(1e-6, next.oldStart - L.oldEnd)
        return L.newEnd + (t - L.oldEnd) * ((next.newStart - L.newEnd) / span)
      }
    }
    const last = lines[lines.length - 1]
    return last.newEnd + Math.max(0, t - last.oldEnd)
  }

  const remapChapters = (v) =>
    String(v)
      .split('|')
      .map((seg) => {
        const m = /^(.*?)[\s]+(\d+(?:\.\d+)?)$/.exec(seg.trim())
        if (!m) return seg
        return `${m[1]} ${remapT(Number(m[2])).toFixed(2)}`
      })
      .join('|')

  const scaleSecList = (v, r) =>
    String(v)
      .split('|')
      .map((s) => {
        const n = Number(s)
        return Number.isFinite(n) ? (n * r).toFixed(3) : s
      })
      .join('|')

  const cards = (doc.cards ?? []).map((card) => {
    const oldDur = Math.max(1e-6, card.end - card.start)
    const newStart = remapT(card.start)
    const newEnd = remapT(card.end)
    const r = (newEnd - newStart) / oldDur
    const params = { ...card.params }
    for (const [k, v] of Object.entries(params)) {
      if (MS_KEYS.has(k) && Number.isFinite(v)) params[k] = Math.round(v * r)
      else if (SECLIST_KEYS.has(k) && typeof v === 'string') params[k] = scaleSecList(v, r)
      else if (k === 'cps' && Number.isFinite(v)) params[k] = Number((v / r).toFixed(2))
      else if (k === 'chapters' && typeof v === 'string') params[k] = remapChapters(v)
    }
    return { ...card, start: Number(newStart.toFixed(3)), end: Number(newEnd.toFixed(3)), params }
  })

  const srt = Array.isArray(doc.srt)
    ? doc.srt.map((l) => ({ ...l, start: Number(remapT(l.start).toFixed(3)), end: Number(remapT(l.end).toFixed(3)) }))
    : doc.srt

  const out = { ...doc, srt, cards, voiced: true }
  const outPath = path.join(epDir, outFile)
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2), 'utf8')
  const last = lines[lines.length - 1]
  return { outPath, cardCount: cards.length, oldEnd: last.oldEnd, newEnd: voiceMap.totalSec }
}
