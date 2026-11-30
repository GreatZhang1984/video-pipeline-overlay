/**
 * 导出透明 MOV:编排 JSON → 引擎 export-frames.mjs(无头 Chrome 逐帧 + FFmpeg 编码)。
 * 改编自流水线 scripts/export-mov.mjs,参数化引擎与工作目录。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { ensureEngine, engineUrl } from './engine.js'
import { readOverlayDoc, fail, fmtSize } from './episode.js'

/**
 * 导出透明 MOV。
 * @returns {{mov, sizeText, duration, fps, ratioText, sfx: boolean}}
 */
export async function exportOverlay(cfg, options) {
  const { epDir, overlayFile = 'overlay.json', fps, outputs, speed, duration, keepFrames, skipLint, log = () => {} } = options
  const engineRoot = cfg.engineRoot
  const { doc } = readOverlayDoc(epDir, overlayFile)

  const outFps = fps ?? cfg.exportFps ?? 30
  const outSpeed = speed ?? cfg.exportSpeed ?? 1
  const outOutputs = outputs ?? cfg.exportOutputs ?? ['mov']
  if (!outOutputs.includes('mov')) fail('outputs 必须含 mov(引擎约定 MOV 必选):mov 或 mov,webm')

  const maxEnd = Math.max(...doc.cards.map((c) => Number(c.end) || 0))
  const outDuration = duration ?? Math.ceil(maxEnd + 0.3)
  if (!Number.isFinite(outDuration) || outDuration <= 0 || outDuration > 86400) {
    fail(`时长非法:${outDuration}(卡片最晚 end=${maxEnd})`)
  }

  // 导出前体检(引擎 lint),error 拦截
  if (!skipLint) {
    log(`体检(lint)${path.basename(overlayFile)}…`)
    const { runLint } = await import('./episode.js')
    const r = runLint(engineRoot, path.join(epDir, overlayFile), Math.floor(outDuration))
    if (r.status === null) fail(`lint 没能运行:${r.error ?? '(未知原因)'}`)
    if (r.status !== 0) fail('体检有 error(❌ 项),修完再导出;确认误报可在对应卡加 lintOff 后用 skipLint。')
  }

  // 引擎服务
  log('检查引擎服务…')
  const { started } = await ensureEngine(cfg, log)
  log(started ? '引擎服务已拉起。' : '复用已在运行的引擎服务。')

  // job 与子进程
  const outDir = path.join(epDir, 'output')
  fs.mkdirSync(outDir, { recursive: true })
  const runDir = path.join(cfg.workspaceRoot, '.run')
  fs.mkdirSync(runDir, { recursive: true })
  const job = {
    mode: 'timeline',
    doc,
    fps: outFps,
    duration: outDuration,
    speed: outSpeed,
    base: engineUrl(cfg),
    outputDir: outDir,
    outputs: outOutputs,
    ...(keepFrames ? { keepFrames: true } : {}),
  }
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '') + '-' + process.pid
  const jobFile = path.join(runDir, `job-${stamp}.json`)
  fs.writeFileSync(jobFile, JSON.stringify(job))

  const ratioText = doc.ratio === 'v' ? '竖屏 9:16' : doc.ratio === '4:3' ? '4:3' : '横屏 16:9'
  log(`导出:${doc.cards.length} 卡 · ${outDuration}s · ${outFps}fps · ${ratioText}`)

  const child = spawn(process.execPath, ['scripts/export-frames.mjs', jobFile], {
    cwd: engineRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdoutBuf = ''
  let stderrTail = ''
  let result = null
  const consume = (chunk) => {
    stdoutBuf += chunk
    let idx
    while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, idx).replace(/\r$/, '')
      stdoutBuf = stdoutBuf.slice(idx + 1)
      if (line && !line.startsWith('{')) log(line)
      try {
        const parsed = JSON.parse(line)
        if (parsed && typeof parsed.ok === 'boolean') result = parsed
      } catch { /* 进度日志行 */ }
    }
  }
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d) => consume(d))
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (d) => { stderrTail = (stderrTail + d).slice(-8000) })

  const exitCode = await new Promise((resolve) => {
    child.on('close', (code) => resolve(code ?? 1))
    child.on('error', (e) => { log(`导出进程启动失败:${e}`); resolve(1) })
  })

  if (!result || result.ok !== true || !result.mov) {
    const human = stderrTail.split('\n').filter((s) => s.trim()).slice(-6).join('\n')
    fail(`导出失败(引擎 exit ${exitCode})${human ? `\n${human}` : ''}${result && !result.ok ? `\n引擎原因:${result.error ?? '(未给出)'}` : ''}`)
  }

  // 产物改名:<stem>_overlay.mov(voiced 编排带 _voiced 前缀,不覆盖纯动效版)
  const stem = overlayFile && overlayFile !== 'overlay.json' ? `${path.basename(epDir)}_voiced` : path.basename(epDir)
  const rename = (from, to) => { if (from && fs.existsSync(from)) fs.renameSync(from, to) }
  const movFinal = path.join(outDir, `${stem}_overlay.mov`)
  rename(result.mov, movFinal)
  if (result.webm) rename(result.webm, path.join(outDir, `${stem}_overlay.webm`))
  const oldStem = path.basename(result.mov).replace(/\.mov$/i, '')
  for (const suffix of ['-音效清单.txt', '-音效轨.m4a', '-合成说明.txt']) {
    const f = path.join(outDir, oldStem + suffix)
    if (fs.existsSync(f)) fs.renameSync(f, path.join(outDir, `${stem}_overlay${suffix}`))
  }

  return {
    mov: movFinal,
    sizeText: fmtSize(fs.statSync(movFinal).size),
    duration: outDuration,
    fps: outFps,
    ratioText,
    sfx: Boolean(result.sfxNote),
    webm: result.webm ? path.join(outDir, `${stem}_overlay.webm`) : null,
  }
}
