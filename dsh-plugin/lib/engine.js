/**
 * 渲染引擎(overlay-studio)服务管理:探测/拉起/等待/停止/Chromium 检查。
 * 改编自流水线 scripts/lib.mjs 的引擎部分;工作数据目录由插件配置提供。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

export function runDir(workspaceRoot) {
  return path.join(workspaceRoot, '.run')
}
export function pidFile(workspaceRoot) {
  return path.join(runDir(workspaceRoot), 'studio.pid')
}
export function logFile(workspaceRoot) {
  return path.join(runDir(workspaceRoot), 'studio.log')
}

export function engineUrl(cfg) {
  return `http://localhost:${cfg.enginePort ?? 5177}`
}

/** 引擎目录校验:只有真正用到引擎的环节(导出/体检/服务管理)才需要。 */
export function requireEngineRoot(cfg) {
  if (!fs.existsSync(cfg.engineRoot)) {
    throw new Error(
      `引擎目录不存在:${cfg.engineRoot}\n`
      + '本环节需要 overlay-studio 作为渲染引擎。获取方式:\n'
      + '  git clone https://github.com/jeszhou/overlay-studio.git\n'
      + '  cd overlay-studio/motion-playground && npm ci\n'
      + '然后把实际路径填进插件配置 engineRoot。配音/对齐/合成不需要引擎。',
    )
  }
}

/** 探测引擎 dev 服务是否就绪(vite 对任意路径都回页面,能连上就算活着)。 */
export async function probeEngine(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2500) })
    return res.ok || res.status === 404 || res.status === 304
  } catch {
    return false
  }
}

export async function waitEngine(url, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probeEngine(url)) return true
    await new Promise((r) => setTimeout(r, 600))
  }
  return false
}

/**
 * 确保引擎服务在跑:已就绪直接返回;没跑就后台拉起并等待就绪。
 * 直接 node + vite/bin/vite.js(Windows 上 Node 拒绝 spawn .cmd,EINVAL)。
 */
export async function ensureEngine(cfg, log = () => {}) {
  const url = engineUrl(cfg)
  if (await probeEngine(url)) return { started: false, url }
  const viteJs = path.join(cfg.engineRoot, 'node_modules', 'vite', 'bin', 'vite.js')
  if (!fs.existsSync(viteJs)) {
    throw new Error(`引擎依赖不完整(找不到 ${viteJs})。去引擎目录跑一次 npm ci。`)
  }
  fs.mkdirSync(runDir(cfg.workspaceRoot), { recursive: true })
  const out = fs.openSync(logFile(cfg.workspaceRoot), 'a')
  const child = spawn(process.execPath, [viteJs], {
    cwd: cfg.engineRoot,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
    env: process.env,
  })
  child.unref()
  fs.writeFileSync(pidFile(cfg.workspaceRoot), String(child.pid), 'utf8')
  log(`引擎服务启动中(pid ${child.pid})`)
  const ok = await waitEngine(url)
  if (!ok) {
    throw new Error(
      `引擎服务 ${url} 在 90 秒内没有就绪。日志:${logFile(cfg.workspaceRoot)}\n`
      + '常见原因:5177 端口被占(引擎故意不顺延端口)、依赖没装(引擎目录 npm ci)。',
    )
  }
  return { started: true, url }
}

/** 停掉本插件拉起的服务(只杀自己 pid 文件里记的,不碰用户手动开的)。 */
export function stopEngine(cfg) {
  const pf = pidFile(cfg.workspaceRoot)
  if (!fs.existsSync(pf)) {
    return { stopped: false, reason: '没有本插件记录的服务 pid(引擎可能没在跑,或是你手动开的,请自行关闭)' }
  }
  const pid = Number(fs.readFileSync(pf, 'utf8').trim())
  fs.rmSync(pf, { force: true })
  if (!Number.isFinite(pid) || pid <= 0) return { stopped: false, reason: 'pid 文件内容无效' }
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
      if (r.status !== 0) return { stopped: false, reason: `taskkill 失败(exit ${r.status}),进程可能已自行退出` }
    } else {
      process.kill(-pid, 'SIGTERM')
    }
    return { stopped: true }
  } catch (e) {
    return { stopped: false, reason: String(e?.message ?? e) }
  }
}

/** 查 puppeteer 的 Chromium 是否已缓存(引擎导出用它)。 */
export function chromiumStatus(engineRoot) {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? ''
  const cache = path.join(home, '.cache', 'puppeteer')
  const chromeDir = path.join(cache, 'chrome')
  if (fs.existsSync(chromeDir)) {
    const versions = fs.readdirSync(chromeDir).filter((n) => /^win|^mac|^linux/i.test(n))
    if (versions.length) return { installed: true, version: versions[0] }
  }
  return { installed: false, hint: `在引擎目录运行:npx puppeteer browsers install chrome (cwd=${engineRoot})` }
}
