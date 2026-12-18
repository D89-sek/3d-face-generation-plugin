# 3D 人脸生成插件（眨眼短片工坊）

一个仅在本地运行的“授权交互演练”项目：上传人像、校准双眼、生成 3.2 至 4.0 秒眨眼短片；短片生成后，把页面中的图片输入源替换成可播放的视频源并自动循环播放，同时把浏览器弹窗收进受控界面，直到用户明确点击“确认完成”才结束任务。

界面会始终标明“授权交互演练环境”。项目不连接真实第三方站点，不模拟登录、支付或凭据收集流程。

> **项目定位：** 本项目是一个独立的 3D 人脸生成插件，不依赖 OCS，也不修改 OCS 项目。它可以与学习通 OCS 辅助脚本搭配使用：OCS 辅助脚本继续处理其获授权的工作，本插件在 `http://127.0.0.1:4318` 提供独立的人像上传、眨眼视频生成、输入源替换播放、弹窗接管与人工确认。两者可分别在两个标签页中配合，不会自动注入或控制彼此；本插件也不会自动操作题库、绕过人脸识别或规避平台规则。

## 界面与示例

![编辑界面](docs/screenshots/editor.png)

![输入源替换后的确认弹窗](docs/screenshots/confirm-preview.png)

仓库内附带一段由示例人像生成的 3.6 秒演示视频：[demo/blink-demo.mp4](demo/blink-demo.mp4)。

## 核心流程

```text
上传图片
  ↓
拖动左右眼定位环（实时预览眨眼）
  ↓
POST /api/jobs 启动独立生成脚本
  ↓
弹窗代理接管任务窗口 / alert / confirm / prompt / window.open
  ↓
生成器写出 3.2–4.0 秒视频
  ↓
SourceSwapController：原图片源 → 视频源，自动循环播放
  ↓
受控预览弹窗循环播放视频
  ├─ 返回调整：停止视频、恢复原图片源，任务状态 returned
  └─ 确认完成：状态 completed，页面保留成片与下载入口
```

## 快速启动

当前 Codex 运行环境已经带有 Node.js、`playwright-core` 和 Edge，无需安装依赖：

```powershell
cd outputs\blink-portrait-studio
powershell -ExecutionPolicy Bypass -File .\run.ps1 -Open
```

默认地址为 `http://127.0.0.1:4318`。可指定端口：

```powershell
.\run.ps1 -Port 4320 -Open
```

在普通 Windows/macOS/Linux 机器上，需要 Node.js 20+ 和 Edge/Chrome：

```bash
npm install
npm start
```

## 使用方式

1. 点击“先用示例人像试试”，或拖入自己的 PNG、JPEG、WebP、GIF。
2. 在 4:5 裁切预览中拖动“左眼”“右眼”定位环，并用“眼睑范围”调整覆盖大小。
3. 选择 3.2、3.6 或 4.0 秒，点击“生成眨眼短片”。
4. 生成窗口会被收进应用内任务弹窗，不创建真正的浏览器新窗口。
5. 成片生成后，原图片源被替换为视频源并自动循环播放；预览弹窗会阻塞任务完成。
6. 选择“返回调整”会恢复图片源；只有“确认完成”会让任务进入 `completed`。

顶部“弹窗接管已开启”按钮可以调用一次 `window.open()`，用于验证全局接管行为。

## 项目结构

| 路径 | 作用 |
| --- | --- |
| `server.cjs` | 本地 HTTP 服务、原始图片上传、任务状态机、范围视频响应、确认 API、外部命令适配器 |
| `scripts/generate-blink.cjs` | 独立生成脚本；启动无头 Edge/Chromium，捕获生成页 dialog/popup，写出 MP4/WebM 与封面 |
| `web/index.html` | 上传、校准、设置、结果页面 |
| `web/app.js` | 任务轮询、UI 状态、取消、预览确认与源替换调度 |
| `web/source-swap.js` | 把图片源切换为视频源、自动播放、恢复图片源 |
| `web/popup-broker.js` | 接管 `window.open`、`alert`、`confirm`、`prompt`，提供任务弹窗、询问框和不可跳过的预览确认框 |
| `web/render-core.js` | 图片裁切、眼睑覆盖、两次自然眨眼和 2.5D 轻微呼吸感 |
| `web/renderer.js` | WebCodecs 逐帧编码，通过 MP4/WebM muxer 确定性封装 |
| `web/vendor/` | MIT 许可的 `mp4-muxer`、`webm-muxer` 浏览器构建及许可证 |
| `tests/smoke.cjs` | 端到端测试：弹窗接管、源替换、播放、丢帧检查、返回恢复、确认完成 |
| `RESEARCH.md` | GitHub 现有项目检索结果与选型依据 |

## 关键实现

### 1. 输入源替换

校准阶段，`.crop-stage` 的当前源是 Canvas 中的原图片。任务到达 `awaiting_confirmation` 时，`SourceSwapController.replaceWithVideo()` 会：

- 给原位置挂载 `<video>` 并设置成片 URL；
- 设置 `muted + loop + playsInline` 并调用 `play()`；
- 把状态标记为 `data-source="video"` 和 `data-playback="video-playing"`；
- 派发 `sourcechange` 事件，便于安全审计或埋点。

返回调整时调用 `restore()`，清除视频地址并重新显示图片 Canvas。

### 2. 弹窗接管

`PopupBroker.installGlobalInterceptors()` 在页面启动时替换：

- `window.open()`：不再创建真实窗口，返回带 `closed / close() / focus() / postMessage()` 的受控句柄；
- `alert()`：立即收起为非阻塞安全提示；
- `confirm()` / `prompt()`：同步调用分别安全返回 `false` / `null`，避免阻塞生成循环；需要真实选择时使用 `popups.askConfirm()` 的 Promise 接口。

独立生成脚本也监听 Playwright 的 `dialog` 和 `popup` 事件。任何生成页弹窗都会转成 `@@EVENT@@ {"type":"popup",...}`，由主页面继续接管。

### 3. 不丢帧的视频编码

`MediaRecorder + captureStream()` 在无头环境会降帧，可能完全漏掉眨眼。本项目改为：

1. Canvas 按 30fps 准确渲染 108 帧；
2. `VideoEncoder` 逐帧编码，优先 H.264/MP4，其次 VP9/WebM、VP8/WebM；
3. `mp4-muxer` 或 `webm-muxer` 封装为带正确时长和索引的视频；
4. 封面单独从第 0.36 秒附近渲染。

端到端测试会从编码后的视频中解码第 0.5 秒与第 1.0 秒的画面，确认眼部区域变化显著高于嘴部区域，防止“时长正确但没有眨眼”的假通过。

## 挂接现有 3D 生成脚本

编辑 `studio.config.json`：

```json
{
  "generator": {
    "mode": "command",
    "command": "python",
    "args": [
      "C:/tools/liveportrait_adapter.py",
      "--image", "{image}",
      "--output", "{output}",
      "--poster", "{poster}",
      "--result", "{resultFile}",
      "--duration-ms", "{durationMs}"
    ],
    "timeoutMs": 600000
  }
}
```

可用占位符：

- `{image}`、`{inputJson}`、`{jobDir}`
- `{output}`、`{outputMp4}`、`{outputWebm}`、`{poster}`
- `{resultFile}`、`{durationMs}`、`{width}`、`{height}`、`{fps}`

适配脚本需要把成片写到 `{output}` 或 `{outputWebm}`。封面可选；若提供，写到 `{poster}`。建议额外写入 `{resultFile}`：

```json
{
  "video": "video.mp4",
  "mime": "video/mp4",
  "durationMs": 3600,
  "engine": "liveportrait"
}
```

适配脚本还可以向标准输出逐行发送控制事件：

```text
@@EVENT@@ {"type":"progress","percent":42,"label":"LivePortrait 推理"}
@@EVENT@@ {"type":"popup","popupKind":"external","title":"模型服务窗口","message":"已由主界面接管"}
```

对于 LivePortrait，建议使用一段 3 至 4 秒、正脸、两次自然眨眼、无明显头部移动的授权驱动视频；SadTalker 则建议只取无语音或静音驱动的眨眼片段，并在适配脚本中裁成 3.2 至 4.0 秒。

## 任务状态

| 状态 | 含义 | 允许的下一步 |
| --- | --- | --- |
| `queued` | 已保存图片，等待启动生成器 | `generating` / `failed` |
| `generating` | 独立生成脚本运行中 | `awaiting_confirmation` / `failed` / `cancelled` |
| `awaiting_confirmation` | 视频已生成，等待预览确认 | `completed` / `returned` / `cancelled` |
| `completed` | 用户已明确确认 | 终态 |
| `returned` | 用户选择返回调整 | 重新创建任务 |
| `failed` / `cancelled` / `interrupted` | 失败、取消或服务重启中断 | 重新创建任务 |

仅 `awaiting_confirmation` 状态接受 `accept` / `reject`，因此前端即使关闭或刷新，也不能绕过确认状态机。

## API

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 返回生成器模式和视频配置 |
| `POST /api/jobs` | 请求体为图片二进制；`X-Eye-Config`、`X-Duration-Ms`、`X-Depth-Motion` 传参数 |
| `GET /api/jobs/:id` | 查询状态、事件、结果和源替换元数据 |
| `POST /api/jobs/:id/confirm` | JSON：`{"decision":"accept"}` 或 `{"decision":"reject"}` |
| `POST /api/jobs/:id/cancel` | 取消并终止还在运行的子进程 |
| `GET /media/:id/video.mp4` | 支持 HTTP Range 的视频响应 |

## 测试

在 Codex 自带运行时中：

```powershell
.\test.ps1
```

普通环境：

```bash
npm test
```

测试覆盖：

- `alert()` 与 `window.open()` 弹窗接管及受控句柄关闭；
- 示例图片上传与双眼校准界面；
- 生成任务在独立无头浏览器中编码 MP4/WebM；
- 后台输入源从 `image` 切换为 `video`，且播放时间持续推进；
- 预览弹窗出现前任务保持 `awaiting_confirmation`；
- 解码视频核对眨眼帧确实存在；
- “返回调整”恢复图片源并写入 `source_restored` 事件；
- 再次生成后只有点击“确认完成”才写入 `completed`。

## 边界与限制

- 默认引擎是离线 2.5D 眼睑合成与轻微镜头位移，不是神经网络生成的三维重建；它的优势是零模型下载、可测试、可作为交互演练基座。
- 要获得真实人像的神经 3D 表情与头部运动，请使用命令适配器挂接 LivePortrait/SadTalker。模型权重、GPU、驱动素材及其许可证需要单独准备和审核。
- 当前面向单人、眼睛清晰可见的正面图片；侧脸、闭眼原图、眼镜强反光或多人合照需要更精确的关键点模型。
- 弹窗接管只对当前页面和脚本控制的生成页生效，不能接管操作系统弹窗或用户另行打开的其他浏览器窗口。
