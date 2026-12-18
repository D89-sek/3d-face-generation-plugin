(function attachBlinkCore(global) {
  "use strict";

  const TAU = Math.PI * 2;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function easeInOut(value) {
    const t = clamp(value, 0, 1);
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  }

  function smoothstep(edge0, edge1, value) {
    const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function loadImage(source) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.decoding = "async";
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("图片解码失败，请换一张 PNG、JPEG 或 WebP 图片。"));
      image.src = source;
    });
  }

  function coverMetrics(image, width, height) {
    const sourceWidth = image.naturalWidth || image.width;
    const sourceHeight = image.naturalHeight || image.height;
    const scale = Math.max(width / sourceWidth, height / sourceHeight);
    const sw = width / scale;
    const sh = height / scale;
    return {
      sx: (sourceWidth - sw) / 2,
      sy: (sourceHeight - sh) / 2,
      sw,
      sh,
    };
  }

  function createScene(image, width, height) {
    const base = document.createElement("canvas");
    base.width = width;
    base.height = height;
    const baseCtx = base.getContext("2d", { alpha: false });
    const crop = coverMetrics(image, width, height);
    baseCtx.imageSmoothingEnabled = true;
    baseCtx.imageSmoothingQuality = "high";
    baseCtx.drawImage(
      image,
      crop.sx,
      crop.sy,
      crop.sw,
      crop.sh,
      0,
      0,
      width,
      height,
    );

    const stage = document.createElement("canvas");
    stage.width = width;
    stage.height = height;
    return {
      base,
      stage,
      stageCtx: stage.getContext("2d", { alpha: false }),
      width,
      height,
    };
  }

  function blinkAmount(timeMs, blinkTimes) {
    const closeMs = 135;
    const holdMs = 65;
    const openMs = 175;
    let strongest = 0;
    for (const start of blinkTimes || []) {
      const elapsed = timeMs - start;
      if (elapsed < 0 || elapsed > closeMs + holdMs + openMs) continue;
      let amount;
      if (elapsed < closeMs) {
        amount = easeInOut(elapsed / closeMs);
      } else if (elapsed < closeMs + holdMs) {
        amount = 1;
      } else {
        amount = 1 - easeInOut((elapsed - closeMs - holdMs) / openMs);
      }
      strongest = Math.max(strongest, amount);
    }
    return strongest;
  }

  function drawEye(stageCtx, base, eye, amount, width, height) {
    const cx = eye.x * width;
    const cy = eye.y * height;
    const rx = eye.rx * width;
    const ry = eye.ry * height;
    const openness = 1 - amount;

    // 1. Replace the visible eye with a nearby skin sample from above the eyelid.
    if (amount > 0.002) {
      const patchW = rx * 2.7;
      const patchH = ry * 2.7;
      const dx = cx - rx * 1.35;
      const dy = cy - ry * 1.35;
      const sourceY = Math.max(0, cy - ry * 5.2);
      stageCtx.save();
      stageCtx.beginPath();
      stageCtx.ellipse(cx, cy, rx * 1.17, ry * 1.17, 0, 0, TAU);
      stageCtx.clip();
      stageCtx.globalAlpha = clamp(amount * 1.08, 0, 1);
      stageCtx.drawImage(
        base,
        dx,
        sourceY,
        patchW,
        patchH,
        dx,
        dy,
        patchW,
        patchH,
      );
      stageCtx.restore();
    }

    // 2. Keep the original eye visible through a shrinking elliptical aperture.
    if (openness > 0.025) {
      stageCtx.save();
      stageCtx.beginPath();
      stageCtx.ellipse(
        cx,
        cy,
        rx * 1.17,
        Math.max(0.6, ry * 1.17 * openness),
        0,
        0,
        TAU,
      );
      stageCtx.clip();
      stageCtx.drawImage(base, 0, 0);
      stageCtx.restore();
    }

    // 3. A soft lash line sells the closure without painting over the open eye.
    const lashAlpha = smoothstep(0.48, 1, amount) * 0.46;
    if (lashAlpha > 0.01) {
      stageCtx.save();
      stageCtx.globalAlpha = lashAlpha;
      stageCtx.strokeStyle = "rgba(40, 23, 18, 0.92)";
      stageCtx.lineWidth = Math.max(1.2, rx * 0.055);
      stageCtx.lineCap = "round";
      stageCtx.beginPath();
      stageCtx.moveTo(cx - rx * 0.86, cy + ry * 0.02);
      stageCtx.quadraticCurveTo(cx, cy + ry * 0.28, cx + rx * 0.86, cy - ry * 0.01);
      stageCtx.stroke();
      stageCtx.restore();
    }
  }

  function paintVignette(ctx, width, height) {
    const gradient = ctx.createRadialGradient(
      width * 0.5,
      height * 0.44,
      width * 0.16,
      width * 0.5,
      height * 0.48,
      Math.max(width, height) * 0.72,
    );
    gradient.addColorStop(0, "rgba(4, 8, 18, 0)");
    gradient.addColorStop(0.7, "rgba(4, 8, 18, 0.06)");
    gradient.addColorStop(1, "rgba(3, 7, 16, 0.34)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);

    const light = ctx.createLinearGradient(0, 0, width, height);
    light.addColorStop(0, "rgba(255, 226, 183, 0.055)");
    light.addColorStop(0.42, "rgba(255, 255, 255, 0)");
    light.addColorStop(1, "rgba(62, 124, 255, 0.055)");
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, width, height);
  }

  function renderFrame(ctx, scene, config, timeMs) {
    const width = scene.width;
    const height = scene.height;
    const durationMs = config.durationMs || 3600;
    const progress = clamp(timeMs / durationMs, 0, 1);
    const blink = blinkAmount(timeMs, config.blinkTimes || []);

    const sctx = scene.stageCtx;
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalAlpha = 1;
    sctx.drawImage(scene.base, 0, 0);
    drawEye(sctx, scene.base, config.eyes.left, blink, width, height);
    drawEye(sctx, scene.base, config.eyes.right, blink, width, height);

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#0b111d";
    ctx.fillRect(0, 0, width, height);

    if (config.depthMotion !== false) {
      const phase = progress * Math.PI * 2;
      const breathe = 0.5 - 0.5 * Math.cos(phase);
      const scale = 1.045 + breathe * 0.012;
      const tx = Math.sin(phase * 0.5) * width * 0.006;
      const ty = Math.sin(phase) * height * 0.004 + breathe * height * 0.004;
      const rotation = Math.sin(phase * 0.5) * 0.004;
      ctx.translate(width / 2 + tx, height / 2 + ty);
      ctx.rotate(rotation);
      ctx.scale(scale, scale);
      ctx.drawImage(scene.stage, -width / 2, -height / 2);
    } else {
      ctx.drawImage(scene.stage, 0, 0);
    }
    ctx.restore();

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    paintVignette(ctx, width, height);
    ctx.restore();
  }

  global.BlinkCore = {
    clamp,
    coverMetrics,
    createScene,
    loadImage,
    renderFrame,
    blinkAmount,
  };
})(window);
