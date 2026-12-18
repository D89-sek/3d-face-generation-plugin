(function startStudio() {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));

  const popups = new PopupBroker(document.getElementById("popup-root"));
  popups.installGlobalInterceptors();
  window.__popupBroker = popups;

  const ui = {
    dropzone: $("#dropzone"),
    dropzoneEmpty: $("#dropzone-empty"),
    calibrationWorkspace: $("#calibration-workspace"),
    fileInput: $("#file-input"),
    changeImage: $("#change-image"),
    useSample: $("#use-sample"),
    uploadError: $("#upload-error"),
    cropStage: $("#crop-stage"),
    canvas: $("#calibration-canvas"),
    sourceVideo: $("#source-swap-video"),
    sourceBadge: $("#source-badge"),
    cropCaptionText: $("#crop-caption-text"),
    eyeLeft: $("#eye-left"),
    eyeRight: $("#eye-right"),
    fieldset: $("#settings-fieldset"),
    eyeSize: $("#eye-size"),
    eyeSizeOutput: $("#eye-size-output"),
    depthMotion: $("#depth-motion"),
    specSummary: $("#spec-summary"),
    generateButton: $("#generate-button"),
    popupTest: $("#popup-test"),
    engineLabel: $("#engine-label"),
    studioGrid: $("#studio-grid"),
    resultSection: $("#result-section"),
    resultVideo: $("#result-video"),
    resultDownload: $("#result-download"),
    resultDescription: $("#result-description"),
    startOver: $("#start-over"),
    toast: $("#toast"),
  };
  const sourceSwap = new SourceSwapController({
    canvas: ui.canvas,
    video: ui.sourceVideo,
    badge: ui.sourceBadge,
    stage: ui.cropStage,
    captionText: ui.cropCaptionText,
  });

  const state = {
    file: null,
    imageUrl: null,
    image: null,
    scene: null,
    eyes: {
      left: { x: 0.395, y: 0.43, rx: 0.052, ry: 0.0203 },
      right: { x: 0.605, y: 0.43, rx: 0.052, ry: 0.0203 },
    },
    durationMs: 3600,
    depthMotion: true,
    generating: false,
    currentJob: null,
    currentTask: null,
    generationToken: 0,
    cancelRequested: false,
    activeDrag: null,
    toastTimer: null,
  };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function showToast(message) {
    clearTimeout(state.toastTimer);
    ui.toast.textContent = message;
    ui.toast.classList.add("is-visible");
    state.toastTimer = setTimeout(() => ui.toast.classList.remove("is-visible"), 2800);
  }

  function setUploadError(message = "") {
    ui.uploadError.textContent = message;
    ui.dropzone.classList.toggle("has-error", Boolean(message));
  }

  function setPipeline(stage) {
    const names = ["upload", "calibrate", "generate", "confirm"];
    const activeIndex = names.indexOf(stage);
    for (const item of $$(".pipeline-item")) {
      const index = names.indexOf(item.dataset.stage);
      item.classList.toggle("is-active", index === activeIndex);
      item.classList.toggle("is-complete", index < activeIndex || stage === "done");
    }
  }

  function currentDurationLabel() {
    return `${(state.durationMs / 1000).toFixed(1)} 秒`;
  }

  function updateSpec() {
    ui.specSummary.textContent = `4:5 · ${currentDurationLabel()} · 30 fps`;
  }

  function eyeSizeLabel(rx) {
    if (rx <= 4.3) return "窄";
    if (rx <= 6.1) return "标准";
    return "宽";
  }

  function updateEyeRadius() {
    const rx = Number(ui.eyeSize.value) / 100;
    const ry = rx * 0.39;
    for (const side of ["left", "right"]) {
      state.eyes[side].rx = rx;
      state.eyes[side].ry = ry;
    }
    ui.eyeSizeOutput.textContent = eyeSizeLabel(Number(ui.eyeSize.value));
    positionEyeHandles();
  }

  function positionEyeHandles() {
    for (const [side, node] of [
      ["left", ui.eyeLeft],
      ["right", ui.eyeRight],
    ]) {
      const eye = state.eyes[side];
      node.style.setProperty("--x", `${eye.x * 100}%`);
      node.style.setProperty("--y", `${eye.y * 100}%`);
      node.style.setProperty("--rx", String(eye.rx));
      node.style.setProperty("--ry", String(eye.ry));
    }
  }

  function renderConfig(now) {
    return {
      width: 720,
      height: 900,
      durationMs: state.durationMs,
      fps: 30,
      depthMotion: state.depthMotion,
      eyes: {
        left: { ...state.eyes.left },
        right: { ...state.eyes.right },
      },
      blinkTimes: [state.durationMs * 0.23, state.durationMs * 0.69],
      now,
    };
  }

  function previewLoop(now) {
    if (state.scene) {
      const config = renderConfig(now);
      const cycle = state.durationMs + 520;
      const timeMs = now % cycle;
      BlinkCore.renderFrame(
        ui.canvas.getContext("2d", { alpha: false }),
        state.scene,
        config,
        Math.min(timeMs, state.durationMs),
      );
    }
    requestAnimationFrame(previewLoop);
  }

  function resetEyes() {
    state.eyes = {
      left: { x: 0.395, y: 0.43, rx: 0.052, ry: 0.0203 },
      right: { x: 0.605, y: 0.43, rx: 0.052, ry: 0.0203 },
    };
    ui.eyeSize.value = "5.2";
    ui.eyeSizeOutput.textContent = "标准";
    positionEyeHandles();
  }

  function setControlsDisabled(disabled) {
    ui.fieldset.disabled = disabled;
    ui.changeImage.disabled = disabled;
    ui.generateButton.disabled = disabled || !state.file;
    ui.dropzone.classList.toggle("is-locked", disabled);
  }

  async function acceptFile(file) {
    if (state.generating) return;
    setUploadError();
    const allowed = ["image/png", "image/jpeg", "image/webp", "image/gif"];
    if (!file || !allowed.includes(file.type)) {
      setUploadError("请选择 PNG、JPEG、WebP 或 GIF 图片。");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setUploadError("图片超过 20 MB，请压缩后再试。");
      return;
    }

    try {
      if (sourceSwap.state.kind === "video") sourceSwap.restore();
      if (state.imageUrl) URL.revokeObjectURL(state.imageUrl);
      const imageUrl = URL.createObjectURL(file);
      const image = await BlinkCore.loadImage(imageUrl);
      state.file = file;
      state.imageUrl = imageUrl;
      state.image = image;
      state.scene = BlinkCore.createScene(image, 720, 900);
      resetEyes();
      ui.dropzoneEmpty.classList.add("is-hidden");
      ui.calibrationWorkspace.classList.remove("is-hidden");
      ui.changeImage.classList.remove("is-hidden");
      ui.resultSection.classList.add("is-hidden");
      setControlsDisabled(false);
      setPipeline("calibrate");
      showToast(`已载入 ${file.name}`);
    } catch (error) {
      setUploadError(error.message || "图片无法读取，请换一张试试。");
    }
  }

  async function loadSample() {
    try {
      const response = await fetch("./sample-face.png");
      if (!response.ok) throw new Error("示例图片缺失");
      const blob = await response.blob();
      const file = new File([blob], "sample-portrait.png", { type: "image/png" });
      await acceptFile(file);
    } catch (error) {
      setUploadError(`示例图片载入失败：${error.message}`);
    }
  }

  function beginEyeDrag(event, side) {
    if (state.generating) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    state.activeDrag = { side, handle, pointerId: event.pointerId };
    handle.classList.add("is-dragging");
  }

  function moveEyeDrag(event) {
    if (!state.activeDrag || event.pointerId !== state.activeDrag.pointerId) return;
    const rect = ui.cropStage.getBoundingClientRect();
    const x = BlinkCore.clamp((event.clientX - rect.left) / rect.width, 0.08, 0.92);
    const y = BlinkCore.clamp((event.clientY - rect.top) / rect.height, 0.08, 0.85);
    const eye = state.eyes[state.activeDrag.side];
    eye.x = Number(x.toFixed(4));
    eye.y = Number(y.toFixed(4));
    positionEyeHandles();
  }

  function endEyeDrag(event) {
    if (!state.activeDrag || event.pointerId !== state.activeDrag.pointerId) return;
    state.activeDrag.handle.classList.remove("is-dragging");
    state.activeDrag = null;
  }

  function buildJobHeaders() {
    const eyePayload = JSON.stringify({
      left: state.eyes.left,
      right: state.eyes.right,
    });
    return {
      "Content-Type": state.file.type,
      "X-File-Name": encodeURIComponent(state.file.name),
      "X-Eye-Config": encodeURIComponent(eyePayload),
      "X-Duration-Ms": String(state.durationMs),
      "X-Depth-Motion": String(state.depthMotion),
    };
  }

  function eventSummary(events) {
    const latestProgress = [...events].reverse().find((event) => event.type === "progress");
    const logs = events.filter((event) => event.type === "log");
    return { latestProgress, logs };
  }

  function processJobEvents(job, task, handled) {
    const { latestProgress, logs } = eventSummary(job.events);
    for (const item of logs) {
      if (!handled.has(item.id)) {
        handled.add(item.id);
        task?.log(item.text);
      }
    }
    for (const item of job.events) {
      if (handled.has(item.id)) continue;
      if (item.type === "popup" && item.popupKind && item.popupKind !== "task") {
        handled.add(item.id);
        popups.captureDialog("alert", `${item.title || "生成器弹窗"}：${item.message || "窗口已被接管"}`);
      }
    }
    if (latestProgress && task && !task.closed) {
      task.update({
        percent: latestProgress.percent,
        label: latestProgress.label,
      });
    }
  }

  async function cancelJobFromPopup(jobId, token) {
    if (token !== state.generationToken) return;
    state.cancelRequested = true;
    state.generationToken += 1;
    state.currentTask = null;
    try {
      await fetch(`/api/jobs/${jobId}/cancel`, { method: "POST" });
    } catch {
      // The local task is stopped even if the server has already restarted.
    }
    state.currentJob = null;
    state.generating = false;
    setControlsDisabled(false);
    setPipeline("calibrate");
    showToast("已取消本次生成");
  }

  async function confirmJob(jobId, decision) {
    const response = await fetch(`/api/jobs/${jobId}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "确认请求失败");
    return payload;
  }

  function revealResult(job) {
    const result = job.result;
    const isWebm = result.videoFile.endsWith(".webm");
    ui.resultVideo.src = result.videoUrl;
    if (result.posterUrl) ui.resultVideo.poster = result.posterUrl;
    ui.resultDownload.href = result.videoUrl;
    ui.resultDownload.download = isWebm ? "blink-portrait.webm" : "blink-portrait.mp4";
    ui.resultDescription.textContent = `${(result.durationMs / 1000).toFixed(1)} 秒眨眼短片已保存。你的确认时间：${new Date(job.confirmation.confirmedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}。`;
    ui.resultSection.classList.remove("is-hidden");
    setPipeline("done");
    ui.resultVideo.play().catch(() => {});
    ui.resultSection.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  async function handlePreview(job, token) {
    setPipeline("confirm");
    const result = job.result;
    const isWebm = result.videoFile.endsWith(".webm");
    await sourceSwap.replaceWithVideo({
      videoUrl: result.videoUrl,
      posterUrl: result.posterUrl,
      autoplay: true,
    });
    const choice = await popups.showPreview({
      title: "输入源已替换为 3D 视频，请确认",
      description:
        "原图片输入已被替换成下方的 3D 视频源，并正在受控弹窗中自动循环播放。确认完成前任务不会结束；返回调整时会恢复原图片源。",
      videoUrl: result.videoUrl,
      posterUrl: result.posterUrl,
      durationMs: result.durationMs,
      width: result.width,
      height: result.height,
      fps: result.fps,
      engine: result.engine,
      downloadName: isWebm ? "blink-portrait.webm" : "blink-portrait.mp4",
    });
    if (token !== state.generationToken) return;

    try {
      if (choice.decision === "accept") {
        const updated = await confirmJob(job.id, "accept");
        state.currentJob = updated;
        state.generating = false;
        setControlsDisabled(false);
        ui.generateButton.disabled = false;
        revealResult(updated);
        showToast("已确认完成，短片可以使用了");
        return;
      }
      if (choice.decision === "reject") {
        sourceSwap.restore();
        await confirmJob(job.id, "reject");
        state.currentJob = null;
        state.generating = false;
        setControlsDisabled(false);
        setPipeline("calibrate");
        showToast("已返回编辑，你可以继续调整眼睛位置");
        return;
      }
      sourceSwap.restore();
      await fetch(`/api/jobs/${job.id}/cancel`, { method: "POST" });
      state.currentJob = null;
      state.generating = false;
      setControlsDisabled(false);
      setPipeline("calibrate");
    } catch (error) {
      sourceSwap.restore();
      state.generating = false;
      setControlsDisabled(false);
      setPipeline("calibrate");
      popups.captureDialog("alert", `确认操作失败：${error.message}`);
    }
  }

  async function generateShortVideo() {
    if (state.generating || !state.file) return;
    setUploadError();
    state.generating = true;
    state.cancelRequested = false;
    const token = ++state.generationToken;
    setControlsDisabled(true);
    setPipeline("generate");
    ui.studioGrid.classList.add("is-generating");

    let job;
    try {
      const response = await fetch("/api/jobs", {
        method: "POST",
        headers: buildJobHeaders(),
        body: state.file,
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "任务创建失败");
      job = payload;
    } catch (error) {
      state.generating = false;
      setControlsDisabled(false);
      setPipeline("calibrate");
      ui.studioGrid.classList.remove("is-generating");
      popups.captureDialog("alert", `无法开始生成：${error.message}`);
      return;
    }

    state.currentJob = job;
    const handled = new Set();
    const task = popups.openTask({
      id: "task",
      title: "3D 视频生成器已接管",
      message: "生成窗口已收进应用内，请保持页面打开。",
      onCancel: () => {
        if (!state.cancelRequested) cancelJobFromPopup(job.id, token);
      },
    });
    state.currentTask = task;
    task.update({ percent: 2, label: "创建本地任务" });
    task.log(`工作目录：${job.id.slice(0, 8)}…`);
    processJobEvents(job, task, handled);

    while (token === state.generationToken) {
      let latest;
      try {
        const response = await fetch(`/api/jobs/${job.id}`, { cache: "no-store" });
        latest = await response.json();
        if (!response.ok) throw new Error(latest.error || "无法读取任务状态");
      } catch (error) {
        if (!task.closed) task.close("error");
        state.currentTask = null;
        state.generating = false;
        ui.studioGrid.classList.remove("is-generating");
        setControlsDisabled(false);
        setPipeline("calibrate");
        popups.captureDialog("alert", `任务状态读取失败：${error.message}`);
        return;
      }
      if (token !== state.generationToken) return;
      state.currentJob = latest;
      processJobEvents(latest, task, handled);

      if (latest.status === "awaiting_confirmation") {
        task.update({ percent: 100, label: "成片已生成，等待确认" });
        task.close("ready");
        state.currentTask = null;
        ui.studioGrid.classList.remove("is-generating");
        await handlePreview(latest, token);
        return;
      }
      if (latest.status === "failed" || latest.status === "cancelled" || latest.status === "interrupted") {
        if (!task.closed) task.close("ended");
        state.currentTask = null;
        state.currentJob = null;
        state.generating = false;
        ui.studioGrid.classList.remove("is-generating");
        setControlsDisabled(false);
        setPipeline("calibrate");
        if (latest.status !== "cancelled") {
          popups.captureDialog("alert", latest.error || "生成任务没有完成。");
        }
        return;
      }
      await sleep(320);
    }
  }

  function bindEvents() {
    ui.dropzone.addEventListener("click", (event) => {
      if (state.generating) return;
      if (event.target.closest("button, .calibration-workspace")) return;
      ui.fileInput.click();
    });
    ui.dropzone.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === " ") && !state.generating) {
        event.preventDefault();
        ui.fileInput.click();
      }
    });
    ui.fileInput.addEventListener("change", () => {
      acceptFile(ui.fileInput.files?.[0]);
      ui.fileInput.value = "";
    });
    ui.changeImage.addEventListener("click", () => ui.fileInput.click());
    ui.useSample.addEventListener("click", (event) => {
      event.stopPropagation();
      loadSample();
    });
    ui.generateButton.addEventListener("click", generateShortVideo);
    ui.popupTest.addEventListener("click", () => {
      window.open("about:blank", "studio-popup-test", "width=720,height=520");
    });

    for (const type of ["dragenter", "dragover"]) {
      ui.dropzone.addEventListener(type, (event) => {
        event.preventDefault();
        if (!state.generating) ui.dropzone.classList.add("is-dragover");
      });
    }
    for (const type of ["dragleave", "drop"]) {
      ui.dropzone.addEventListener(type, (event) => {
        event.preventDefault();
        ui.dropzone.classList.remove("is-dragover");
      });
    }
    ui.dropzone.addEventListener("drop", (event) => {
      if (state.generating) return;
      const file = event.dataTransfer?.files?.[0];
      if (file) acceptFile(file);
    });

    for (const handle of [ui.eyeLeft, ui.eyeRight]) {
      const side = handle === ui.eyeLeft ? "left" : "right";
      handle.addEventListener("pointerdown", (event) => beginEyeDrag(event, side));
      handle.addEventListener("pointermove", moveEyeDrag);
      handle.addEventListener("pointerup", endEyeDrag);
      handle.addEventListener("pointercancel", endEyeDrag);
    }
    ui.eyeSize.addEventListener("input", updateEyeRadius);
    for (const radio of $$('input[name="duration"]')) {
      radio.addEventListener("change", () => {
        state.durationMs = Number(radio.value);
        updateSpec();
      });
    }
    ui.depthMotion.addEventListener("change", () => {
      state.depthMotion = ui.depthMotion.checked;
    });

    ui.startOver.addEventListener("click", () => {
      ui.fileInput.click();
    });
  }

  async function checkHealth() {
    try {
      const response = await fetch("/api/health", { cache: "no-store" });
      const health = await response.json();
      ui.engineLabel.textContent =
        health.generatorMode === "command" ? "外部脚本适配器" : "本地生成引擎";
    } catch {
      ui.engineLabel.textContent = "服务连接中断";
      ui.popupTest.disabled = true;
    }
  }

  bindEvents();
  updateSpec();
  positionEyeHandles();
  requestAnimationFrame(previewLoop);
  checkHealth();
})();
