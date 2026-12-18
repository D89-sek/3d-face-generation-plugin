# GitHub 调研与取舍

检索日期：2026-12-18

## 检索目标

优先确认 GitHub 上是否已有同时覆盖以下环节的现成项目：

1. 上传一张人像图片；
2. 生成 3 至 4 秒、包含自然眨眼的视频；
3. 在生成期间接管浏览器弹窗；
4. 把输入源替换为可播放的视频；
5. 在受控弹窗中播放，并阻塞到用户明确确认。

## 找到的相近项目

| 项目 | 许可与规模（检索时） | 能力 | 未直接采用的原因 |
| --- | --- | --- | --- |
| [KlingAIResearch/LivePortrait](https://github.com/KlingAIResearch/LivePortrait) | MIT；约 19.8k stars | 单张人像图 + 驱动视频，生成表情、头部姿态与眨眼等人像动画 | 需要 Python、PyTorch/ONNX、GPU 和模型权重；没有本需求中的上传界面、弹窗接管、源替换和人工确认状态机 |
| [OpenTalker/SadTalker](https://github.com/OpenTalker/SadTalker) | Apache 2.0 | 单图 + 音频生成说话头像，动作中包含眨眼 | 更适合“语音驱动说话”，本项目只要无音频的 3 至 4 秒眨眼；同样依赖模型权重、Python 与较重环境 |
| [thekartikeyamishra/LipsyncBlinking-AI](https://github.com/thekartikeyamishra/LipsyncBlinking-AI) | 仓库声明 MIT；底层仍受 SadTalker 约束 | 基于 SadTalker 的 Colab 嘴唇同步与眨眼工具 | 需要音频和 GPU，主要是 Notebook 包装，不含浏览器弹窗接管或预览确认流程 |

GitHub 仓库搜索还出现了若干 Java/JavaScript “blink animation” 示例，但它们是让图片或控件闪烁，不是人像眼睑动画，因此排除。

## 结论

没有找到一个能直接覆盖“受控输入源替换 + 自动播放 3D 视频 + 弹窗接管 + 强制人工确认”的完整现成脚本。因此项目采用两层实现：

- **默认本机引擎**：自写轻量 2.5D 人像眨眼引擎，离线、无模型权重，适合立即运行和流程演练；
- **外部模型适配器**：通过 `studio.config.json` 的 `command` 模式挂接 LivePortrait、SadTalker 或内部 3D 生成脚本，沿用同一套上传、源替换、弹窗接管和确认流程。

## 视频封装依赖

无头 Chromium 的 `MediaRecorder + canvas.captureStream()` 实测会明显丢帧，可能漏掉持续不到 0.4 秒的眨眼。最终编码改为确定性的 WebCodecs 逐帧编码，并使用以下 MIT 许可封装库：

- [Vanilagy/mp4-muxer](https://github.com/Vanilagy/mp4-muxer) `5.2.2`
- [Vanilagy/webm-muxer](https://github.com/Vanilagy/webm-muxer) `5.1.4`

两个库的独立浏览器构建已放到 `web/vendor/`，许可证原文也一并保留。它们负责把已经编码好的 H.264/VP9/VP8 帧封装成 MP4/WebM，不参与人脸生成。
