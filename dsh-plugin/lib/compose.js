/**
 * 完整成片合成:透明动效 MOV + 底色 + 配音 voice.wav → 有声 MP4。
 * 旁白为主,MOV 自带音轨(卡片音效)压低混合。改编自流水线 scripts/compose.mjs。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fail, fmtSize } from './episode.js'

export function composeVideo(epDir, options = {}) {
  const { bg = '0x101010', overlayFile } = options
  const epName = path.basename(epDir)
  const voiceWav = path.join(epDir, 'voice', 'voice.wav')
  if (!fs.existsSync(voiceWav)) fail(`缺配音:${voiceWav}\n先跑 overlay_pipeline_tts。`)

  const movCandidates = [
    overlayFile && path.join(epDir, 'output', overlayFile),
    path.join(epDir, 'output', `${epName}_voiced_overlay.mov`),
    path.join(epDir, 'output', `${epName}_overlay.mov`),
  ].filter(Boolean)
  const mov = movCandidates.find((f) => fs.existsSync(f))
  if (!mov) fail(`缺透明动效 MOV(找过:${movCandidates.join('; ')})\n先跑 overlay_pipeline_export。`)
  const usingVoiced = /_voiced_overlay\.mov$/.test(path.basename(mov))

  const { w, h, hasAudio } = probeMov(mov)
  const outPath = path.join(epDir, 'output', `${epName}_成片.mp4`)
  const totalSec = voiceMapTotalSec(epDir) || 0

  const filter = [
    `color=c=${bg}:s=${w}x${h}:r=30:d=99999[bg]`,
    `[bg][0:v]overlay=0:0:shortest=1[v]`,
    ...(hasAudio
      ? [`[1:a]volume=1.0[vio]`, `[0:a]volume=0.45[sfx]`, `[vio][sfx]amix=inputs=2:duration=longest:dropout_transition=3[a]`]
      : [`[1:a]volume=1.0[a]`]),
  ].join(';')

  const args = [
    '-y', '-v', 'error',
    '-i', mov,
    '-i', voiceWav,
    '-filter_complex', filter,
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-crf', '18', '-preset', 'medium', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k',
  ]
  if (totalSec > 0) args.push('-t', String(totalSec))
  args.push('-movflags', '+faststart', outPath)
  const r = spawnSync('ffmpeg', args, { windowsHide: true, timeout: 600_000 })
  if (r.status !== 0) fail(`合成失败:${r.stderr?.toString().slice(-800)}`)

  return {
    mp4: outPath,
    sizeText: fmtSize(fs.statSync(outPath).size),
    durationSec: totalSec,
    width: w,
    height: h,
    usedVoicedMov: usingVoiced,
    sfxMixed: hasAudio,
  }
}

function probeMov(file) {
  const v = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], {
    windowsHide: true, encoding: 'utf8', timeout: 30_000,
  })
  const [w, h] = (v.stdout?.trim() ?? '').split(',').map(Number)
  if (!w || !h) fail('读不到 MOV 分辨率')
  const a = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], {
    windowsHide: true, encoding: 'utf8', timeout: 30_000,
  })
  return { w, h, hasAudio: Boolean(a.stdout?.trim()) }
}

function voiceMapTotalSec(epDir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(epDir, 'voice', 'voice-map.json'), 'utf8'))
    return Number(m.totalSec) || 0
  } catch {
    return 0
  }
}
