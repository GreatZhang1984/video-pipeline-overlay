/**
 * MiniMax 克隆音色 TTS:SRT → 逐句合成 → 实测时长 → 拼接 voice.wav + voice-map.json。
 * 改编自流水线 scripts/tts.mjs。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseSrt, fail } from './episode.js'

export async function synthVoiceover(cfg, options) {
  const { epDir, gapSec, speed, voiceId, log = () => {} } = options
  const srtPath = path.join(epDir, 'source.srt')
  if (!fs.existsSync(srtPath)) fail(`没找到 ${srtPath}`)
  const lines = parseSrt(fs.readFileSync(srtPath, 'utf8'))
  if (!lines.length) fail('SRT 解析结果为空')

  const mmHost = (cfg.minimaxHost ?? 'https://api.minimax.cn').replace(/\/$/, '')
  const model = cfg.minimaxModel ?? 'speech-2.8-hd'
  const outGap = gapSec ?? cfg.minimaxGapSec ?? 0.12
  const outSpeed = speed ?? cfg.minimaxSpeed ?? 1
  const outVoiceId = voiceId ?? cfg.minimaxVoiceId ?? ''
  if (!outVoiceId) {
    fail('没有克隆音色 ID。在 MiniMax 开放平台克隆音色得到 voice_id 后,'
      + '填进插件配置 minimaxVoiceId,或本次调用传 voiceId 参数。')
  }
  let apiKey = process.env.MINIMAX_API_KEY ?? ''
  if (!apiKey) {
    const keyFile = cfg.minimaxApiKeyFile
      ? (path.isAbsolute(cfg.minimaxApiKeyFile) ? cfg.minimaxApiKeyFile : path.join(cfg.workspaceRoot, cfg.minimaxApiKeyFile))
      : path.join(cfg.workspaceRoot, '.run', 'minimax.key')
    if (fs.existsSync(keyFile)) apiKey = fs.readFileSync(keyFile, 'utf8').trim()
  }
  if (!apiKey) {
    fail('没有 MiniMax API Key。把 key 存进 <workspaceRoot>/.run/minimax.key,'
      + '或设环境变量 MINIMAX_API_KEY。')
  }

  log(`SRT ${lines.length} 句 · 音色 ${outVoiceId} · 模型 ${model} · 语速 ${outSpeed} · 句间 ${outGap}s`)
  const voiceDir = path.join(epDir, 'voice')
  fs.mkdirSync(voiceDir, { recursive: true })

  const map = []
  for (let i = 0; i < lines.length; i++) {
    const mp3 = path.join(voiceDir, `line-${String(i + 1).padStart(2, '0')}.mp3`)
    if (!fs.existsSync(mp3) || fs.statSync(mp3).size < 2000) {
      const buf = await synthLine(mmHost, apiKey, model, outVoiceId, outSpeed, lines[i].text, i)
      fs.writeFileSync(mp3, buf)
      await new Promise((r) => setTimeout(r, 300))
    }
    const wav = mp3.replace(/\.mp3$/, '.wav')
    if (!fs.existsSync(wav)) runFfmpeg(['-i', mp3, '-ar', '32000', '-ac', '1', wav])
    const dur = probeSec(wav)
    map.push({
      index: i + 1,
      text: lines[i].text,
      oldStart: lines[i].start,
      oldEnd: lines[i].end,
      file: wav,
      durMs: Math.round(dur * 1000),
    })
    log(`  [${i + 1}/${lines.length}] ${dur.toFixed(2)}s  ${lines[i].text.slice(0, 22)}`)
  }

  // 拼接(句间 gap 静音)
  const silence = path.join(voiceDir, 'gap.wav')
  runFfmpeg(['-f', 'lavfi', '-t', String(outGap), '-i', 'anullsrc=r=32000:cl=mono', silence])
  let t = 0
  const listLines = []
  map.forEach((m, i) => {
    m.newStart = Number(t.toFixed(3))
    t += m.durMs / 1000
    m.newEnd = Number(t.toFixed(3))
    listLines.push(`file '${m.file.split(path.sep).join("/")}'`)
    if (i < map.length - 1) {
      t += outGap
      listLines.push(`file '${silence.split(path.sep).join("/")}'`)
    }
  })
  const listFile = path.join(voiceDir, 'concat.txt')
  fs.writeFileSync(listFile, listLines.join('\n'), 'utf8')
  const voiceWav = path.join(voiceDir, 'voice.wav')
  runFfmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', voiceWav])
  const totalSec = probeSec(voiceWav)
  fs.writeFileSync(
    path.join(voiceDir, 'voice-map.json'),
    JSON.stringify({ totalSec, gapSec: outGap, lines: map }, null, 2),
    'utf8',
  )
  return {
    voiceWav,
    mapPath: path.join(voiceDir, 'voice-map.json'),
    totalSec,
    oldEnd: lines[lines.length - 1].end,
    lineCount: map.length,
    lines: map.map((m) => ({ index: m.index, durMs: m.durMs, text: m.text })),
  }
}

async function synthLine(host, apiKey, model, voiceId, speed, text, idx) {
  const body = {
    model,
    text,
    stream: false,
    voice_setting: { voice_id: voiceId, speed },
    audio_setting: { sample_rate: 32000, format: 'mp3' },
  }
  let lastErr = ''
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`${host}/v1/t2a_v2`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      })
      const json = await res.json()
      if (json?.base_resp?.status_code !== 0) {
        lastErr = `status_code ${json?.base_resp?.status_code}: ${json?.base_resp?.status_msg ?? '未知错误'}`
      } else if (typeof json?.data?.audio !== 'string' || !json.data.audio) {
        lastErr = '响应缺 data.audio'
      } else {
        return Buffer.from(json.data.audio, 'hex')
      }
    } catch (e) {
      lastErr = String(e?.message ?? e)
    }
    if (attempt < 3) await new Promise((r) => setTimeout(r, 1500 * attempt))
  }
  throw new Error(`第 ${idx + 1} 句合成失败(重试 3 次):${lastErr}`)
}

function runFfmpeg(args) {
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { windowsHide: true, timeout: 120_000 })
  if (r.status !== 0) throw new Error(`ffmpeg 失败: ${r.stderr?.toString().slice(0, 400)}`)
}

function probeSec(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 30_000,
  })
  return Number(r.stdout?.trim()) || 0
}
