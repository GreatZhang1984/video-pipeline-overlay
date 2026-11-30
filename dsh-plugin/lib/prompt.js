/**
 * System-prompt workflow section for the overlay pipeline.
 * 精简常驻段:主链与红线;完整编排规则在插件 SKILL.md,编排前按需读取。
 */
export const PIPELINE_SECTION = `## Overlay 动效流水线（SRT → 动效视频）

把口播 SRT 编排成动效卡片时间轴，导出透明 MOV（叠回剪辑软件原片），或加克隆配音出完整成片。

**工具链顺序**：
1. overlay_pipeline_check 体检（首次/换机）
2. overlay_pipeline_new_episode 建集 → 口播 SRT 放 source.srt
3. 编排：读插件 SKILL.md（先分段「章→段→元素」再配卡，23 种 kind 白名单，禁排 focus-card/ui-callout——无口播视频），写 episodes/<集>/overlay.json（theme/ratio 先问用户，srt 数组一并写入）
4. overlay_pipeline_lint → error 必修
5. overlay_pipeline_export 导出透明 MOV
6. 可选配音：overlay_pipeline_tts → overlay_pipeline_remap → overlay_pipeline_lint(voiced) → overlay_pipeline_export(overlay="overlay.voiced.json") → overlay_pipeline_compose 完整成片

**硬规则**：start/end 必须来自 SRT 真实时间；卡内节奏参数(stepMs/times/cps)按 SRT 实际时长推算；lintOff 字段原样保留；一段一色(blue/alert/orange)；相邻卡不同 kind；宁多毋缺。`
