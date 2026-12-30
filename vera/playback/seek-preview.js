// Zero-server seek previews (Android phone: SeekPreviewRules.kt, SeekPreviewController.kt; vera/proofs/SeekPreviewSpec.lean).
// Picks small, cached, 8-bit SDR H.264/HEVC copies (<= 720p, <= 5.0 Mb/s) — or the playing video itself when it already
// meets those limits — so the player can decode single keyframes with a software decoder while dragging the seek bar.
// Reuses veraAudioList's live 18+ verdict, viewer check, and stream-rule filter.

const VERA_SEEK_MOST_COPIES = 4;
const VERA_SEEK_MAX_RES = 720;
const VERA_SEEK_MAX_RATE = 5.0;

const VERA_SEEK_BAD_HDR = /\b(?:hdr10\+?|hdr|hlg|dovi|dolby[ ._-]?vision|dv|10[ ._-]?bit|hi10p?|main[ ._-]?10)\b/i;
const VERA_SEEK_BAD_CODEC = /\b(?:av1|vp9|vp8|mpeg[ ._-]?2|xvid|divx|wmv|vc[ ._-]?1)\b/i;
const VERA_SEEK_HEVC = /\b(?:hevc|h\.?265|x265)\b/i;
const VERA_SEEK_AVC = /\b(?:avc|h\.?264|x264)\b/i;

const veraSeekKey = (link) => String(link || "").replace(/^#/, "").split("?")[0];
const veraSeekLink = (x) => (x && x.st && x.st.deepLinks && x.st.deepLinks.player) || "";

function veraSeekText(x) {
  const st = (x && x.st) || {};
  const d = (x && x.d) || {};
  const fn = st.behaviorHints && st.behaviorHints.filename;
  return [d.codec, d.format, d.hdrType, st.name, st.title, st.description, fn]
    .filter((v) => typeof v === "string" && v.length > 0)
    .join(" ");
}

function veraSeekCodecOf(x) {
  const text = veraSeekText(x);
  if (VERA_SEEK_BAD_CODEC.test(text)) return "";
  if (VERA_SEEK_HEVC.test(text)) return "hevc";
  if (VERA_SEEK_AVC.test(text)) return "h264";
  return "unknown";
}

function veraSeekHdrSafe(x) {
  const d = (x && x.d) || {};
  if (d.hdr || d.dv || d.dolbyVision) return false;
  if (typeof d.hdrType === "string" && d.hdrType.trim() && d.hdrType.trim().toLowerCase() !== "sdr") return false;
  if (VERA_SEEK_BAD_HDR.test(veraSeekText(x))) return false;
  return true;
}

// Nobody asked for these copies: one that doesn't say it's cached could start a download at the debrid service, so it's left alone
// (SeekPreviewSpec `mayOpen`). The one that plays is open already.
function veraSeekEligible(x, opts, self) {
  if (!x || !x.d || !veraSeekLink(x)) return false;
  if (x.torrent) return false;
  const d = x.d;
  if (d.source === "CAM" || d.pending || d.clip || d.offTitle) return false;
  if (!opts.allowed || !opts.allowed(x)) return false;
  if (!d.instant && !self) return false;
  const url = x.st && x.st.url;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return false;
  if (/\.(?:m3u8|mpd)(?:[?#]|$)/i.test(url)) return false;
  if (!(typeof d.res === "number" && Number.isFinite(d.res) && d.res > 0 && d.res <= VERA_SEEK_MAX_RES)) return false;
  if (!(typeof d.rate === "number" && Number.isFinite(d.rate) && d.rate > 0 && d.rate <= VERA_SEEK_MAX_RATE)) return false;
  if (!veraSeekHdrSafe(x)) return false;
  if (!veraSeekCodecOf(x)) return false;
  return true;
}

// Preference: 480p H.264 -> 480p HEVC -> 720p HEVC -> 720p H.264 (lower CPU/bandwidth first).
function veraSeekTier(res, codec) {
  if (res <= 540) return codec === "h264" ? 0 : codec === "hevc" ? 1 : 2;
  return codec === "hevc" ? 3 : codec === "h264" ? 4 : 5;
}

export function veraSeekPreviewCopies(items, opts = {}) {
  const here = veraSeekKey(opts.playing);
  const all = Array.isArray(items) ? items : [];
  const now = all.find((x) => veraSeekKey(veraSeekLink(x)) === here);
  const source = (now && now.d && now.d.source) || "WEB";
  const isSelf = (x) => !!here && veraSeekKey(veraSeekLink(x)) === here;
  const seen = new Set();

  return all
    .filter((x) => veraSeekEligible(x, opts, isSelf(x)))
    .map((x) => {
      const self = isSelf(x);
      const codec = veraSeekCodecOf(x);
      return {
        x,
        self,
        codec,
        by: [
          self ? 0 : 1,
          x.d.source === source ? 0 : 1,
          veraSeekTier(x.d.res, codec),
          x.d.lesser ? 1 : 0,
          x.d.rate,
        ],
      };
    })
    .sort((a, b) => {
      for (let i = 0; i < a.by.length; i++) if (a.by[i] !== b.by[i]) return a.by[i] - b.by[i];
      return 0;
    })
    .filter(({ x }) => {
      const key = (opts.dedupe && opts.dedupe(x)) || x.st.url;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, VERA_SEEK_MOST_COPIES)
    .map(({ x, self, codec }) => {
      const asks = x.st.behaviorHints && x.st.behaviorHints.proxyHeaders && x.st.behaviorHints.proxyHeaders.request;
      const headers = {};
      for (const [k, v] of Object.entries(asks && typeof asks === "object" ? asks : {})) if (v != null) headers[k] = String(v);
      return { url: x.st.url, headers, res: x.d.res, rate: x.d.rate, codec, self };
    });
}
