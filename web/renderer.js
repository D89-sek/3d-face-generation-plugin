(function attachRenderer(global) {
  "use strict";

  const BITRATE = 5_500_000;
  const FORMAT_CANDIDATES = [
    {
      container: "mp4",
      mime: "video/mp4",
      codec: "avc1.42001f",
      muxerCodec: "avc",
    },
    {
      container: "webm",
      mime: "video/webm",
      codec: "vp09.00.10.08",
      muxerCodec: "V_VP9",
    },
    {
      container: "webm",
      mime: "video/webm",
      codec: "vp8",
      muxerCodec: "V_VP8",
    },
  ];

  async function selectFormat(width, height, fps) {
    if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
      throw new Error("当前浏览器缺少 WebCodecs 视频编码能力，请使用新版 Edge 或 Chrome。");
    }
    for (const candidate of FORMAT_CANDIDATES) {
      try {
        const support = await VideoEncoder.isConfigSupported({
          codec: candidate.codec,
          width,
          height,
          bitrate: BITRATE,
          framerate: fps,
        });
        if (support.supported) return candidate;
      } catch {
        // Try the next codec/container pair.
      }
    }
    throw new Error("当前浏览器没有可用的 H.264、VP9 或 VP8 视频编码器。");
  }

  function createMuxer(format, width, height, fps) {
    if (format.container === "mp4") {
      const target = new Mp4Muxer.ArrayBufferTarget();
      const muxer = new Mp4Muxer.Muxer({
        target,
        video: {
          codec: format.muxerCodec,
          width,
          height,
          frameRate: fps,
        },
        fastStart: "in-memory",
      });
      return { muxer, target };
    }
    const target = new WebMMuxer.ArrayBufferTarget();
    const muxer = new WebMMuxer.Muxer({
      target,
      video: {
        codec: format.muxerCodec,
        width,
        height,
        frameRate: fps,
      },
    });
    return { muxer, target };
  }

  async function encodeFrames(canvas, scene, config, format, onProgress) {
    const width = config.width;
    const height = config.height;
    const fps = config.fps;
    const { muxer, target } = createMuxer(format, width, height, fps);
    let encoderError = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (error) => {
        encoderError = error;
      },
    });
    encoder.configure({
      codec: format.codec,
      width,
      height,
      bitrate: BITRATE,
      framerate: fps,
      latencyMode: "quality",
      bitrateMode: "variable",
    });

    const ctx = canvas.getContext("2d", { alpha: false });
    const frameCount = Math.max(1, Math.round((config.durationMs / 1000) * fps));
    const frameDuration = Math.round(1_000_000 / fps);
    const keyInterval = Math.max(fps, Math.round(fps * 1.5));

    for (let index = 0; index < frameCount; index += 1) {
      if (encoderError) throw encoderError;
      const timeMs = (index / fps) * 1000;
      BlinkCore.renderFrame(ctx, scene, config, timeMs);
      const frame = new VideoFrame(canvas, {
        timestamp: Math.round(index * 1_000_000 / fps),
        duration: frameDuration,
      });
      encoder.encode(frame, {
        keyFrame: index === 0 || index % keyInterval === 0,
      });
      frame.close();
      onProgress?.((index + 1) / frameCount);

      if (encoder.encodeQueueSize > 6) {
        await new Promise((resolve) => {
          const onDequeue = () => {
            encoder.removeEventListener("dequeue", onDequeue);
            resolve();
          };
          encoder.addEventListener("dequeue", onDequeue);
        });
      } else if (index % 8 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    await encoder.flush();
    if (encoderError) throw encoderError;
    encoder.close();
    muxer.finalize();
    return new Blob([target.buffer], { type: format.mime });
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
    }
    return btoa(binary);
  }

  async function render(payload, onProgress) {
    const width = Number(payload.width) || 720;
    const height = Number(payload.height) || 900;
    const config = {
      ...payload,
      width,
      height,
      durationMs: Number(payload.durationMs) || 3600,
      fps: Number(payload.fps) || 30,
    };
    const canvas = document.getElementById("render-canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    const image = await BlinkCore.loadImage(payload.imageDataUrl);
    const scene = BlinkCore.createScene(image, width, height);
    BlinkCore.renderFrame(ctx, scene, config, 0);

    const format = await selectFormat(width, height, config.fps);
    const blob = await encodeFrames(canvas, scene, config, format, onProgress);

    const posterCanvas = document.createElement("canvas");
    posterCanvas.width = width;
    posterCanvas.height = height;
    BlinkCore.renderFrame(
      posterCanvas.getContext("2d", { alpha: false }),
      scene,
      config,
      Math.min(360, config.durationMs * 0.1),
    );

    return {
      base64: arrayBufferToBase64(await blob.arrayBuffer()),
      mime: format.mime,
      posterDataUrl: posterCanvas.toDataURL("image/jpeg", 0.91),
      durationMs: config.durationMs,
      sizeBytes: blob.size,
      codec: format.codec,
    };
  }

  global.BlinkRenderer = { render, selectFormat };
})(window);
