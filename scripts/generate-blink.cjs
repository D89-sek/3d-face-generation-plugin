#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright-core");

function emit(type, payload = {}) {
  process.stdout.write(`@@EVENT@@ ${JSON.stringify({ type, ...payload })}\n`);
}

function parseArgs(argv) {
  const index = argv.indexOf("--job");
  if (index < 0 || !argv[index + 1]) {
    throw new Error("用法：node scripts/generate-blink.cjs --job <任务目录>");
  }
  return { jobDir: path.resolve(argv[index + 1]) };
}

function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
  ].filter(Boolean);
  const match = candidates.find((candidate) => fs.existsSync(candidate));
  if (!match) {
    throw new Error("找不到 Edge 或 Chrome，请设置环境变量 BROWSER_PATH。");
  }
  return match;
}

function decodeDataUrl(dataUrl) {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("无效的 Data URL");
  return Buffer.from(dataUrl.slice(comma + 1), "base64");
}

async function main() {
  const { jobDir } = parseArgs(process.argv);
  const inputFile = path.join(jobDir, "input.json");
  const input = JSON.parse(fs.readFileSync(inputFile, "utf8"));
  if (!fs.existsSync(input.image)) throw new Error(`找不到上传图片：${input.image}`);

  emit("progress", { percent: 13, label: "打开隔离渲染环境" });
  const browserPath = findBrowser();
  const browser = await chromium.launch({
    executablePath: browserPath,
    headless: true,
    args: [
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: input.width, height: input.height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => emit("log", { text: `渲染页异常：${error.message}` }));

    // Any dialog or popup raised by a renderer page is captured instead of escaping.
    page.on("dialog", async (dialog) => {
      emit("popup", {
        popupKind: "dialog",
        title: `已接管 ${dialog.type()} 弹窗`,
        message: dialog.message().slice(0, 300),
      });
      await dialog.dismiss().catch(() => {});
    });
    page.on("popup", async (popup) => {
      emit("popup", {
        popupKind: "external",
        title: "已接管外部窗口",
        message: popup.url() || "about:blank",
      });
      await popup.close().catch(() => {});
    });

    const rendererUrl = pathToFileURL(
      path.join(__dirname, "..", "web", "renderer.html"),
    ).href;
    await page.goto(rendererUrl, { waitUntil: "load" });

    const sourceMime =
      input.sourceMime ||
      (input.image.endsWith(".png")
        ? "image/png"
        : input.image.endsWith(".webp")
          ? "image/webp"
          : input.image.endsWith(".gif")
            ? "image/gif"
            : "image/jpeg");
    const payload = {
      imageDataUrl: `data:${sourceMime};base64,${fs.readFileSync(input.image).toString("base64")}`,
      width: input.width,
      height: input.height,
      durationMs: input.durationMs,
      fps: input.fps,
      depthMotion: input.depthMotion,
      eyes: input.eyes,
      blinkTimes: input.blinkTimes,
    };

    emit("progress", { percent: 24, label: "载入人像并校准眼睑区域" });
    const pulse = setInterval(() => {
      const current = Number(main.lastPercent || 24);
      const next = Math.min(88, current + 7);
      if (next > current) emit("progress", { percent: next, label: "合成眨眼与 2.5D 微动" });
      main.lastPercent = next;
    }, 420);
    main.lastPercent = 24;

    let result;
    try {
      result = await page.evaluate((data) => window.BlinkRenderer.render(data), payload);
    } finally {
      clearInterval(pulse);
    }

    emit("progress", { percent: 94, label: "封装视频并提取封面" });
    const isMp4 = result.mime === "video/mp4";
    const videoPath = isMp4 ? input.outputMp4 : input.outputWebm;
    fs.writeFileSync(videoPath, Buffer.from(result.base64, "base64"));
    fs.writeFileSync(input.poster, decodeDataUrl(result.posterDataUrl));

    const generatorResult = {
      video: path.basename(videoPath),
      mime: result.mime,
      durationMs: result.durationMs,
      sizeBytes: result.sizeBytes,
      engine: "local-canvas-blink-2.5d",
    };
    fs.writeFileSync(input.resultFile, JSON.stringify(generatorResult, null, 2), "utf8");
    emit("progress", { percent: 99, label: "视频编码完成" });
  } finally {
    await browser.close().catch(() => {});
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exit(1);
});
