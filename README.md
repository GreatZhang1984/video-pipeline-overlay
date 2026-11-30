# 口播 SRT → 动效视频流水线（V2）

一条命令式流水线：把带时间码的 **SRT 字幕**编排成动效卡片时间轴，导出**带透明通道的 MOV**，叠回剪映等剪辑软件的口播原片即成片。

渲染引擎直接复用 [overlay-studio](../overlay-studio)（无头 Chrome 逐帧渲染 + FFmpeg 编码），本流水线只做三件事：**编排（AI）→ 体检（lint）→ 导出（一键）**。

## 目录结构

```
视频流水线V2/
├── SKILL.md                 AI 编排技能书（SRT → overlay JSON 的全部规则）
├── pipeline.config.json     引擎路径 / 端口 / 导出参数
├── STATUS.template.md       集级接力模板
├── 我的偏好.default.md       出厂中性取值表（升级覆盖，勿改）
├── scripts/
│   ├── studio.mjs           引擎服务：check / start / stop / status / install-browser
│   ├── new-episode.mjs      新建集目录
│   ├── lint.mjs             体检（error 拦截）
│   ├── export-mov.mjs       端到端导出透明 MOV
│   └── lib.mjs              公共库
└── episodes/
    └── <集名>/              一集一目录
        ├── source.srt       输入：口播字幕
        ├── overlay.json     编排（AI 产出，可进编辑台微调）
        ├── STATUS.md        接力状态
        └── output/          成片落这里
```

## 快速开始

```bash
# 0) 体检环境（Node≥22.12 / ffmpeg / Chromium / 引擎）
node scripts/studio.mjs check

# 1) 建集目录
node scripts/new-episode.mjs EP01_我的第一期

# 2) 把 SRT 粘进 episodes/EP01_我的第一期/source.srt，然后让 AI 编排
#    （AI 按 SKILL.md 分段、配卡，写 overlay.json）

# 3) 体检（AI 编排后自会跑；手改后可单跑）
node scripts/lint.mjs episodes/EP01_我的第一期/overlay.json --duration 60

# 4) 导出透明 MOV（自动起引擎服务、逐帧渲染、编码、混音效）
node scripts/export-mov.mjs episodes/EP01_我的第一期
```

成片：`episodes/<集名>/output/<集名>_overlay.mov`（ProRes 4444 透明通道 + 音效轨）。

## 合成（剪辑软件里）

把 MOV 拖到口播轨道**上方**，对齐第 0 帧。动效时间轴与 SRT 完全一致，不用逐卡对时间。音效已混进 MOV 音轨，嫌吵就在剪辑里压低 -12~-18dB。

## 微调（可选）

想手调时：`cd D:\overlaystudio\overlay-studio\motion-playground && npm run dev` → 浏览器开 http://localhost:5177 → 「📥 导入 JSON」选集目录的 `overlay.json` → 逐卡微调 → 编辑台直接导出，或把改完的 JSON 拷回集目录再跑 export-mov。

> 注意：编辑台里加 `focus-card` / `ui-callout` 这两张卡需要口播视频/录屏素材，自动编排不会排它们。

## 设计决策（为什么这样搭）

| 决策 | 理由 |
|---|---|
| 引擎零拷贝，直接引用 overlay-studio | 渲染链路（虚拟时钟逐帧、透明编码、音效混轨、进度看门狗）非常复杂且有大量实战修补，复制副本会失去上游升级 |
| 编排规则与引擎 skill 同源 | overlay.json 双向兼容：本流水线导出的编排随时可进编辑台微调；「学一下」机制共用引擎 review-logs |
| 无口播模式禁排 focus-card / ui-callout | 输入只有 SRT，这两张卡需要真实画面参与渲染，排了必出空画面 |
| lint 作为导出硬闸 | 占位文案残留、时间越界是硬伤，error 清零才允许渲染（省下几分钟渲染时间的返工） |
| 成片时长取最晚卡 end +0.3s | 透明层只承载动效；卡片在 end 前完成淡出，余量防帧边界截尾 |
| 导出前自动起引擎、产物自动改名 | 一条命令完成全部；`<集名>_overlay.mov` 让多期成片互不覆盖 |

## 引擎服务

- 固定端口 5177（引擎设计如此，localStorage 按 origin 隔离，不顺延）。
- `export-mov.mjs` 会自动拉起并复用；手动管理用 `node scripts/studio.mjs start|stop|status`。
- `stop` 只杀本流水线拉起的服务，不碰用户手动开的。

## 完整成片（可选：加克隆配音）

默认产出透明动效层（叠回你的口播原片）。要直接出「动效+声音」的完整成片，用 MiniMax 克隆音色配音：

```bash
# 0) 准备(一次):MiniMax 开放平台注册+实名 → 创建 API Key → 存到 .run/minimax.key
#    克隆音色(网页 API 调试台 Voice Cloning 或 API),把 voice_id 填进 pipeline.config.json
# 1) 逐句合成配音并实测时长(自动写入 voice/voice-map.json)
node scripts/tts.mjs episodes/<集名>
# 2) 按配音实测节奏重排编排时间轴(卡片起止/章节切换点/卡内节奏全部跟随声音)
node scripts/remap.mjs episodes/<集名>
# 3) 导出对齐后的动效层(产物名带 _voiced,不覆盖纯动效版)
node scripts/export-mov.mjs episodes/<集名> --overlay overlay.voiced.json
# 4) 动效+底色+配音 → 有声成片 MP4
node scripts/compose.mjs episodes/<集名>
```

成片：`episodes/<集名>/output/<集名>_成片.mp4`。注意 MiniMax 克隆需实名认证；克隆音色 7 天内未正式调用会被回收。t2a_v2 走云端，涉密内容勿用。

## 常见问题

**双击 MOV 报「缺少编解码器 0xc00d5212」？**
正常现象。ProRes 4444 是专业剪辑编码，Windows 自带播放器不支持；剪映/Pr/DaVinci 都能正常导入。
想先在电脑上看效果，转一个 H.264 预览版（透明处合成黑底，剪映合成后观感以实际原片为准）：

```bash
ffmpeg -y -i episodes/<集名>/output/<集名>_overlay.mov -c:v libx264 -crf 18 -preset fast -pix_fmt yuv420p -c:a aac -b:a 128k -movflags +faststart episodes/<集名>/output/<集名>_预览版_黑底.mp4
```
