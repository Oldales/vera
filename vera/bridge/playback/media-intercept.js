// DOM/WebView media interception for #/player/ routes.
// Prevents WebView from fetching or playing media under the native player without throwing or firing error events.

export function installMediaInterception({
  win = globalThis,
  doc = win?.document,
  loc = win?.location,
} = {}) {
  const onPlayerRoute = () => /^#\/player\//.test(loc?.hash || "");
  const MediaEl = win?.HTMLMediaElement ?? (typeof HTMLMediaElement !== "undefined" ? HTMLMediaElement : undefined);
  const SourceEl = win?.HTMLSourceElement ?? (typeof HTMLSourceElement !== "undefined" ? HTMLSourceElement : undefined);
  const DomEl = win?.Element ?? (typeof Element !== "undefined" ? Element : undefined);

  const realPlay = MediaEl && MediaEl.prototype ? MediaEl.prototype.play : null;
  const realLoad = MediaEl && MediaEl.prototype ? MediaEl.prototype.load : null;

  if (MediaEl && MediaEl.prototype) {
    const mediaSrcDesc = Object.getOwnPropertyDescriptor(MediaEl.prototype, "src");
    if (mediaSrcDesc && mediaSrcDesc.set && mediaSrcDesc.configurable !== false) {
      Object.defineProperty(MediaEl.prototype, "src", {
        configurable: true,
        enumerable: mediaSrcDesc.enumerable,
        get() { return mediaSrcDesc.get ? mediaSrcDesc.get.call(this) : ""; },
        set(value) {
          if (onPlayerRoute()) {
            this.preload = "none";
            this.muted = true;
            return;
          }
          mediaSrcDesc.set.call(this, value);
        },
      });
    }
    if (realLoad) {
      MediaEl.prototype.load = function () {
        if (onPlayerRoute()) {
          this.preload = "none";
          this.muted = true;
          return;
        }
        return realLoad.apply(this, arguments);
      };
    }
    if (realPlay) {
      MediaEl.prototype.play = function () {
        if (onPlayerRoute()) {
          this.preload = "none";
          this.muted = true;
          try { this.pause(); } catch (_) { /* not ready */ }
          return Promise.resolve();
        }
        return realPlay.apply(this, arguments);
      };
    }
  }

  if (SourceEl && SourceEl.prototype) {
    const sourceSrcDesc = Object.getOwnPropertyDescriptor(SourceEl.prototype, "src");
    if (sourceSrcDesc && sourceSrcDesc.set && sourceSrcDesc.configurable !== false) {
      Object.defineProperty(SourceEl.prototype, "src", {
        configurable: true,
        enumerable: sourceSrcDesc.enumerable,
        get() { return sourceSrcDesc.get ? sourceSrcDesc.get.call(this) : ""; },
        set(value) {
          if (onPlayerRoute()) {
            const parent = this.parentElement;
            if (MediaEl && parent instanceof MediaEl) {
              parent.preload = "none";
              parent.muted = true;
            }
            return;
          }
          sourceSrcDesc.set.call(this, value);
        },
      });
    }
  }

  if (DomEl && DomEl.prototype && DomEl.prototype.setAttribute) {
    const realSetAttribute = DomEl.prototype.setAttribute;
    DomEl.prototype.setAttribute = function (name, value) {
      if (onPlayerRoute() && typeof name === "string" && name.toLowerCase() === "src") {
        const isMedia = MediaEl && this instanceof MediaEl;
        const isSource = SourceEl && this instanceof SourceEl;
        if (isMedia) {
          this.preload = "none";
          this.muted = true;
          return;
        }
        if (isSource) {
          const parent = this.parentElement;
          if (MediaEl && parent instanceof MediaEl) {
            parent.preload = "none";
            parent.muted = true;
          }
          return;
        }
      }
      return realSetAttribute.apply(this, arguments);
    };
  }

  function silenceWebPlayer() {
    if (!doc || typeof doc.querySelectorAll !== "function") return;
    doc.querySelectorAll('[class*="player-container"] video').forEach((v) => {
      v.preload = "none";
      v.muted = true;
      try { if (!v.paused) v.pause(); } catch (_) { /* not ready */ }
      try { v.removeAttribute("src"); } catch (_) { /* ignore */ }
      try { v.querySelectorAll("source").forEach((s) => s.remove()); } catch (_) { /* ignore */ }
      try { if (realLoad) realLoad.call(v); } catch (_) { /* not ready */ }
    });
  }

  return { onPlayerRoute, silenceWebPlayer };
}
