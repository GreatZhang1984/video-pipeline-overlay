# Overlay 动效流水线

把口播 SRT 变成动效视频的本地流水线。AI 按 SKILL 规则把字幕编排成动效卡片时间轴（23 种卡型白名单、先分段再配卡），经本地 overlay-studio 引擎逐帧渲染导出**带透明通道的 ProRes 4444 MOV**，叠回剪映等剪辑软件的口播原片即成片；也可用 MiniMax 克隆音色配音，自动对齐时间轴后合成可直接发布的完整 MP4。

## 工具

| 工具 | 作用 | 需要引擎 |
|---|---|---|
| `overlay_pipeline_check` | 环境体检（Node/FFmpeg/引擎/Chromium/服务/配音配置） | 只读 |
| `overlay_pipeline_engine` | 引擎 dev 服务 start/stop/status、下载渲染 Chromium | 是 |
| `overlay_pipeline_new_episode` | 新建集目录（source.srt 占位 + STATUS.md） | 否 |
| `overlay_pipeline_lint` | 编排体检（error 硬闸） | 是 |
| `overlay_pipeline_export` | 导出透明 MOV（自动体检 + 自动起服务） | 是 |
| `overlay_pipeline_tts` | MiniMax 克隆音色逐句配音 + 句级时间映射 | 否 |
| `overlay_pipeline_remap` | 编排时间轴按配音实测节奏重排 | 否 |
| `overlay_pipeline_compose` | 动效层 + 底色 + 配音 → 完整成片 MP4 | 否 |

## 典型流程

纯动效层：`new_episode` → 放 SRT → 按 SKILL.md 编排 overlay.json → `lint` → `export` → MOV 交付剪辑软件合成。

完整成片：上述之后 `tts` → `remap` → `lint(voiced)` → `export(voiced)` → `compose` → `<集名>_成片.mp4`。

## 配置（cordis.patch.yml）

- `engineRoot`：overlay-studio 的 motion-playground 目录（导出与体检需要）。
- `workspaceRoot`：工作数据根（episodes/ 落这里）。
- `minimaxVoiceId` / `minimaxApiKeyFile`：克隆配音（开放平台实名 + API Key + 音色克隆）。
- `exportFps` / `exportSpeed` / `composeBg`：导出与合成默认值。

## 限制

- 导出与体检需要本地 overlay-studio 引擎（`git clone` + `npm ci` 后把路径填进 `engineRoot`）；配音、时间轴对齐、成片合成不需要引擎。
- MiniMax `t2a_v2` 走云端，涉密内容勿用；克隆音色需实名认证，7 天未调用会被回收。
- ProRes 4444 MOV Windows 自带播放器不能预览（0xc00d5212），属正常——用剪辑软件导入，或 ffmpeg 转 H.264 预览版。
- 渲染耗时约为视频时长的 8-15 倍；导出需要数 GB 临时磁盘空间。
