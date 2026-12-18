(function attachPopupBroker(global) {
  "use strict";

  const ICON_SHIELD =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 20 6v5.2c0 5-3.3 8.9-8 10-4.7-1.1-8-5-8-10V6l8-3.2Z"/><path d="m8.6 12 2.2 2.2 4.7-4.9"/></svg>';
  const ICON_CLOSE =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>';
  const ICON_SPARK =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.7c.6 4.5 2.8 6.8 7.3 7.3-4.5.6-6.7 2.9-7.3 7.4-.6-4.5-2.8-6.8-7.3-7.4 4.5-.5 6.7-2.8 7.3-7.3Z"/><path d="M19 15.2c.2 1.8 1.1 2.6 2.8 2.8-1.7.2-2.6 1.1-2.8 2.8-.2-1.7-1.1-2.6-2.8-2.8 1.7-.2 2.6-1 2.8-2.8Z"/></svg>';

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(markup) {
    const span = element("span", "popup-icon");
    span.innerHTML = markup;
    return span;
  }

  class PopupBroker {
    constructor(root) {
      this.root =
        root instanceof Element
          ? root
          : document.getElementById("popup-root") || document.body.appendChild(element("div"));
      this.stack = [];
      this.interceptorsInstalled = false;
      this.onKeyDown = this.onKeyDown.bind(this);
      document.addEventListener("keydown", this.onKeyDown, true);
    }

    installGlobalInterceptors() {
      if (this.interceptorsInstalled) return;
      this.interceptorsInstalled = true;
      const broker = this;

      const nativeOpen = window.open.bind(window);
      window.open = function interceptedOpen(url, target, features) {
        const raw = url == null ? "" : String(url);
        let resolved = "about:blank";
        try {
          resolved = raw ? new URL(raw, window.location.href).href : "about:blank";
        } catch {
          resolved = raw;
        }
        return broker.captureWindowOpen(resolved, target || "_blank", features || "");
      };
      window.__nativeWindowOpen = nativeOpen;

      window.alert = function interceptedAlert(message) {
        broker.captureDialog("alert", message);
        return undefined;
      };
      window.confirm = function interceptedConfirm(message) {
        broker.captureDialog("confirm", message);
        return false;
      };
      window.prompt = function interceptedPrompt(message, defaultValue) {
        broker.captureDialog("prompt", message, defaultValue);
        return null;
      };
    }

    createLayer({ kind, dismissible = false, onDismiss, wide = false }) {
      const layer = element("div", "popup-layer");
      layer.dataset.kind = kind;
      const backdrop = element("div", "popup-backdrop");
      const dialog = element("section", `popup-dialog popup-dialog--${kind}${wide ? " popup-dialog--wide" : ""}`);
      dialog.tabIndex = -1;
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");

      const header = element("header", "popup-header");
      const identity = element("div", "popup-identity");
      const badge = element("div", "popup-badge");
      badge.append(icon(ICON_SHIELD), element("span", "", "应用已接管弹窗"));
      const title = element("h2", "popup-title");
      identity.append(badge, title);
      header.append(identity);

      const closeButton = element("button", "popup-close");
      closeButton.type = "button";
      closeButton.setAttribute("aria-label", "关闭弹窗");
      closeButton.append(icon(ICON_CLOSE));
      if (!dismissible) closeButton.hidden = true;
      header.append(closeButton);

      const body = element("div", "popup-body");
      const footer = element("footer", "popup-footer");
      dialog.append(header, body, footer);
      layer.append(backdrop, dialog);
      this.root.append(layer);
      this.root.classList.add("is-active");

      const record = {
        kind,
        layer,
        dialog,
        header,
        body,
        footer,
        title,
        closeButton,
        dismissible,
        onDismiss,
        closed: false,
      };
      this.stack.push(record);
      requestAnimationFrame(() => {
        layer.classList.add("is-visible");
        dialog.focus({ preventScroll: true });
      });
      return record;
    }

    removeLayer(record) {
      if (record.closed) return;
      record.closed = true;
      record.layer.classList.remove("is-visible");
      setTimeout(() => record.layer.remove(), 190);
      this.stack = this.stack.filter((item) => item !== record);
      if (!this.stack.length) this.root.classList.remove("is-active");
      const top = this.stack[this.stack.length - 1];
      if (top) top.dialog.focus({ preventScroll: true });
    }

    closeTop(reason = "dismiss") {
      const record = this.stack[this.stack.length - 1];
      if (!record) return;
      const allow = record.dismissible || record.kind === "ask";
      if (!allow) return;
      if (typeof record.dismiss === "function") record.dismiss(reason);
      else {
        this.removeLayer(record);
        record.onDismiss?.(reason);
      }
    }

    onKeyDown(event) {
      const top = this.stack[this.stack.length - 1];
      if (!top) return;
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeTop("escape");
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        top.dialog.querySelectorAll(
          'button:not([disabled]):not([hidden]), a[href], video[controls], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((node) => !node.hidden && node.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    openTask(options = {}) {
      const record = this.createLayer({
        kind: "task",
        dismissible: true,
        wide: false,
        onDismiss: () => options.onCancel?.(),
      });
      record.title.textContent = options.title || "3D 视频生成器";
      record.layer.dataset.popupId = options.id || "task";

      const statusRow = element("div", "task-status-row");
      const statusMark = element("span", "task-status-mark");
      statusMark.append(icon(ICON_SPARK));
      const statusCopy = element("div", "task-status-copy");
      const statusLabel = element("strong", "", options.message || "正在准备生成任务");
      const statusHint = element("span", "", "窗口由应用接管，请保持此页面打开");
      statusCopy.append(statusLabel, statusHint);
      statusRow.append(statusMark, statusCopy);

      const progressMeta = element("div", "progress-meta");
      const progressLabel = element("span", "", "启动中");
      const progressNumber = element("span", "", "0%");
      progressMeta.append(progressLabel, progressNumber);
      const progressTrack = element("div", "progress-track");
      progressTrack.setAttribute("role", "progressbar");
      progressTrack.setAttribute("aria-valuemin", "0");
      progressTrack.setAttribute("aria-valuemax", "100");
      const progressBar = element("div", "progress-bar");
      progressTrack.append(progressBar);

      const logList = element("ol", "task-log");
      record.body.append(statusRow, progressMeta, progressTrack, logList);

      const cancelButton = element("button", "button button--quiet", "取消生成");
      cancelButton.type = "button";
      record.footer.append(cancelButton);

      let settled = false;
      const controller = {
        id: options.id,
        update: (state = {}) => {
          if (settled) return;
          const percent = Math.round(Math.min(100, Math.max(0, Number(state.percent ?? 0))));
          progressBar.style.width = `${percent}%`;
          progressTrack.setAttribute("aria-valuenow", String(percent));
          progressNumber.textContent = `${percent}%`;
          if (state.label) progressLabel.textContent = state.label;
          if (state.message) statusLabel.textContent = state.message;
          record.layer.classList.toggle("is-complete", percent >= 100);
        },
        log: (text) => {
          if (settled || !text) return;
          const item = element("li", "", text);
          logList.append(item);
          while (logList.children.length > 5) logList.firstElementChild.remove();
          logList.scrollTop = logList.scrollHeight;
        },
        close: (reason = "closed") => {
          if (settled) return;
          settled = true;
          this.removeLayer(record);
          options.onClose?.(reason);
        },
        get closed() {
          return settled;
        },
      };

      function cancel(reason) {
        if (settled) return;
        settled = true;
        this.removeLayer(record);
        options.onCancel?.(reason);
      }
      record.dismiss = cancel.bind(this);
      cancelButton.addEventListener("click", () => cancel.call(this, "button"));
      return controller;
    }

    showNotice({ kind = "alert", message = "", defaultValue = "" } = {}) {
      const record = this.createLayer({
        kind: "notice",
        dismissible: true,
        wide: false,
      });
      record.title.textContent =
        kind === "prompt"
          ? "输入请求已接管"
          : kind === "confirm"
            ? "确认请求已接管"
            : "提示弹窗已接管";
      const lead = element(
        "p",
        "notice-message",
        String(message || "页面触发了一个浏览器弹窗。"),
      );
      record.body.append(lead);
      if (kind === "prompt") {
        const note = element(
          "p",
          "notice-note",
          defaultValue
            ? `原默认值：${String(defaultValue)}。此同步 prompt 已安全取消，异步交互请使用应用的确认弹窗。`
            : "此同步 prompt 已安全取消，避免阻塞生成任务。",
        );
        record.body.append(note);
      } else if (kind === "confirm") {
        record.body.append(
          element(
            "p",
            "notice-note",
            "同步 confirm 已返回“取消”以避免阻塞页面；需要选择时请使用异步确认框。",
          ),
        );
      }
      const closeButton = element("button", "button button--primary", "知道了");
      closeButton.type = "button";
      record.footer.append(closeButton);
      function dismiss() {
        this.removeLayer(record);
      }
      record.dismiss = dismiss.bind(this);
      closeButton.addEventListener("click", () => dismiss.call(this));
      return record;
    }

    captureDialog(kind, message, defaultValue) {
      return this.showNotice({ kind, message, defaultValue });
    }

    captureWindowOpen(url, target, features) {
      const broker = this;
      const record = this.createLayer({
        kind: "window",
        dismissible: true,
        wide: false,
      });
      record.layer.dataset.popupId = "window-open";
      record.title.textContent = "新窗口已接管";
      let originLabel = "本地空白页";
      let displayUrl = url;
      try {
        if (url !== "about:blank") {
          const parsed = new URL(url);
          originLabel = parsed.origin;
          displayUrl = parsed.href;
        }
      } catch {
        originLabel = "自定义地址";
      }

      const lead = element(
        "p",
        "notice-message",
        "页面尝试打开的新窗口没有脱离当前任务，而是被收进了这个受控弹窗。",
      );
      const urlCard = element("div", "captured-url");
      const meta = element("div", "captured-url__meta");
      meta.append(
        element("span", "captured-url__origin", originLabel),
        element("strong", "captured-url__action", "window.open()"),
      );
      const code = element("code", "captured-url__value", displayUrl);
      urlCard.append(meta, code);
      const detail = element(
        "p",
        "notice-note",
        `目标：${target}。原始弹窗句柄已被替换为受控句柄，关闭此弹窗时会同步更新句柄状态。`,
      );
      record.body.append(lead, urlCard, detail);

      const handle = {
        closed: false,
        name: target,
        opener: window,
        focus() {
          record.dialog.focus();
        },
        blur() {},
        close() {
          if (handle.closed) return;
          closeWindow.call(broker);
        },
        postMessage() {},
      };
      function closeWindow() {
        if (handle.closed) return;
        handle.closed = true;
        broker.removeLayer(record);
      }

      record.dismiss = closeWindow.bind(broker);
      const closeButton = element("button", "button button--primary", "关闭受控窗口");
      closeButton.type = "button";
      closeButton.addEventListener("click", () => closeWindow.call(broker));
      record.footer.append(closeButton);
      record.layer.classList.add("captures-handle");
      record.layer._handle = handle;
      return handle;
    }

    askConfirm(message, options = {}) {
      return new Promise((resolve) => {
        const record = this.createLayer({
          kind: "ask",
          dismissible: true,
          wide: false,
        });
        record.title.textContent = options.title || "需要你的确认";
        const copy = element("p", "notice-message", String(message || ""));
        record.body.append(copy);
        if (options.detail) record.body.append(element("p", "notice-note", options.detail));

        const cancelButton = element("button", "button button--quiet", options.cancelText || "取消");
        const okButton = element("button", "button button--primary", options.okText || "确认");
        cancelButton.type = "button";
        okButton.type = "button";
        record.footer.append(cancelButton, okButton);

        let settled = false;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          this.removeLayer(record);
          resolve(value);
        };
        record.dismiss = () => finish(false);
        cancelButton.addEventListener("click", () => finish(false));
        okButton.addEventListener("click", () => finish(true));
      });
    }

    showPreview(options) {
      return new Promise((resolve) => {
        const record = this.createLayer({
          kind: "preview",
          dismissible: false,
          wide: true,
        });
        record.layer.dataset.popupId = "preview";
        record.title.textContent = options.title || "短片已生成，请确认";

        const layout = element("div", "preview-layout");
        const videoFrame = element("div", "preview-video-frame");
        const video = element("video", "preview-video");
        video.controls = true;
        video.autoplay = true;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        video.preload = "auto";
        if (options.posterUrl) video.poster = options.posterUrl;
        video.src = options.videoUrl;
        video.setAttribute("aria-label", "生成的眨眼短片预览");
        const filmCorner = element("span", "preview-film-corner", "PREVIEW");
        videoFrame.append(video, filmCorner);

        const side = element("div", "preview-side");
        const kicker = element("p", "preview-kicker", "成片预览");
        const heading = element("h3", "preview-heading", "看看眨眼是否自然");
        const description = element(
          "p",
          "preview-description",
          options.description ||
            "输入源已经由静态图片替换为 3D 视频并在受控窗口中自动播放。请检查画面后再作决定。",
        );
        const sourceSwap = element("div", "source-swap-card");
        const sourceBefore = element("div", "source-swap-node");
        sourceBefore.append(
          element("span", "", "原输入"),
          element("strong", "", "IMAGE"),
        );
        const sourceArrow = element("span", "source-swap-arrow", "→");
        const sourceAfter = element("div", "source-swap-node is-current");
        sourceAfter.append(
          element("span", "", "当前播放源"),
          element("strong", "", "VIDEO · AUTOPLAY"),
        );
        sourceSwap.append(sourceBefore, sourceArrow, sourceAfter);
        const facts = element("dl", "preview-facts");
        const seconds = ((Number(options.durationMs) || 3600) / 1000).toFixed(1);
        const factRows = [
          ["时长", `${seconds} 秒`],
          ["画幅", `${options.width || 720} × ${options.height || 900}`],
          ["帧率", `${options.fps || 30} fps`],
          ["生成引擎", options.engine || "local"],
        ];
        for (const [label, value] of factRows) {
          const row = element("div", "preview-fact");
          row.append(element("dt", "", label), element("dd", "", String(value)));
          facts.append(row);
        }
        const status = element("div", "preview-status is-loading");
        const dot = element("span", "status-dot");
        const statusText = element("span", "", "正在从替换后的视频源播放…");
        status.append(dot, statusText);

        side.append(kicker, heading, description, sourceSwap, facts, status);
        layout.append(videoFrame, side);
        record.body.append(layout);

        const download = element("a", "button button--quiet", "下载短片");
        download.href = options.videoUrl;
        download.download = options.downloadName || "blink-portrait.mp4";
        const reject = element("button", "button button--ghost", "返回调整");
        const accept = element("button", "button button--primary button--confirm", "确认完成");
        reject.type = "button";
        accept.type = "button";
        accept.disabled = true;
        const confirmHint = element("span", "confirm-hint", "视频载入后可确认");
        record.footer.append(download, confirmHint, reject, accept);

        let settled = false;
        const finish = (decision) => {
          if (settled) return;
          settled = true;
          video.pause();
          this.removeLayer(record);
          resolve({ decision });
        };
        record.dismiss = () => finish("close");

        const markReady = () => {
          status.classList.remove("is-loading", "is-error");
          status.classList.add("is-ready");
          statusText.textContent = "3D 视频源正在循环播放，等待确认";
          accept.disabled = false;
          confirmHint.textContent = "等待你的确认";
          video.play().catch(() => {});
        };
        video.addEventListener("loadeddata", markReady, { once: true });
        video.addEventListener("canplay", markReady, { once: true });
        video.addEventListener(
          "error",
          () => {
            status.classList.remove("is-loading");
            status.classList.add("is-error");
            statusText.textContent = "视频载入失败，请返回重新生成";
            accept.disabled = true;
          },
          { once: true },
        );
        reject.addEventListener("click", () => finish("reject"));
        accept.addEventListener("click", () => finish("accept"));
      });
    }

    get activePopupIds() {
      return this.stack.map((item) => item.layer.dataset.popupId || item.kind);
    }
  }

  global.PopupBroker = PopupBroker;
})(window);
