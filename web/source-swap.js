(function attachSourceSwap(global) {
  "use strict";

  class SourceSwapController {
    constructor({ canvas, video, badge, stage, captionText }) {
      this.canvas = canvas;
      this.video = video;
      this.badge = badge;
      this.stage = stage;
      this.captionText = captionText;
      this.originalCaption = captionText?.textContent || "";
      this.state = { kind: "image", active: false };
      this.video.addEventListener("play", () => {
        this.stage.dataset.playback = "video-playing";
      });
      this.video.addEventListener("pause", () => {
        if (this.state.kind === "video") this.stage.dataset.playback = "video-paused";
      });
    }

    async replaceWithVideo({ videoUrl, posterUrl, autoplay = true }) {
      this.video.pause();
      this.video.muted = true;
      this.video.loop = true;
      this.video.playsInline = true;
      this.video.preload = "auto";
      this.video.src = videoUrl;
      if (posterUrl) this.video.poster = posterUrl;
      else this.video.removeAttribute("poster");
      this.video.load();

      this.video.classList.add("is-visible");
      this.canvas.classList.add("is-replaced");
      this.badge.textContent = "SOURCE · VIDEO";
      this.badge.classList.add("is-video");
      if (this.captionText) {
        this.captionText.textContent = "输入源已替换为 3D 视频，并正在自动循环播放";
      }
      this.stage.dataset.source = "video";
      this.stage.dataset.playback = autoplay ? "video-loading" : "video-ready";
      this.state = {
        kind: "video",
        active: true,
        videoUrl,
        posterUrl: posterUrl || null,
        autoplay,
        replacedAt: new Date().toISOString(),
      };

      this.stage.dispatchEvent(
        new CustomEvent("sourcechange", {
          bubbles: true,
          detail: { ...this.state },
        }),
      );

      if (autoplay) {
        try {
          await this.video.play();
        } catch {
          this.stage.dataset.playback = "autoplay-blocked";
        }
      }
      return { ...this.state };
    }

    restore() {
      this.video.pause();
      this.video.classList.remove("is-visible");
      this.video.removeAttribute("src");
      this.video.removeAttribute("poster");
      this.video.load();
      this.canvas.classList.remove("is-replaced");
      this.badge.textContent = "SOURCE · IMAGE";
      this.badge.classList.remove("is-video");
      if (this.captionText) this.captionText.textContent = this.originalCaption;
      this.stage.dataset.source = "image";
      this.stage.dataset.playback = "canvas-preview";
      this.state = {
        kind: "image",
        active: false,
        restoredAt: new Date().toISOString(),
      };
      this.stage.dispatchEvent(
        new CustomEvent("sourcechange", {
          bubbles: true,
          detail: { ...this.state },
        }),
      );
    }
  }

  global.SourceSwapController = SourceSwapController;
})(window);
