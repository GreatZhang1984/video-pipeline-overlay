/**
 * Configuration resolution for the overlay pipeline plugin.
 * engineRoot: overlay-studio 渲染引擎(motion-playground 目录)。
 * workspaceRoot: 工作数据根(episodes/ 落这里),与插件代码分离。
 */

export const DEFAULT_CONFIG = {
  /** overlay-studio 渲染引擎的 motion-playground 目录(导出与体检需要;配音/对齐/合成不需要)。 */
  engineRoot: 'D:\\overlaystudio\\overlay-studio\\motion-playground',
  /** 工作数据根目录:episodes/、.run/ 落这里。 */
  workspaceRoot: 'D:\\视频流水线V2',
  /** 透明 MOV 导出默认值(工具参数可逐次覆盖)。 */
  exportFps: 30,
  exportOutputs: ['mov'],
  exportSpeed: 1,
  /** MiniMax 克隆音色 TTS。voiceId 为空时 overlay_pipeline_tts 会给出明确指引。 */
  minimaxHost: 'https://api.minimax.cn',
  minimaxModel: 'speech-2.8-hd',
  minimaxVoiceId: '',
  minimaxSpeed: 1,
  minimaxGapSec: 0.12,
  /** API Key 读取:环境变量 MINIMAX_API_KEY 优先,否则读 workspaceRoot 下该相对路径文件。 */
  minimaxApiKeyFile: '.run/minimax.key',
  /** 完整成片合成底色。 */
  composeBg: '0x101010',
  /** 是否注册系统提示词工作流段。 */
  promptSection: true,
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim() !== ''
}

export function resolveConfig(config = {}, warn = () => {}) {
  const c = { ...DEFAULT_CONFIG, ...(config ?? {}) }
  if (!isNonEmptyString(c.engineRoot)) {
    warn('engineRoot 为空:导出与体检工具将不可用,配音/对齐/合成不受影响。')
  }
  if (!isNonEmptyString(c.workspaceRoot)) {
    throw new Error('workspaceRoot 必须是非空字符串(工作数据根目录)')
  }
  if (!Array.isArray(c.exportOutputs) || !c.exportOutputs.includes('mov')) {
    c.exportOutputs = ['mov']
  }
  return c
}

/** index.js 顶部 export 的 Config schema(激活时校验行 config)。 */
export const Config = {
  type: 'object',
  properties: {
    engineRoot: { type: 'string', description: 'overlay-studio 渲染引擎的 motion-playground 目录(导出与体检需要)' },
    workspaceRoot: { type: 'string', description: '工作数据根目录(episodes/ 落这里)' },
    exportFps: { type: 'number', description: '导出帧率默认值' },
    exportSpeed: { type: 'number', description: '动画速度倍率默认值' },
    minimaxHost: { type: 'string', description: 'MiniMax API host(国内 api.minimax.cn / 国际 api.minimax.io)' },
    minimaxModel: { type: 'string', description: 'MiniMax TTS 模型名' },
    minimaxVoiceId: { type: 'string', description: '克隆音色 ID(开放平台克隆后得到)' },
    minimaxSpeed: { type: 'number', description: '配音语速' },
    minimaxGapSec: { type: 'number', description: '句间停顿秒数' },
    minimaxApiKeyFile: { type: 'string', description: 'API Key 文件相对 workspaceRoot 的路径;环境变量 MINIMAX_API_KEY 优先' },
    composeBg: { type: 'string', description: '完整成片合成底色' },
    promptSection: { type: 'boolean', description: '是否注册系统提示词工作流段' },
  },
  additionalProperties: true,
}
