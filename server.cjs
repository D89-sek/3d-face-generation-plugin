const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { URL } = require("node:url");

const ROOT = __dirname;
const WEB_DIR = path.join(ROOT, "web");
const STORAGE_DIR = path.resolve(
  process.env.STUDIO_STORAGE || path.join(ROOT, "storage"),
);
const PORT = Number(process.env.PORT || 4318);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

const defaultConfig = {
  generator: {
    mode: "local",
    command: "",
    args: [],
    timeoutMs: 180000,
  },
  video: {
    width: 720,
    height: 900,
    durationMs: 3600,
    fps: 30,
    minDurationMs: 3200,
    maxDurationMs: 4000,
  },
};

function loadConfig() {
  const configPath = path.join(ROOT, "studio.config.json");
  const loaded = fs.existsSync(configPath)
    ? JSON.parse(fs.readFileSync(configPath, "utf8"))
    : {};
  const merged = {
    generator: { ...defaultConfig.generator, ...(loaded.generator || {}) },
    video: { ...defaultConfig.video, ...(loaded.video || {}) },
  };
  if (process.env.STUDIO_GENERATOR_MODE) {
    merged.generator.mode = process.env.STUDIO_GENERATOR_MODE;
  }
  return merged;
}

const config = loadConfig();
const jobs = new Map();
const runningProcesses = new Map();

const STATIC_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".svg": "image/svg+xml",
};

function json(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function text(res, status, message) {
  const body = Buffer.from(message);
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function safeFilePart(value, fallback) {
  const cleaned = String(value || "")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[.-]+/, "")
    .slice(0, 60);
  return cleaned || fallback;
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function persistJob(job) {
  fs.writeFileSync(
    path.join(job.dir, "job.json"),
    JSON.stringify(job, null, 2),
    "utf8",
  );
}

function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    settings: job.settings,
    events: job.events,
    result: job.result,
    error: job.error,
    confirmation: job.confirmation,
  };
}

function addEvent(job, event) {
  const item = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    ...event,
  };
  job.events.push(item);
  job.updatedAt = item.at;
  persistJob(job);

  const io = runningProcesses.get(job.id);
  if (io?.popupListener) io.popupListener(item);
}

function setStatus(job, status) {
  job.status = status;
  job.updatedAt = new Date().toISOString();
  persistJob(job);
}

function restoreJobs() {
  fs.mkdirSync(STORAGE_DIR, { recursive: true });
  for (const entry of fs.readdirSync(STORAGE_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const jobFile = path.join(STORAGE_DIR, entry.name, "job.json");
    if (!fs.existsSync(jobFile)) continue;
    try {
      const job = JSON.parse(fs.readFileSync(jobFile, "utf8"));
      if (job.status === "queued" || job.status === "generating") {
        job.status = "interrupted";
        job.error = "服务重启导致任务中断，请重新生成。";
        persistJob(job);
      }
      jobs.set(job.id, job);
    } catch {
      // Ignore an incomplete job left by a hard shutdown.
    }
  }
}

function detectImage(buffer, requestedType) {
  const hex = buffer.subarray(0, 12).toString("hex");
  if (hex.startsWith("89504e470d0a1a0a")) {
    return { ext: "png", mime: "image/png" };
  }
  if (hex.startsWith("ffd8ff")) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (hex.startsWith("52494646") && hex.slice(16, 24) === "57454250") {
    return { ext: "webp", mime: "image/webp" };
  }
  if (hex.startsWith("474946383761") || hex.startsWith("474946383961")) {
    return { ext: "gif", mime: "image/gif" };
  }
  return null;
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error("UPLOAD_TOO_LARGE"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return readBody(req, maxBytes).then((buffer) => {
    if (!buffer.length) return {};
    return JSON.parse(buffer.toString("utf8"));
  });
}

function sanitizeEyes(input) {
  const defaults = {
    left: { x: 0.395, y: 0.43, rx: 0.052, ry: 0.021 },
    right: { x: 0.605, y: 0.43, rx: 0.052, ry: 0.021 },
  };
  const parsed = input && typeof input === "object" ? input : {};
  const eye = (value, fallback) => ({
    x: clamp(value?.x, 0.08, 0.92, fallback.x),
    y: clamp(value?.y, 0.08, 0.85, fallback.y),
    rx: clamp(value?.rx, 0.024, 0.085, fallback.rx),
    ry: clamp(value?.ry, 0.01, 0.045, fallback.ry),
  });
  return {
    left: eye(parsed.left, defaults.left),
    right: eye(parsed.right, defaults.right),
  };
}

function parseSettings(headers) {
  let eyeInput = null;
  try {
    const raw = headers["x-eye-config"];
    eyeInput = raw ? JSON.parse(decodeURIComponent(raw)) : null;
  } catch {
    eyeInput = null;
  }
  const durationMs = clamp(
    headers["x-duration-ms"],
    config.video.minDurationMs,
    config.video.maxDurationMs,
    config.video.durationMs,
  );
  return {
    width: config.video.width,
    height: config.video.height,
    durationMs: Math.round(durationMs),
    fps: config.video.fps,
    depthMotion: headers["x-depth-motion"] !== "false",
    eyes: sanitizeEyes(eyeInput),
  };
}

function eventFromLine(line) {
  const prefix = "@@EVENT@@";
  if (!line.startsWith(prefix)) return null;
  try {
    return JSON.parse(line.slice(prefix.length).trim());
  } catch {
    return null;
  }
}

function buildCommandArgs(templateArgs, replacements) {
  return templateArgs.map((arg) =>
    String(arg).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) =>
      Object.prototype.hasOwnProperty.call(replacements, key)
        ? String(replacements[key])
        : match,
    ),
  );
}

function runGenerator(job, io) {
  const input = {
    jobId: job.id,
    image: job.sourcePath,
    sourceMime: job.sourceMime,
    outputMp4: path.join(job.dir, "video.mp4"),
    outputWebm: path.join(job.dir, "video.webm"),
    poster: path.join(job.dir, "poster.jpg"),
    resultFile: path.join(job.dir, "result.json"),
    ...job.settings,
    blinkTimes: [
      Math.round(job.settings.durationMs * 0.23),
      Math.round(job.settings.durationMs * 0.69),
    ],
  };
  const inputFile = path.join(job.dir, "input.json");
  fs.writeFileSync(inputFile, JSON.stringify(input, null, 2), "utf8");

  const replacements = {
    image: input.image,
    output: input.outputMp4,
    outputMp4: input.outputMp4,
    outputWebm: input.outputWebm,
    poster: input.poster,
    inputJson: inputFile,
    durationMs: input.durationMs,
    width: input.width,
    height: input.height,
    fps: input.fps,
    jobDir: job.dir,
    resultFile: input.resultFile,
  };

  let command;
  let args;
  if (config.generator.mode === "command") {
    if (!config.generator.command) {
      throw new Error("command 模式需要在 studio.config.json 中配置 generator.command");
    }
    command = config.generator.command;
    args = buildCommandArgs(config.generator.args || [], replacements);
  } else {
    command = process.execPath;
    args = [path.join(ROOT, "scripts", "generate-blink.cjs"), "--job", job.dir];
  }

  addEvent(job, {
    type: "popup",
    popupKind: "task",
    title: "3D 视频生成器已接管",
    message: "生成窗口已收进应用内，处理完成后将自动展示成片。",
  });
  addEvent(job, {
    type: "progress",
    percent: 6,
    label: "启动本地生成引擎",
  });

  const child = spawn(command, args, {
    cwd: ROOT,
    env: {
      ...process.env,
      STUDIO_JOB_DIR: job.dir,
      STUDIO_INPUT_JSON: inputFile,
    },
    windowsHide: true,
    shell: false,
  });
  io.child = child;

  let stdoutBuffer = "";
  let stderrBuffer = "";
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString("utf8");
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || "";
    for (const line of lines) {
      const event = eventFromLine(line.trim());
      if (event) {
        if (event.type === "popup") event.popupKind = event.popupKind || "external";
        addEvent(job, event);
      } else if (line.trim()) {
        addEvent(job, { type: "log", text: line.trim().slice(0, 300) });
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    stderrBuffer = (stderrBuffer + chunk.toString("utf8")).slice(-4000);
  });

  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, Number(config.generator.timeoutMs) || 180000);

  child.on("error", (error) => {
    clearTimeout(timeout);
    runningProcesses.delete(job.id);
    job.error = `生成器启动失败：${error.message}`;
    setStatus(job, "failed");
    addEvent(job, { type: "error", message: job.error });
  });

  child.on("close", (code) => {
    clearTimeout(timeout);
    runningProcesses.delete(job.id);
    if (job.status === "cancelled") return;
    if (timedOut) {
      job.error = "生成超时，请检查生成器配置。";
      setStatus(job, "failed");
      addEvent(job, { type: "error", message: job.error });
      return;
    }
    if (code !== 0) {
      job.error = `生成器异常退出（代码 ${code}）。${stderrBuffer.trim().slice(-500)}`;
      setStatus(job, "failed");
      addEvent(job, { type: "error", message: job.error });
      return;
    }

    try {
      const resultFile = path.join(job.dir, "result.json");
      const generatorResult = fs.existsSync(resultFile)
        ? JSON.parse(fs.readFileSync(resultFile, "utf8"))
        : {};
      let videoName = generatorResult.video;
      if (!videoName) {
        if (fs.existsSync(input.outputMp4)) videoName = "video.mp4";
        else if (fs.existsSync(input.outputWebm)) videoName = "video.webm";
      }
      if (!videoName) {
        throw new Error("生成器没有产生 video.mp4 或 video.webm");
      }
      const safeVideoName = path.basename(videoName);
      const videoPath = path.join(job.dir, safeVideoName);
      if (!fs.existsSync(videoPath)) throw new Error(`找不到输出文件 ${safeVideoName}`);

      const posterExists = fs.existsSync(input.poster);
      const durationMs = clamp(
        generatorResult.durationMs,
        config.video.minDurationMs,
        config.video.maxDurationMs,
        job.settings.durationMs,
      );
      job.result = {
        videoFile: safeVideoName,
        videoUrl: `/media/${job.id}/${encodeURIComponent(safeVideoName)}`,
        videoMime: generatorResult.mime || (safeVideoName.endsWith(".webm") ? "video/webm" : "video/mp4"),
        posterUrl: posterExists
          ? `/media/${job.id}/poster.jpg?t=${Date.now()}`
          : null,
        durationMs: Math.round(durationMs),
        width: job.settings.width,
        height: job.settings.height,
        fps: job.settings.fps,
        engine: generatorResult.engine || config.generator.mode,
        sourceSwap: {
          from: { kind: "image", mime: job.sourceMime, name: job.originalName },
          to: {
            kind: "video",
            mime:
              generatorResult.mime ||
              (safeVideoName.endsWith(".webm") ? "video/webm" : "video/mp4"),
            url: `/media/${job.id}/${encodeURIComponent(safeVideoName)}`,
          },
          playback: "autoplay-loop-muted",
          controlledPreview: true,
        },
      };
      addEvent(job, { type: "progress", percent: 100, label: "短片已生成，等待确认" });
      addEvent(job, {
        type: "source_swap",
        message: "输入源已由图片替换为 3D 视频，并进入自动循环播放",
      });
      addEvent(job, {
        type: "preview_ready",
        title: "眨眼短片已生成",
        message: "请预览成片，确认无误后再完成任务。",
      });
      setStatus(job, "awaiting_confirmation");
    } catch (error) {
      job.error = error.message;
      setStatus(job, "failed");
      addEvent(job, { type: "error", message: job.error });
    }
  });
}

function createJob(sourceBuffer, headers) {
  const detected = detectImage(sourceBuffer, headers["content-type"]);
  if (!detected) {
    throw Object.assign(new Error("仅支持 PNG、JPEG、WebP 或 GIF 图片"), {
      status: 415,
    });
  }
  const id = crypto.randomUUID();
  const dir = path.join(STORAGE_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  const sourcePath = path.join(dir, `source.${detected.ext}`);
  fs.writeFileSync(sourcePath, sourceBuffer);

  const now = new Date().toISOString();
  const job = {
    id,
    status: "queued",
    createdAt: now,
    updatedAt: now,
    dir,
    sourcePath,
    sourceMime: detected.mime,
    originalName: safeFilePart(
      decodeURIComponent(String(headers["x-file-name"] || "portrait")),
      "portrait",
    ),
    settings: parseSettings(headers),
    events: [],
    result: null,
    error: null,
    confirmation: null,
  };
  jobs.set(id, job);
  persistJob(job);
  setStatus(job, "generating");
  const io = { child: null, popupListener: null };
  runningProcesses.set(id, io);
  try {
    runGenerator(job, io);
  } catch (error) {
    job.error = error.message;
    setStatus(job, "failed");
    addEvent(job, { type: "error", message: job.error });
  }
  return job;
}

function serveStatic(res, filePath, method) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(WEB_DIR + path.sep) && resolved !== WEB_DIR) {
    text(res, 403, "Forbidden");
    return;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    text(res, 404, "Not found");
    return;
  }
  const stat = fs.statSync(resolved);
  const headers = {
    "Content-Type": STATIC_MIME[path.extname(resolved).toLowerCase()] || "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  };
  if (method === "HEAD") {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(resolved).pipe(res);
}

function serveMedia(req, res, id, fileName) {
  const job = jobs.get(id);
  const allowed = new Set(["video.mp4", "video.webm", "poster.jpg", "video.mp4", "video.webm"]);
  if (!job || !allowed.has(fileName)) {
    text(res, 404, "Not found");
    return;
  }
  const filePath = path.join(job.dir, fileName);
  if (!fs.existsSync(filePath)) {
    text(res, 404, "Not found");
    return;
  }
  const stat = fs.statSync(filePath);
  const mime = STATIC_MIME[path.extname(fileName).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start <= end && start < stat.size) {
        res.writeHead(206, {
          "Content-Type": mime,
          "Content-Length": end - start + 1,
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }
  }
  res.writeHead(200, {
    "Content-Type": mime,
    "Content-Length": stat.size,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") {
    json(res, 200, {
      ok: true,
      generatorMode: config.generator.mode,
      popupBroker: "active",
      video: config.video,
      version: "1.0.0",
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/jobs") {
    try {
      const body = await readBody(req, MAX_UPLOAD_BYTES);
      if (!body.length) {
        json(res, 400, { error: "没有收到图片文件" });
        return;
      }
      const job = createJob(body, req.headers);
      json(res, 202, publicJob(job));
    } catch (error) {
      json(res, error.status || 400, { error: error.message || "上传失败" });
    }
    return;
  }

  const jobMatch = /^\/api\/jobs\/([0-9a-f-]+)$/.exec(url.pathname);
  if (req.method === "GET" && jobMatch) {
    const job = jobs.get(jobMatch[1]);
    if (!job) return json(res, 404, { error: "任务不存在" });
    return json(res, 200, publicJob(job));
  }

  const actionMatch = /^\/api\/jobs\/([0-9a-f-]+)\/(confirm|cancel)$/.exec(url.pathname);
  if (req.method === "POST" && actionMatch) {
    const job = jobs.get(actionMatch[1]);
    if (!job) return json(res, 404, { error: "任务不存在" });
    const action = actionMatch[2];
    if (action === "cancel") {
      if (!["queued", "generating", "awaiting_confirmation"].includes(job.status)) {
        return json(res, 409, { error: "当前任务不能取消" });
      }
      if (runningProcesses.get(job.id)?.child) {
        runningProcesses.get(job.id).child.kill();
      }
      setStatus(job, "cancelled");
      addEvent(job, { type: "cancelled", message: "任务已取消" });
      return json(res, 200, publicJob(job));
    }

    let payload = {};
    try {
      payload = await readJsonBody(req);
    } catch {
      return json(res, 400, { error: "请求内容不是有效 JSON" });
    }
    if (job.status !== "awaiting_confirmation") {
      return json(res, 409, { error: "成片尚未进入待确认状态" });
    }
    if (payload.decision === "accept") {
      job.confirmation = {
        decision: "accept",
        note: String(payload.note || "").slice(0, 500),
        confirmedAt: new Date().toISOString(),
      };
      setStatus(job, "completed");
      addEvent(job, { type: "completed", message: "用户已确认完成" });
      return json(res, 200, publicJob(job));
    }
    if (payload.decision === "reject") {
      job.confirmation = {
        decision: "reject",
        note: String(payload.note || "").slice(0, 500),
        confirmedAt: new Date().toISOString(),
      };
      setStatus(job, "returned");
      addEvent(job, {
        type: "source_restored",
        message: "用户返回调整，输入源已恢复为原图片",
      });
      addEvent(job, { type: "returned", message: "用户返回调整" });
      return json(res, 200, publicJob(job));
    }
    return json(res, 400, { error: "decision 必须是 accept 或 reject" });
  }

  json(res, 404, { error: "API 不存在" });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }

    const mediaMatch = /^\/media\/([0-9a-f-]+)\/([^/]+)$/.exec(url.pathname);
    if (req.method === "GET" && mediaMatch) {
      serveMedia(req, res, mediaMatch[1], decodeURIComponent(mediaMatch[2]));
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      text(res, 405, "Method not allowed");
      return;
    }
    let relative = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    relative = relative.startsWith("web/") ? relative.slice(4) : relative;
    serveStatic(res, path.join(WEB_DIR, relative), req.method);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) json(res, 500, { error: "服务器内部错误" });
    else res.end();
  }
});

restoreJobs();
server.listen(PORT, HOST, () => {
  console.log(`眨眼短片工坊已启动：http://${HOST}:${PORT}`);
  console.log(`生成器模式：${config.generator.mode}`);
});

function shutdown() {
  for (const io of runningProcesses.values()) {
    if (io.child) io.child.kill();
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
