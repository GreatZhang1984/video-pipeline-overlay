# @local/overlay-pipeline

DSH 插件：口播 SRT 转动效视频流水线。编排体检硬闸、透明 ProRes MOV 导出（复用本地 overlay-studio 引擎）、MiniMax 克隆配音、配音节奏时间轴对齐、完整成片合成。

- 详情见 `docs/DETAIL.md`；编排规则见 `SKILL.md`。
- 源码与工作数据分离：插件只含代码，`episodes/` 等工作数据在配置的 `workspaceRoot` 下。
- 上游说明（编排体系与引擎的关系）见 https://github.com/GreatZhang1984/video-pipeline-overlay
