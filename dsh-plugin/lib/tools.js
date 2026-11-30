/**
 * The eight overlay-pipeline tools, constructed as plain ToolDefinition
 * objects. Pipeline order the agent orchestrates:
 *   check → new_episode → (AI 编排 overlay.json → lint) → export → [tts → remap → export(voiced) → compose]
 * 配音/对齐/合成三环不依赖引擎;导出与体检需要 overlay-studio(见 check 的提示)。
 */
import path from 'node:path'
import fs from 'node:fs'
import {
  engineUrl, probeEngine, ensureEngine, stopEngine, chromiumStatus, requireEngineRoot,
} from './engine.js'
import { parseSrt, newEpisode, runLint, resolveEpisodeDir, readOverlayDoc, fail, text, fmtSize } from './episode.js'
import { exportOverlay } from './export.js'
import { synthVoiceover } from './tts.js'
import { remapOverlay } from './remap.js'
import { composeVideo } from './compose.js'

const ANY_OUTPUT = {}

function collectLog(limit = 40) {
  const rows = []
  return {
    log: (line) => {
      rows.push(String(line))
      if (rows.length > limit) rows.splice(0, rows.length - limit)
    },
    rows,
  }
}

async function probeBin(name, args, hint, checks) {
  try {
    const { spawnSync } = await import('node:child_process')
    const r = spawnSync(name, args, { stdio: 'ignore', timeout: 10_000, windowsHide: true })
    checks.push({ ok: r.status === 0, name, detail: r.status === 0 ? '可用' : `退出码 ${r.status}`, hint: r.status === 0 ? undefined : hint })
  } catch (e) {
    checks.push({ ok: false, name, detail: '无法执行', hint })
  }
}

export function createTools(cfg) {
  const tools = []

  /* 1. overlay_pipeline_check ---------------------------------------- */
  tools.push({
    name: 'overlay_pipeline_check',
    description:
      '检查流水线环境依赖：Node≥22.12、FFmpeg/FFprobe、overlay-studio 渲染引擎目录与依赖、渲染 Chromium、'
      + '引擎 dev 服务(5177)连通性。逐项给出状态与安装提示。首次使用或换机器后先运行。'
      + '配音/对齐/合成三环不依赖引擎；导出与体检需要引擎。',
    parameters: { type: 'object', properties: {} },
    output: { schema: ANY_OUTPUT },
    timeoutMs: 120_000,
    isConcurrencySafe: () => true,
    async execute() {
      const checks = []
      const nodeMajor = Number(process.versions.node.split('.')[0])
      checks.push({ ok: nodeMajor >= 22, name: 'Node ≥ 22.12', detail: `当前 ${process.versions.node}`, hint: nodeMajor >= 22 ? undefined : '安装 Node.js 22.12+' })
      await probeBin('ffmpeg', ['-version'], '安装 FFmpeg(winget install --id Gyan.FFmpeg -e)', checks)
      await probeBin('ffprobe', ['-version'], '随 FFmpeg 一起安装', checks)
      const engineOk = cfg.engineRoot && fs.existsSync(cfg.engineRoot)
      checks.push({ ok: Boolean(engineOk), name: '引擎目录', detail: cfg.engineRoot, hint: engineOk ? undefined : 'git clone https://github.com/jeszhou/overlay-studio 并填进插件配置 engineRoot(导出/体检需要)' })
      checks.push({
        ok: Boolean(engineOk && fs.existsSync(path.join(cfg.engineRoot, 'node_modules', 'puppeteer'))),
        name: '引擎依赖(node_modules)',
        detail: engineOk && fs.existsSync(path.join(cfg.engineRoot, 'node_modules', 'puppeteer')) ? '已安装' : '缺失',
        hint: '缺则去引擎目录 npm ci',
      })
      const chrome = engineOk ? chromiumStatus(cfg.engineRoot) : { installed: false, hint: '引擎目录缺失' }
      checks.push({ ok: chrome.installed, name: '渲染 Chromium', detail: chrome.installed ? chrome.version : '未缓存', hint: chrome.installed ? undefined : chrome.hint })
      const url = engineUrl(cfg)
      const running = await probeEngine(url)
      checks.push({ ok: true, name: `引擎服务 ${url}`, detail: running ? '运行中' : '未运行(导出前自动拉起)', hint: undefined })
      const workspaceOk = fs.existsSync(cfg.workspaceRoot)
      checks.push({ ok: workspaceOk, name: '工作数据目录', detail: cfg.workspaceRoot, hint: workspaceOk ? undefined : '目录将在首次建集时自动创建' })
      const keyFile = cfg.minimaxApiKeyFile
        ? (path.isAbsolute(cfg.minimaxApiKeyFile) ? cfg.minimaxApiKeyFile : path.join(cfg.workspaceRoot, cfg.minimaxApiKeyFile))
        : path.join(cfg.workspaceRoot, '.run', 'minimax.key')
      const hasKey = Boolean(process.env.MINIMAX_API_KEY) || fs.existsSync(keyFile)
      const hasVoice = Boolean(cfg.minimaxVoiceId)
      checks.push({ ok: hasKey && hasVoice, name: 'MiniMax 克隆配音', detail: hasKey && hasVoice ? 'Key 与音色已配置' : `Key:${hasKey ? '✓' : '✗'} 音色ID:${hasVoice ? '✓' : '✗'}`, hint: hasKey && hasVoice ? undefined : '开放平台注册+实名 → API Key 存 .run/minimax.key → 克隆音色后把 voice_id 填进插件配置 minimaxVoiceId' })
      const ok = checks.every((c) => c.ok)
      return { ok, checks }
    },
    render: (_args, value) => {
      const rows = value.checks.map((c) => `${c.ok ? '✓' : (c.name.includes('引擎服务') ? '—' : '✗')} ${c.name}: ${c.detail}${c.hint ? `\n  → ${c.hint}` : ''}`)
      rows.push('', value.ok ? '环境就绪,流水线全部能力可用。' : '存在缺失项:导出/体检需补齐引擎;配音需补齐 MiniMax 配置。')
      return text(rows.join('\n'))
    },
  })

  /* 2. overlay_pipeline_engine --------------------------------------- */
  tools.push({
    name: 'overlay_pipeline_engine',
    description:
      '管理 overlay-studio 渲染引擎 dev 服务(5177 端口)：start 后台拉起并等待就绪；stop 只停本插件拉起的服务；'
      + 'status 探测；install-browser 下载渲染用 Chromium(首次导出前需要一次)。导出工具会自动拉起服务，通常无需手动 start。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'stop', 'status', 'install-browser'], description: '要执行的服务管理动作。' },
      },
      required: ['action'],
    },
    output: { schema: ANY_OUTPUT },
    timeoutMs: 300_000,
    isConcurrencySafe: () => false,
    async execute(args) {
      requireEngineRoot(cfg)
      const url = engineUrl(cfg)
      if (args.action === 'start') {
        const { started } = await ensureEngine(cfg, (l) => l)
        return { action: 'start', url, started }
      }
      if (args.action === 'stop') {
        return { action: 'stop', ...stopEngine(cfg) }
      }
      if (args.action === 'status') {
        const running = await probeEngine(url)
        return { action: 'status', url, running, pid: fs.existsSync(path.join(cfg.workspaceRoot, '.run', 'studio.pid')) ? fs.readFileSync(path.join(cfg.workspaceRoot, '.run', 'studio.pid'), 'utf8').trim() : null }
      }
      // install-browser
      const { spawnSync } = await import('node:child_process')
      const cli = path.join(cfg.engineRoot, 'node_modules', 'puppeteer', 'lib', 'puppeteer', 'node', 'cli.js')
      if (!fs.existsSync(cli)) fail(`引擎依赖不完整(找不到 ${cli})。去引擎目录跑一次 npm ci。`)
      const r = spawnSync(process.execPath, [cli, 'browsers', 'install', 'chrome'], { cwd: cfg.engineRoot, stdio: 'ignore', windowsHide: true, timeout: 600_000 })
      if (r.status !== 0) fail('Chromium 下载失败,请检查网络后重试。')
      const s = chromiumStatus(cfg.engineRoot)
      return { action: 'install-browser', version: s.installed ? s.version : null, installed: s.installed }
    },
    render: (_args, value) => {
      if (value.action === 'start') return text([value.started ? `引擎服务已拉起: ${value.url}` : `引擎已在运行(复用): ${value.url}`].join('\n'))
      if (value.action === 'stop') return text(value.stopped ? '引擎服务已停止。' : `未停止:${value.reason}`)
      if (value.action === 'status') return text(`${value.running ? '运行中' : '未运行'}:${value.url}${value.pid ? `(pid ${value.pid})` : ''}`)
      return text(value.installed ? `Chromium 就绪:${value.version}` : '下载完成但未检测到缓存,请重跑 check。')
    },
  })

  /* 3. overlay_pipeline_new_episode ---------------------------------- */
  tools.push({
    name: 'overlay_pipeline_new_episode',
    description:
      '创建一集的流水线目录(episodes/<集名>/，含 output/ 子目录、source.srt 占位与 STATUS.md 接力状态)。'
      + '已存在的同名集目录不会被覆盖。创建后把口播 SRT 放为 source.srt，然后按 SKILL 规则编排 overlay.json。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '集名，如 "EP01_为什么你的视频没人看"。不含路径分隔符。' },
      },
      required: ['name'],
    },
    output: { schema: ANY_OUTPUT },
    timeoutMs: 30_000,
    isConcurrencySafe: () => false,
    async execute(args) {
      fs.mkdirSync(cfg.workspaceRoot, { recursive: true })
      const epDir = newEpisode(cfg.workspaceRoot, args.name)
      return { dir: epDir, skillPath: path.join(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '..', 'SKILL.md') }
    },
    render: (_args, value) => text([
      `集目录已创建:${value.dir}`,
      `下一步:把 SRT 粘进 source.srt → 按 ${value.skillPath} 的规则编排 → 写 overlay.json → overlay_pipeline_lint → overlay_pipeline_export`,
    ].join('\n')),
  })

  /* 4. overlay_pipeline_lint ----------------------------------------- */
  tools.push({
    name: 'overlay_pipeline_lint',
    description:
      '编排体检：跑 overlay-studio 的 lint 规则检查动效编排 JSON(占位文案残留/时间越界/快闪/叠卡等)。' +
      '有 error 时退出码非零(必须修完才能导出)；warn 不影响(人判优先，可在卡上加 lintOff 忽略)。需要引擎。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '集目录(绝对路径，或相对工作数据根)。' },
        overlay: { type: 'string', description: '编排文件名，默认 overlay.json；配音对齐版传 overlay.voiced.json。' },
        duration: { type: 'number', description: '视频总秒数(用于越界检查)；缺省取编排最晚 end。' },
      },
      required: ['dir'],
    },
    output: { schema: ANY_OUTPUT },
    timeoutMs: 180_000,
    isConcurrencySafe: () => true,
    async execute(args) {
      requireEngineRoot(cfg)
      const epDir = resolveEpisodeDir(cfg.workspaceRoot, args.dir)
      const overlayFile = args.overlay ?? 'overlay.json'
      const { doc, overlayPath } = readOverlayDoc(epDir, overlayFile)
      const duration = args.duration ?? Math.ceil(Math.max(...doc.cards.map((c) => Number(c.end) || 0)))
      const r = runLint(cfg.engineRoot, overlayPath, duration)
      return { overlayPath, duration, status: r.status, error: r.error, output: (r.output ?? '').slice(-4000) }
    },
    render: (_args, value) => {
      if (value.status === null) return text(`lint 没能运行:${value.error}`)
      return text([value.output.trim(), '', value.status === 0 ? '✅ 体检通过(error 0)。' : `❌ 有 error(exit ${value.status})，修完再导出。`].join('\n'))
    },
  })

  /* 5. overlay_pipeline_export --------------------------------------- */
  tools.push({
    name: 'overlay_pipeline_export',
    description:
      '导出透明动效层：编排 JSON → 带 alpha 通道的 ProRes 4444 MOV(音效自动混入音轨)。' +
      '导出前自动跑体检(error 拦截)并自动拉起引擎服务。渲染耗时约为视频时长的 8-15 倍，长视频会很久。' +
      '产物: <集目录>/output/<集名>_overlay.mov；配音对齐版(overlay=overlay.voiced.json)产物名带 _voiced，不覆盖纯动效版。需要引擎。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '集目录。' },
        overlay: { type: 'string', description: '编排文件名，默认 overlay.json；配音对齐版传 overlay.voiced.json。' },
        fps: { type: 'number', description: '导出帧率，默认取插件配置(30)。' },
        outputs: { type: 'array', items: { type: 'string', enum: ['mov', 'webm'] }, description: '输出格式；MOV 必选，可选加 webm。' },
        speed: { type: 'number', description: '动画速度倍率，默认取插件配置(1)。' },
        duration: { type: 'number', description: '成片秒数；缺省取编排最晚 end 向上取整 + 0.3s。' },
        keepFrames: { type: 'boolean', description: '保留 PNG 中间产物(排障用，占数 GB)。' },
        skipLint: { type: 'boolean', description: '跳过导出前体检(默认必跑)。' },
      },
      required: ['dir'],
    },
    output: { schema: ANY_OUTPUT },
    timeoutMs: 7_200_000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      requireEngineRoot(cfg)
      const epDir = resolveEpisodeDir(cfg.workspaceRoot, args.dir)
      const { log, rows } = collectLog()
      const result = await exportOverlay(cfg, {
        epDir,
        overlayFile: args.overlay ?? 'overlay.json',
        fps: args.fps,
        outputs: args.outputs,
        speed: args.speed,
        duration: args.duration,
        keepFrames: args.keepFrames,
        skipLint: args.skipLint,
        log,
      })
      if (exec?.signal?.aborted) throw new Error('导出被取消')
      return { ...result, log: rows.slice(-25) }
    },
    render: (_args, value) => text([
      ...value.log,
      '',
      `✅ ${value.mov}`,
      `   ${value.sizeText} · ${value.duration}s · ${value.fps}fps · ${value.ratioText} · 透明通道 ProRes 4444${value.sfx ? ' · 含音效' : ''}`,
      '回剪辑软件:MOV 拖到口播轨道上方对齐第 0 帧。',
    ].join('\n')),
  })

  /* 6. overlay_pipeline_tts ------------------------------------------ */
  tools.push({
    name: 'overlay_pipeline_tts',
    description:
      '克隆音色配音：集目录 source.srt → MiniMax T2A 逐句合成 → 实测每句时长 → 拼接 voice.wav 并写句级时间映射 voice-map.json。' +
      '需要插件配置 minimaxVoiceId 与 API Key(.run/minimax.key 或环境变量 MINIMAX_API_KEY)。内容会上传 MiniMax 云端，涉密内容勿用。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '集目录。' },
        gapSec: { type: 'number', description: '句间停顿秒数，默认取插件配置(0.12)。' },
        speed: { type: 'number', description: '语速，默认取插件配置(1)。' },
        voiceId: { type: 'string', description: '本次覆盖用的克隆音色 ID；默认取插件配置。' },
      },
      required: ['dir'],
    },
    output: { schema: ANY_OUTPUT },
    timeoutMs: 600_000,
    isConcurrencySafe: () => false,
    async execute(args) {
      const epDir = resolveEpisodeDir(cfg.workspaceRoot, args.dir)
      const { log, rows } = collectLog()
      const result = await synthVoiceover(cfg, {
        epDir,
        gapSec: args.gapSec,
        speed: args.speed,
        voiceId: args.voiceId,
        log,
      })
      return { ...result, log: rows.slice(-30) }
    },
    render: (_args, value) => text([
      ...value.log,
      '',
      `✅ 口播音频:${value.voiceWav}`,
      `   ${value.totalSec.toFixed(2)}s(原 SRT ${value.oldEnd.toFixed(2)}s)· ${value.lineCount} 句`,
      `下一步: overlay_pipeline_remap 重排编排时间轴 → overlay_pipeline_export --overlay overlay.voiced.json → overlay_pipeline_compose`,
    ].join('\n')),
  })

  /* 7. overlay_pipeline_remap ---------------------------------------- */
  tools.push({
    name: 'overlay_pipeline_remap',
    description:
      '时间轴对齐：按配音实测节奏(voice/voice-map.json)重排编排时间轴 → overlay.voiced.json。' +
      '卡片起止、章节切换点、doc.srt 按句区间线性插值；卡内节奏参数(stepMs/times/cps 等)按本卡时长缩放比等比缩放。' +
      '这是「动效与声音不错位」的关键步骤。前置: overlay_pipeline_tts 已跑完。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '集目录。' },
        in: { type: 'string', description: '输入编排文件名，默认 overlay.json。' },
        out: { type: 'string', description: '输出编排文件名，默认 overlay.voiced.json。' },
      },
      required: ['dir'],
    },
    output: { schema: ANY_OUTPUT },
    timeoutMs: 60_000,
    isConcurrencySafe: () => true,
    async execute(args) {
      const epDir = resolveEpisodeDir(cfg.workspaceRoot, args.dir)
      return remapOverlay(epDir, args.in ?? 'overlay.json', args.out ?? 'overlay.voiced.json')
    },
    render: (_args, value) => text([
      `✅ 时间轴已按配音重排:${value.outPath}`,
      `   ${value.cardCount} 张卡 · 原轴 ${value.oldEnd.toFixed(2)}s → 配音轴 ${value.newEnd.toFixed(2)}s`,
      `下一步: overlay_pipeline_lint(dir, overlay="overlay.voiced.json") → overlay_pipeline_export(dir, overlay="overlay.voiced.json")`,
    ].join('\n')),
  })

  /* 8. overlay_pipeline_compose -------------------------------------- */
  tools.push({
    name: 'overlay_pipeline_compose',
    description:
      '合成完整成片：透明动效 MOV + 底色 + 配音 voice.wav → 有声 MP4(H.264+AAC，双击可播，可直接发布)。' +
      '旁白为主，动效层自带音轨自动压低混合。优先用配音对齐版 MOV(_voiced)；没有配音时无法合成。不需要引擎。',
    parameters: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: '集目录。' },
        bg: { type: 'string', description: '底色(ffmpeg color 值)，默认取插件配置(0x101010 深灰黑)。' },
        overlay: { type: 'string', description: '指定动效层 MOV 文件名(output/ 下)；默认先找 <集名>_voiced_overlay.mov 再回退纯动效版。' },
      },
      required: ['dir'],
    },
    output: { schema: ANY_OUTPUT },
    timeoutMs: 600_000,
    isConcurrencySafe: () => false,
    async execute(args) {
      const epDir = resolveEpisodeDir(cfg.workspaceRoot, args.dir)
      return composeVideo(epDir, { bg: args.bg ?? cfg.composeBg, overlayFile: args.overlay })
    },
    render: (_args, value) => text([
      `✅ ${value.mp4}`,
      `   ${value.sizeText} · ${value.durationSec ? `${value.durationSec.toFixed(1)}s` : '时长取配音'} · ${value.width}x${value.height} · H.264+AAC${value.sfxMixed ? ' · 音效已混入' : ''}`,
      value.usedVoicedMov ? '动效层已与配音对齐。' : '⚠️ 用的是纯动效版(未与配音对齐)；建议先 remap + export voiced 版。',
    ].join('\n')),
  })

  return tools.map((t) => {
    // ToolDefinition 契约:渲染器属于 output({ schema, render, presentationMeta? })
    const { render, ...rest } = t
    if (typeof render === 'function') rest.output = { ...rest.output, render }
    return rest
  })
}
