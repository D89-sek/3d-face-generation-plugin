#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright-core");

const ROOT = path.resolve(__dirname, "..");
const SCREENSHOT_DIR =
  process.env.STUDIO_SCREENSHOT_DIR || path.join(ROOT, "..", "..", "work", "screenshots");

function findBrowser() {
  const candidates = [
    process.env.BROWSER_PATH,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate));
}

async function waitForHealth(baseUrl) {
  let lastError;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return response.json();
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw lastError || new Error("本地服务没有启动");
}

async function main() {
  const port = 4500 + Math.floor(Math.random() * 350);
  const baseUrl = `http://127.0.0.1:${port}`;
  const storage = path.join(os.tmpdir(), `blink-studio-smoke-${process.pid}`);
  fs.mkdirSync(storage, { recursive: true });
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  const server = spawn(process.execPath, [path.join(ROOT, "server.cjs")], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), STUDIO_STORAGE: storage },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverError = "";
  server.stderr.on("data", (chunk) => {
    serverError += chunk.toString("utf8");
  });

  let browser;
  try {
    await waitForHealth(baseUrl);
    const browserPath = findBrowser();
    assert.ok(browserPath, "找不到 Edge/Chrome，请设置 BROWSER_PATH");
    browser = await chromium.launch({ executablePath: browserPath, headless: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1020 } });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
    });

    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "01-upload.png"),
      fullPage: true,
    });
    assert.match(await page.locator("h1").innerText(), /轻轻眨一次眼/);
    assert.equal(await page.locator("#generate-button").isDisabled(), true);

    // Verify global browser popup and dialog interception.
    await page.evaluate(() => window.alert("测试接管 alert"));
    const notice = page.locator('.popup-layer[data-kind="notice"]');
    await notice.waitFor({ state: "visible" });
    assert.match(await notice.innerText(), /测试接管 alert/);
    await notice.locator(".button--primary").click();
    await notice.waitFor({ state: "detached" });

    const handleClosedBefore = await page.evaluate(() => {
      window.__smokePopup = window.open("about:blank", "_blank", "width=720,height=520");
      return window.__smokePopup.closed;
    });
    assert.equal(handleClosedBefore, false);
    const windowPopup = page.locator('.popup-layer[data-kind="window"]');
    await windowPopup.waitFor({ state: "visible" });
    assert.match(await windowPopup.innerText(), /新窗口已接管/);
    await windowPopup.locator(".button--primary").click();
    const handleClosedAfter = await page.evaluate(() => window.__smokePopup.closed);
    assert.equal(handleClosedAfter, true);

    await page.locator("#use-sample").click();
    await page.locator("#calibration-workspace").waitFor({ state: "visible" });
    await page.waitForTimeout(550);
    assert.equal(await page.locator("#generate-button").isEnabled(), true);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "02-editor.png"),
      fullPage: true,
    });

    const jobResponsePromise = page.waitForResponse(
      (response) =>
        response.url() === `${baseUrl}/api/jobs` &&
        response.request().method() === "POST",
    );
    await page.locator("#generate-button").click();
    const jobResponse = await jobResponsePromise;
    const createdJob = await jobResponse.json();
    assert.equal(jobResponse.status(), 202);
    assert.ok(createdJob.id);

    const taskPopup = page.locator('.popup-layer[data-kind="task"]');
    await taskPopup.waitFor({ state: "visible", timeout: 10000 });
    assert.match(await taskPopup.innerText(), /应用已接管弹窗/);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "03-task-popup.png"),
      fullPage: false,
    });

    const previewPopup = page.locator('.popup-layer[data-kind="preview"]');
    await previewPopup.waitFor({ state: "visible", timeout: 30000 });
    const video = previewPopup.locator("video");
    await page.waitForFunction(
      () => {
        const node = document.querySelector('.popup-layer[data-kind="preview"] video');
        return node && node.readyState >= 2 && Number.isFinite(node.duration);
      },
      null,
      { timeout: 10000 },
    );
    const previewVideo = await video.evaluate((node) => ({
      duration: node.duration,
      videoWidth: node.videoWidth,
      videoHeight: node.videoHeight,
      readyState: node.readyState,
    }));
    assert.ok(
      previewVideo.duration >= 3.15 && previewVideo.duration <= 4.15,
      `预览时长超出 3–4 秒范围：${previewVideo.duration}`,
    );
    assert.equal(previewVideo.videoWidth, 720);
    assert.equal(previewVideo.videoHeight, 900);
    assert.equal(await previewPopup.locator(".button--confirm").isEnabled(), true);
    const blinkFrameCheck = await video.evaluate(async (node) => {
      node.pause();
      const canvas = document.createElement("canvas");
      canvas.width = 180;
      canvas.height = 225;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const grab = async (time) => {
        await new Promise((resolve) => {
          const done = () => {
            node.removeEventListener("seeked", done);
            resolve();
          };
          node.addEventListener("seeked", done);
          node.currentTime = time;
        });
        await new Promise((resolve) => requestAnimationFrame(resolve));
        ctx.drawImage(node, 0, 0, canvas.width, canvas.height);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const open = await grab(0.5);
      const closed = await grab(1.0);
      const diff = (x0, x1, y0, y1) => {
        let total = 0;
        let count = 0;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            const index = (y * canvas.width + x) * 4;
            total +=
              Math.abs(open[index] - closed[index]) +
              Math.abs(open[index + 1] - closed[index + 1]) +
              Math.abs(open[index + 2] - closed[index + 2]);
            count += 3;
          }
        }
        return total / count;
      };
      return {
        eyeRegionDifference: diff(48, 132, 78, 112),
        mouthRegionDifference: diff(65, 115, 128, 158),
      };
    });
    assert.ok(
      blinkFrameCheck.eyeRegionDifference > blinkFrameCheck.mouthRegionDifference * 1.35,
      `编码后的视频没有体现明显眨眼：${JSON.stringify(blinkFrameCheck)}`,
    );
    await video.evaluate((node) => node.play().catch(() => {}));
    await page.waitForTimeout(500);
    const sourceVideoState = await page.locator("#source-swap-video").evaluate((node) => ({
      src: node.currentSrc,
      paused: node.paused,
      currentTime: node.currentTime,
      readyState: node.readyState,
    }));
    assert.equal(await page.locator("#crop-stage").getAttribute("data-source"), "video");
    assert.match(sourceVideoState.src, new RegExp(`/media/${createdJob.id}/video\\.(mp4|webm)`));
    assert.equal(sourceVideoState.paused, false, "替换后的后台视频源应自动播放");
    const sourceTimeBefore = sourceVideoState.currentTime;
    await page.waitForTimeout(420);
    const sourceTimeAfter = await page.locator("#source-swap-video").evaluate((node) => node.currentTime);
    assert.ok(sourceTimeAfter > sourceTimeBefore, "替换后的视频播放时间应持续推进");
    assert.match(await previewPopup.innerText(), /VIDEO · AUTOPLAY/);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "04-confirm-preview.png"),
      fullPage: false,
    });

    // The job must remain awaiting confirmation until the user explicitly accepts.
    const beforeConfirm = await (await fetch(`${baseUrl}/api/jobs/${createdJob.id}`)).json();
    assert.equal(beforeConfirm.status, "awaiting_confirmation");

    // Returning to edit must free the video input and restore the original image source.
    await previewPopup.locator(".button--ghost").click();
    await previewPopup.waitFor({ state: "detached" });
    await page.waitForFunction(
      () => document.querySelector("#crop-stage")?.dataset.source === "image",
    );
    const returned = await (await fetch(`${baseUrl}/api/jobs/${createdJob.id}`)).json();
    assert.equal(returned.status, "returned");
    assert.ok(returned.events.some((event) => event.type === "source_restored"));

    // Generate a second time, then complete only after explicit confirmation.
    const secondJobPromise = page.waitForResponse(
      (response) =>
        response.url() === `${baseUrl}/api/jobs` &&
        response.request().method() === "POST",
    );
    await page.locator("#generate-button").click();
    const secondJobResponse = await secondJobPromise;
    const acceptedJob = await secondJobResponse.json();
    assert.notEqual(acceptedJob.id, createdJob.id);
    await previewPopup.waitFor({ state: "visible", timeout: 30000 });
    await page.waitForFunction(
      () => {
        const node = document.querySelector('.popup-layer[data-kind="preview"] video');
        return node && node.readyState >= 2 && Number.isFinite(node.duration);
      },
      null,
      { timeout: 10000 },
    );
    await previewPopup.locator(".button--confirm").click();
    await page.locator("#result-section").waitFor({ state: "visible", timeout: 10000 });
    const afterConfirm = await (await fetch(`${baseUrl}/api/jobs/${acceptedJob.id}`)).json();
    assert.equal(afterConfirm.status, "completed");
    assert.equal(afterConfirm.confirmation.decision, "accept");
    assert.equal(await page.locator("#crop-stage").getAttribute("data-source"), "video");
    await page.waitForTimeout(500);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "05-completed.png"),
      fullPage: true,
    });

    const videoName = afterConfirm.result.videoFile;
    const videoPath = path.join(storage, acceptedJob.id, videoName);
    const header = fs.readFileSync(videoPath).subarray(0, 64);
    if (videoName.endsWith(".mp4")) assert.ok(header.includes(Buffer.from("ftyp")));
    if (videoName.endsWith(".webm")) assert.equal(header.subarray(0, 4).toString("hex"), "1a45dfa3");
    assert.equal(fs.existsSync(path.join(storage, acceptedJob.id, "poster.jpg")), true);
    assert.deepEqual(pageErrors, []);

    console.log(
      JSON.stringify(
        {
          ok: true,
          jobId: acceptedJob.id,
          video: videoName,
          durationSeconds: Number(previewVideo.duration.toFixed(3)),
          resolution: `${previewVideo.videoWidth}x${previewVideo.videoHeight}`,
          fileBytes: fs.statSync(videoPath).size,
          blinkFrameCheck,
          statusBeforeConfirm: beforeConfirm.status,
          statusAfterConfirm: afterConfirm.status,
          screenshots: SCREENSHOT_DIR,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser?.close().catch(() => {});
    server.kill();
    if (serverError.trim()) process.stderr.write(serverError);
    const resolvedStorage = path.resolve(storage);
    const resolvedTemp = path.resolve(os.tmpdir()) + path.sep;
    if (resolvedStorage.startsWith(resolvedTemp) && path.basename(resolvedStorage).startsWith("blink-studio-smoke-")) {
      fs.rmSync(resolvedStorage, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
