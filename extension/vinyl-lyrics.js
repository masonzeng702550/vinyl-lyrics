// Vinyl Lyrics — 全螢幕黑膠歌詞
// 左：旋轉黑膠（中心是專輯封面）＋唱針；右：同步歌詞（自動轉繁體）。
// 背景：有設定 MV 就播 MV（低畫質＋毛玻璃），沒有或播不了就用主題純色。
// 主題：依專輯封面自動配色，或手動選，可套用到全部歌曲或單一歌手。
// 開啟：播放列上的黑膠按鈕，或 ⌥⌘L（Windows：Ctrl+Alt+L）。關閉：Esc。
(async function VinylLyrics() {
  // 開機紀錄：之後如果又失靈，可以從這裡看出卡在哪一步
  const BOOT_KEY = "vinyl-lyrics:boot";
  const bootLog = (msg) => {
    try {
      const a = JSON.parse(localStorage.getItem(BOOT_KEY) || "[]");
      a.push(new Date().toISOString().slice(5, 19) + " " + msg);
      localStorage.setItem(BOOT_KEY, JSON.stringify(a.slice(-40)));
    } catch (e) {}
  };
  bootLog("script start");
  const ready = () => window.Spicetify && Spicetify.Player && Spicetify.Player.data !== undefined && Spicetify.CosmosAsync && Spicetify.Platform;
  const t0 = Date.now();
  while (!ready()) {
    // Spotify 啟動時偶爾會載入失敗（home-ads-container 錯誤），Spicetify 就一直準備不好。
    // 等 20 秒還不行就自動重新整理一次（等同按 ⌘R），同一次啟動最多一次，避免無限重整。
    if (Date.now() - t0 > 20000) {
      const missing = ["Spicetify", "Player", "data", "CosmosAsync", "Platform"].filter((k, i) =>
        [!window.Spicetify, !window.Spicetify?.Player, window.Spicetify?.Player?.data === undefined, !window.Spicetify?.CosmosAsync, !window.Spicetify?.Platform][i]);
      if (!sessionStorage.getItem("vl-reloaded")) {
        bootLog("not ready after 20s (missing: " + missing.join(",") + ") -> reload");
        sessionStorage.setItem("vl-reloaded", "1");
        location.reload();
        return;
      }
      bootLog("still not ready after reload (missing: " + missing.join(",") + "), keep waiting");
      while (!ready()) await new Promise((r) => setTimeout(r, 1000));
      break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  bootLog("spicetify ready after " + Math.round((Date.now() - t0) / 1000) + "s");
  window.addEventListener("error", (e) => {
    if (String(e.filename || "").includes("vinyl-lyrics")) bootLog("error: " + e.message);
  });
  if (window.__vinylLyrics) {
    try { window.__vinylLyrics.destroy(); } catch (e) {}
  }

  const OPENCC_URL = "https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/dist/umd/cn2t.js";
  const LEAD_MS = 250;
  const IDLE_MS = 2500;
  const STORE_KEY = "vinyl-lyrics:settings";
  const MV_W = 480, MV_H = 270; // 小尺寸播放，YouTube 會自動選低畫質

  // ---------- 主題 ----------
  const THEMES = {
    cocoa:    { name: "溫暖咖啡", bg: "#3a2418", text: "#f7e9d7", hi: "#ffd9a8" },
    rose:     { name: "玫瑰奶茶", bg: "#4a2a33", text: "#fbe9ec", hi: "#ffc9d4" },
    sunset:   { name: "夕陽橘",   bg: "#552c1c", text: "#fff0e2", hi: "#ffc387" },
    forest:   { name: "森林綠",   bg: "#1f3528", text: "#eaf3e3", hi: "#cbe8b0" },
    ocean:    { name: "海洋藍",   bg: "#163244", text: "#e6f3fa", hi: "#a8dcf5" },
    lavender: { name: "薰衣草",   bg: "#30264a", text: "#efe9fb", hi: "#d8c6ff" },
    midnight: { name: "午夜",     bg: "#15171f", text: "#ece7dc", hi: "#f3d9a6" },
    cream:    { name: "奶油米白", bg: "#efe3cf", text: "#3d2b20", hi: "#a5512a", light: true },
  };

  // ---------- 設定 ----------
  const DEFAULTS = {
    theme: "auto", artistThemes: {}, mv: {}, mvAuto: {}, mvNone: {}, mvOffset: {}, blur: 24, mvEnabled: true, autoMV: true,
    showProgress: true, showControls: true, darkness: 0.45, autoDim: true, discCenter: "auto",
    sound: { on: false, preset: "flat", bass: 0, mid: 0, treble: 0, space: 0, width: 0 },
  };
  const HELPER = "http://127.0.0.1:47823";
  const IS_WIN = /Windows/i.test(navigator.userAgent);
  const HOTKEY = IS_WIN ? "Ctrl+Alt+L" : "⌥⌘L";
  // 每個效果設定五個旋鈕：低音(dB)、中音(dB)、高音(dB)、空間感(0~1)、立體寬度(0~1)
  const SOUND_PRESETS = {
    flat:      { name: "原音",     bass: 0,  mid: 0,  treble: 0,  space: 0,    width: 0 },
    bass:      { name: "重低音",   bass: 12, mid: 0,  treble: 1,  space: 0.15, width: 0.5 },
    vocal:     { name: "人聲",     bass: 2,  mid: 3,  treble: 1,  space: 0.05, width: 0.1 },
    pop:       { name: "流行",     bass: 6,  mid: 2,  treble: 2,  space: 0.2,  width: 0.4 },
    rock:      { name: "搖滾",     bass: 8,  mid: -1, treble: 3,  space: 0.25, width: 0.6 },
    acoustic:  { name: "原聲",     bass: 3,  mid: 1,  treble: 2,  space: 0.3,  width: 0.3 },
    classical: { name: "古典",     bass: 4,  mid: 0,  treble: 2,  space: 0.6,  width: 0.5 },
    movie:     { name: "電影",     bass: 10, mid: 1,  treble: 1,  space: 0.6,  width: 0.8 },
    hall:      { name: "音樂廳",   bass: 6,  mid: 0,  treble: 1,  space: 0.85, width: 0.7 },
    live:      { name: "現場",     bass: 11, mid: 1,  treble: 2,  space: 0.65, width: 0.9 },
    night:     { name: "夜間柔和", bass: 3,  mid: -1, treble: -4, space: 0.1,  width: 0.2 },
  };
  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
      return { ...DEFAULTS, ...s, artistThemes: { ...(s.artistThemes || {}) }, mv: { ...(s.mv || {}) }, mvAuto: { ...(s.mvAuto || {}) }, mvNone: { ...(s.mvNone || {}) }, mvOffset: { ...(s.mvOffset || {}) }, sound: { ...DEFAULTS.sound, ...(s.sound || {}) } };
    } catch (e) {
      return { ...DEFAULTS, artistThemes: {}, mv: {}, mvAuto: {}, mvNone: {}, mvOffset: {}, sound: { ...DEFAULTS.sound } };
    }
  }
  let settings = loadSettings();
  function saveSettings() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) {}
  }

  // ---------- 簡轉繁 ----------
  let toTrad = (s) => s;
  let openccReady = null;
  function loadOpenCC() {
    if (openccReady) return openccReady;
    openccReady = new Promise((resolve) => {
      if (window.OpenCC && window.OpenCC.Converter) return resolve();
      const s = document.createElement("script");
      s.src = OPENCC_URL;
      s.onload = () => resolve();
      s.onerror = () => resolve();
      document.head.appendChild(s);
    }).then(() => {
      try {
        if (window.OpenCC && window.OpenCC.Converter) {
          const conv = window.OpenCC.Converter({ from: "cn", to: "tw" });
          toTrad = (s) => (s ? conv(s) : s);
        }
      } catch (e) {}
    });
    return openccReady;
  }
  loadOpenCC();

  // ---------- 樣式 ----------
  const CSS = `
  #vl-root{position:fixed;inset:0;z-index:2147483000;display:none;overflow:hidden;
    --vl-bg:#3a2418;--vl-text:#f7e9d7;--vl-hi:#ffd9a8;--vl-blur:24px;--vl-dark:.45;
    background:var(--vl-bg);color:var(--vl-text);
    font-family:var(--font-family,"SF Pro Text","PingFang TC","Noto Sans TC",sans-serif);
    -webkit-font-smoothing:antialiased;user-select:none;transition:background-color .8s ease,color .8s ease}
  #vl-root.vl-open{display:block;animation:vl-fade .45s ease both}
  @keyframes vl-fade{from{opacity:0}to{opacity:1}}

  /* 背景：純色（帶一點柔和的光）／ MV */
  #vl-root .vl-bg{position:absolute;inset:0;pointer-events:none;transition:opacity .8s ease;
    background:radial-gradient(ellipse 80% 70% at 28% 42%,color-mix(in srgb,var(--vl-bg) 84%,#fff) 0%,var(--vl-bg) 58%,color-mix(in srgb,var(--vl-bg) 78%,#000) 100%)}
  #vl-root .vl-mv{position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity 1.2s ease;overflow:hidden;
    filter:blur(var(--vl-blur)) saturate(1.15)}
  #vl-root .vl-mv iframe{position:absolute;left:50%;top:50%;width:${MV_W}px;height:${MV_H}px;border:0;transform-origin:center;pointer-events:none}
  #vl-root .vl-mv-tint{position:absolute;inset:0;pointer-events:none;opacity:0;transition:opacity 1.2s ease;
    background:color-mix(in srgb,var(--vl-bg) 55%,#000)}
  #vl-root.vl-has-mv .vl-mv{opacity:1}
  #vl-root.vl-has-mv.vl-mv-hold .vl-mv{opacity:0;transition-duration:.35s}
  #vl-root.vl-has-mv .vl-mv-tint{opacity:var(--vl-dark)}
  #vl-root.vl-has-mv .vl-line:not(.active),#vl-root.vl-has-mv .vl-meta,#vl-root.vl-has-mv .vl-prog{text-shadow:0 1px 14px rgba(0,0,0,.4)}
  #vl-root.vl-has-mv .vl-bg{opacity:0}

  #vl-root .vl-stage{position:relative;height:100%;display:grid;grid-template-columns:minmax(0,44fr) minmax(0,56fr);align-items:center;
    transition:grid-template-columns .9s cubic-bezier(.22,.8,.24,1)}
  #vl-root.vl-center .vl-stage{grid-template-columns:minmax(0,100fr) minmax(0,0fr)}
  #vl-root.vl-center .vl-left{padding-left:0}
  #vl-root.vl-center .vl-right{opacity:0;pointer-events:none}
  #vl-root .vl-sub{display:none;max-width:min(80vh,60vw);min-height:1.4em;text-align:center;font-size:clamp(16px,1.5vw,24px);font-weight:700;
    color:var(--vl-hi);transition:opacity .35s ease}
  #vl-root.vl-center.vl-has-sub .vl-sub{display:block}
  #vl-root .vl-sub.fade{opacity:0}

  /* 左：黑膠 */
  #vl-root .vl-left{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4.5vh;padding-left:3vw;transition:padding .9s cubic-bezier(.22,.8,.24,1)}
  #vl-root .vl-disc-wrap{--d:min(64vh,36vw);width:var(--d);height:var(--d);position:relative;filter:drop-shadow(0 30px 50px rgba(0,0,0,.45))}
  #vl-root .vl-disc{position:absolute;inset:0;border-radius:50%;
    background:
      radial-gradient(circle at 50% 50%,transparent 0 29%,rgba(255,255,255,.05) 29.4%,transparent 30.2%),
      repeating-radial-gradient(circle at 50% 50%,#141010 0 1.6px,#1d1816 1.6px 3.2px);
    animation:vl-spin 9s linear infinite;animation-play-state:paused}
  #vl-root.vl-playing .vl-disc{animation-play-state:running}
  @keyframes vl-spin{to{transform:rotate(360deg)}}
  #vl-root .vl-sheen{position:absolute;inset:0;border-radius:50%;pointer-events:none;
    background:conic-gradient(from 30deg,transparent 0 8%,rgba(255,236,210,.10) 14%,transparent 22% 52%,rgba(255,236,210,.08) 62%,transparent 70%);
    box-shadow:inset 0 0 0 2px rgba(255,255,255,.04),inset 0 0 40px rgba(0,0,0,.6)}
  #vl-root .vl-label{position:absolute;inset:27%;border-radius:50%;overflow:hidden;background:#5a3a2a center/cover no-repeat;
    box-shadow:0 0 0 3px rgba(20,14,12,.9),0 0 0 5px rgba(255,220,180,.08)}
  #vl-root .vl-label::after{content:"";position:absolute;left:50%;top:50%;width:7%;height:7%;transform:translate(-50%,-50%);border-radius:50%;
    background:#1a1210;box-shadow:0 0 0 2px rgba(255,230,200,.25)}
  /* 唱針：播放時落在紋路上，暫停時抬起移到唱片外 */
  #vl-root .vl-arm{position:absolute;width:calc(var(--d)*.151);height:calc(var(--d)*.756);left:calc(var(--d)*.874);top:calc(var(--d)*-.026);
    overflow:visible;transform-origin:50% 10%;transform:rotate(-8deg);transition:transform 1s cubic-bezier(.45,.05,.25,1);pointer-events:none}
  #vl-root.vl-playing .vl-arm{transform:rotate(9deg)}
  #vl-root .vl-arm .vl-head{transition:transform .5s ease;transform-box:fill-box;transform-origin:50% 0}
  #vl-root:not(.vl-playing) .vl-arm .vl-head{transform:translateY(-4px) rotate(-4deg)}
  #vl-root .vl-meta{text-align:center;max-width:min(64vh,36vw)}
  #vl-root .vl-title{font-size:clamp(18px,1.9vw,30px);font-weight:800;letter-spacing:.01em;line-height:1.25;
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #vl-root .vl-title,#vl-root .vl-artist{text-overflow:clip}
  #vl-root .vl-mq{display:inline-block;white-space:nowrap}
  #vl-root .vl-mq>span{display:inline-block}
  #vl-root .vl-marquee{text-align:left;-webkit-mask-image:linear-gradient(90deg,transparent,#000 5%,#000 95%,transparent)}
  #vl-root .vl-marquee .vl-mq>span{padding-right:3em}
  #vl-root .vl-marquee .vl-mq{animation:vl-mq var(--mq-dur,10s) linear infinite}
  @keyframes vl-mq{0%,15%{transform:translateX(0)}100%{transform:translateX(-50%)}}
  #vl-root .vl-artist{margin-top:.5vh;font-size:clamp(13px,1.15vw,18px);font-weight:500;opacity:.62;
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

  /* 黑膠下方的小播放條 */
  #vl-root .vl-prog{width:min(64vh,36vw);display:flex;align-items:center;gap:12px;margin-top:-1.5vh;
    font-size:12px;font-variant-numeric:tabular-nums;color:var(--vl-text)}
  #vl-root.vl-no-prog .vl-prog{display:none}
  #vl-root .vl-prog span{opacity:.6;min-width:36px}
  #vl-root .vl-prog .vl-t-cur{text-align:right}
  #vl-root .vl-track{position:relative;flex:1;height:16px;cursor:pointer;touch-action:none}
  #vl-root .vl-track::before{content:"";position:absolute;left:0;right:0;top:50%;height:4px;margin-top:-2px;border-radius:2px;
    background:color-mix(in srgb,var(--vl-text) 18%,transparent)}
  #vl-root .vl-fill{position:absolute;left:0;top:50%;height:4px;margin-top:-2px;border-radius:2px;background:var(--vl-hi);width:0}
  #vl-root .vl-knob{position:absolute;top:50%;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;background:var(--vl-hi);
    left:0;opacity:0;transform:scale(.6);transition:opacity .2s,transform .2s;box-shadow:0 1px 4px rgba(0,0,0,.35)}
  #vl-root .vl-track:hover .vl-knob,#vl-root .vl-track.drag .vl-knob{opacity:1;transform:scale(1)}

  /* 迷你控制鈕：滑鼠動才出現 */
  #vl-root .vl-ctrls{display:flex;align-items:center;justify-content:center;gap:18px;margin-top:-2.2vh;opacity:0;transition:opacity .35s ease}
  #vl-root.vl-active-ui .vl-ctrls,#vl-root.vl-panel-open .vl-ctrls{opacity:1}
  #vl-root.vl-no-ctrls .vl-ctrls{display:none}
  #vl-root .vl-ctrls button{border:0;background:none;color:var(--vl-text);width:38px;height:38px;border-radius:50%;cursor:pointer;
    display:grid;place-items:center;opacity:.85;transition:opacity .2s,transform .15s,background .2s}
  #vl-root .vl-ctrls button:hover{opacity:1;background:color-mix(in srgb,var(--vl-text) 12%,transparent)}
  #vl-root .vl-ctrls button:active{transform:scale(.92)}
  #vl-root .vl-ctrls .vl-pp{width:46px;height:46px;background:var(--vl-text);color:var(--vl-bg);opacity:1}
  #vl-root .vl-ctrls .vl-pp:hover{background:var(--vl-hi)}
  #vl-root .vl-ctrls .vl-heart.on{color:var(--vl-hi);opacity:1}
  #vl-root .vl-ctrls svg{width:20px;height:20px;fill:currentColor}
  #vl-root .vl-ctrls .vl-pp svg{width:22px;height:22px}

  /* 右：歌詞 */
  #vl-root .vl-right{position:relative;height:100%;overflow:hidden;transition:opacity .6s ease;
    -webkit-mask-image:linear-gradient(to bottom,transparent 0%,#000 22%,#000 78%,transparent 100%);
            mask-image:linear-gradient(to bottom,transparent 0%,#000 22%,#000 78%,transparent 100%)}
  #vl-root .vl-lines{position:absolute;left:6vw;right:5vw;top:0;transition:transform .7s cubic-bezier(.22,.8,.24,1);will-change:transform}
  #vl-root .vl-line{font-size:clamp(22px,2.55vw,44px);font-weight:800;line-height:1.35;padding:1.1vh 0;
    opacity:.3;transform-origin:left center;transform:scale(.96);
    transition:opacity .5s ease,transform .5s ease,color .5s ease,text-shadow .5s ease;cursor:pointer;word-break:break-word}
  #vl-root .vl-line:hover{opacity:.55}
  #vl-root .vl-line.past{opacity:.4}
  #vl-root .vl-line.active{opacity:1;transform:scale(1);color:var(--vl-hi);text-shadow:0 0 28px color-mix(in srgb,var(--vl-hi) 40%,transparent)}
  #vl-root.vl-light .vl-line.active{text-shadow:none}
  #vl-root .vl-line.dots{letter-spacing:.4em}
  #vl-root.vl-unsynced .vl-line{opacity:.85;transform:none;cursor:default}
  #vl-root.vl-unsynced .vl-right{overflow-y:auto}
  #vl-root.vl-unsynced .vl-lines{position:relative;left:auto;right:auto;padding:30vh 5vw 30vh 6vw}
  #vl-root .vl-empty{position:absolute;inset:0;padding-left:6vw;display:flex;align-items:center;font-size:clamp(20px,2vw,32px);font-weight:700;opacity:.55}

  /* 右上角按鈕：滑鼠動才出現 */
  #vl-root .vl-tools{position:absolute;top:22px;right:26px;display:flex;gap:10px;z-index:3;opacity:0;transition:opacity .35s ease}
  #vl-root.vl-active-ui .vl-tools,#vl-root.vl-panel-open .vl-tools{opacity:1}
  #vl-root .vl-tools button{width:42px;height:42px;border-radius:50%;border:0;cursor:pointer;
    background:color-mix(in srgb,var(--vl-text) 14%,transparent);color:var(--vl-text);font-size:19px;line-height:42px;display:grid;place-items:center}
  #vl-root .vl-tools button:hover{background:color-mix(in srgb,var(--vl-text) 24%,transparent)}
  #vl-root.vl-idle:not(.vl-panel-open){cursor:none}

  /* 設定面板 */
  #vl-root .vl-panel{position:absolute;top:76px;right:26px;width:min(380px,calc(100vw - 52px));max-height:calc(100vh - 110px);overflow-y:auto;z-index:3;
    padding:20px 20px 18px;border-radius:18px;user-select:text;
    background:color-mix(in srgb,var(--vl-bg) 88%,#000);color:var(--vl-text);
    box-shadow:0 20px 50px rgba(0,0,0,.45),inset 0 0 0 1px color-mix(in srgb,var(--vl-text) 10%,transparent);
    display:none;font-size:14px;line-height:1.5}
  #vl-root.vl-light .vl-panel{background:color-mix(in srgb,var(--vl-bg) 92%,#fff)}
  #vl-root.vl-panel-open .vl-panel{display:block;animation:vl-fade .2s ease both}
  #vl-root .vl-panel h3{margin:0 0 10px;font-size:13px;font-weight:700;letter-spacing:.04em;opacity:.6}
  #vl-root .vl-panel section+section{margin-top:20px;padding-top:18px;border-top:1px solid color-mix(in srgb,var(--vl-text) 10%,transparent)}
  #vl-root .vl-seg{display:flex;padding:3px;border-radius:10px;background:color-mix(in srgb,var(--vl-text) 8%,transparent);margin-bottom:12px}
  #vl-root .vl-seg button{flex:1;border:0;border-radius:8px;padding:6px 8px;background:transparent;color:inherit;font:inherit;font-size:13px;cursor:pointer;
    overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #vl-root .vl-seg button.on{background:color-mix(in srgb,var(--vl-text) 16%,transparent);font-weight:700}
  #vl-root .vl-chips{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  #vl-root .vl-chip{display:flex;align-items:center;gap:8px;border:0;border-radius:10px;padding:8px 10px;cursor:pointer;text-align:left;
    background:color-mix(in srgb,var(--vl-text) 7%,transparent);color:inherit;font:inherit;font-size:13px}
  #vl-root .vl-chip:hover{background:color-mix(in srgb,var(--vl-text) 13%,transparent)}
  #vl-root .vl-chip.on{box-shadow:inset 0 0 0 2px var(--vl-hi);font-weight:700}
  #vl-root .vl-chip.auto{grid-column:1/-1}
  #vl-root .vl-dot{width:18px;height:18px;border-radius:50%;flex:none;box-shadow:inset 0 0 0 1px rgba(255,255,255,.25)}
  #vl-root .vl-note{margin-top:8px;font-size:12px;opacity:.6}
  #vl-root .vl-link{border:0;background:none;color:var(--vl-hi);font:inherit;font-size:12px;cursor:pointer;padding:0;text-decoration:underline}
  #vl-root .vl-row{display:flex;gap:8px;align-items:center}
  #vl-root .vl-input{flex:1;min-width:0;border:0;border-radius:10px;padding:9px 11px;font:inherit;font-size:13px;color:inherit;
    background:color-mix(in srgb,var(--vl-text) 9%,transparent);outline:none}
  #vl-root .vl-input:focus{box-shadow:inset 0 0 0 2px var(--vl-hi)}
  #vl-root .vl-btn{border:0;border-radius:10px;padding:9px 12px;font:inherit;font-size:13px;font-weight:700;cursor:pointer;
    background:var(--vl-hi);color:var(--vl-bg);white-space:nowrap}
  #vl-root .vl-btn.ghost{background:color-mix(in srgb,var(--vl-text) 12%,transparent);color:inherit}
  #vl-root .vl-status{margin-top:8px;font-size:12px;min-height:18px}
  #vl-root .vl-status.ok{color:var(--vl-hi)}
  #vl-root .vl-status.err{color:#ff9d8a}
  #vl-root.vl-light .vl-status.err{color:#b3261e}
  #vl-root .vl-range{width:100%;accent-color:var(--vl-hi)}
  #vl-root .vl-switch{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;cursor:pointer}
  #vl-root .vl-switch input{accent-color:var(--vl-hi);width:18px;height:18px}
  `;

  const style = document.createElement("style");
  style.id = "vl-style";
  style.textContent = CSS;
  document.head.appendChild(style);


  const SVG = {
    prev: '<svg viewBox="0 0 16 16"><path d="M3.3 1a.7.7 0 0 1 .7.7v5.15l9.95-5.744a.7.7 0 0 1 1.05.606v12.575a.7.7 0 0 1-1.05.607L4 9.149V14.3a.7.7 0 0 1-.7.7H1.7a.7.7 0 0 1-.7-.7V1.7a.7.7 0 0 1 .7-.7h1.6z"/></svg>',
    next: '<svg viewBox="0 0 16 16"><path d="M12.7 1a.7.7 0 0 0-.7.7v5.15L2.05 1.107A.7.7 0 0 0 1 1.712v12.575a.7.7 0 0 0 1.05.607L12 9.149V14.3a.7.7 0 0 0 .7.7h1.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7h-1.6z"/></svg>',
    play: '<svg viewBox="0 0 16 16"><path d="M3 1.713a.7.7 0 0 1 1.05-.607l10.89 6.288a.7.7 0 0 1 0 1.212L4.05 14.894A.7.7 0 0 1 3 14.288V1.713z"/></svg>',
    pause: '<svg viewBox="0 0 16 16"><path d="M2.7 1a.7.7 0 0 0-.7.7v12.6a.7.7 0 0 0 .7.7h2.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7H2.7zm8 0a.7.7 0 0 0-.7.7v12.6a.7.7 0 0 0 .7.7h2.6a.7.7 0 0 0 .7-.7V1.7a.7.7 0 0 0-.7-.7h-2.6z"/></svg>',
    heart: '<svg viewBox="0 0 16 16"><path d="M1.69 2A4.582 4.582 0 0 1 8 2.023 4.583 4.583 0 0 1 11.88.817h.002a4.618 4.618 0 0 1 3.782 3.65v.003a4.543 4.543 0 0 1-1.011 3.84L9.35 14.629a1.765 1.765 0 0 1-2.093.464 1.762 1.762 0 0 1-.605-.463L1.348 8.309A4.582 4.582 0 0 1 1.689 2zm3.158.252A3.082 3.082 0 0 0 2.49 7.337l.005.005L7.8 13.664a.264.264 0 0 0 .311.069.262.262 0 0 0 .09-.069l5.312-6.33a3.043 3.043 0 0 0 .68-2.573 3.118 3.118 0 0 0-2.551-2.463 3.079 3.079 0 0 0-2.612.816l-.007.007a1.501 1.501 0 0 1-2.045 0l-.009-.008a3.082 3.082 0 0 0-2.121-.861z"/></svg>',
    heartOn: '<svg viewBox="0 0 16 16"><path d="M15.724 4.22A4.313 4.313 0 0 0 12.192.814a4.269 4.269 0 0 0-3.622 1.13.837.837 0 0 1-1.14 0 4.272 4.272 0 0 0-6.21 5.855l5.916 7.05a1.128 1.128 0 0 0 1.727 0l5.916-7.05a4.228 4.228 0 0 0 .945-3.577z"/></svg>',
  };

  // ---------- 畫面 ----------
  const root = document.createElement("div");
  root.id = "vl-root";
  root.innerHTML = `
    <div class="vl-bg"></div>
    <div class="vl-mv"></div><div class="vl-mv-tint"></div>
    <div class="vl-stage">
      <div class="vl-left">
        <div class="vl-disc-wrap">
          <div class="vl-disc"><div class="vl-label"></div></div>
          <div class="vl-sheen"></div>
          <svg class="vl-arm" viewBox="0 0 60 300" aria-hidden="true">
            <defs>
              <linearGradient id="vl-metal" x1="0" x2="1">
                <stop offset="0" stop-color="#a8977f"/><stop offset=".5" stop-color="#f3e6d3"/><stop offset="1" stop-color="#9c8a73"/>
              </linearGradient>
            </defs>
            <path d="M36 36 L36 238 Q36 252 28 266" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="5" stroke-linecap="round"/>
            <rect x="22" y="2" width="16" height="12" rx="3" fill="#3a2a22"/>
            <circle cx="30" cy="30" r="15" fill="#2a1d17" stroke="#6b5444" stroke-width="2"/>
            <circle cx="30" cy="30" r="6.5" fill="url(#vl-metal)"/>
            <path d="M30 30 L30 232 Q30 246 22 260" fill="none" stroke="url(#vl-metal)" stroke-width="4.5" stroke-linecap="round"/>
            <g class="vl-head">
              <g transform="translate(22 262) rotate(28)">
                <rect x="-8" y="-3" width="16" height="26" rx="3" fill="#3a2a22" stroke="#c9b79f" stroke-width="1.4"/>
                <rect x="-2.5" y="21" width="5" height="6" rx="1" fill="#e9dcc8"/>
              </g>
            </g>
          </svg>
        </div>
        <div class="vl-meta"><div class="vl-title"></div><div class="vl-artist"></div></div>
        <div class="vl-sub"></div>
        <div class="vl-prog">
          <span class="vl-t-cur">0:00</span>
          <div class="vl-track"><div class="vl-fill"></div><div class="vl-knob"></div></div>
          <span class="vl-t-dur">0:00</span>
        </div>
        <div class="vl-ctrls">
          <button class="vl-heart" title="加入喜歡的歌曲"></button>
          <button class="vl-prev" title="上一首">${SVG.prev}</button>
          <button class="vl-pp" title="播放／暫停"></button>
          <button class="vl-next" title="下一首">${SVG.next}</button>
          <span style="width:38px"></span>
        </div>
      </div>
      <div class="vl-right"><div class="vl-lines"></div></div>
    </div>
    <div class="vl-tools">
      <button class="vl-gear" title="設定">⚙︎</button>
      <button class="vl-close" title="關閉 (Esc)">✕</button>
    </div>
    <div class="vl-panel">
      <section>
        <h3>背景顏色</h3>
        <div class="vl-seg vl-scope">
          <button data-scope="all">全部歌曲</button>
          <button data-scope="artist">只有這位歌手</button>
        </div>
        <div class="vl-chips"></div>
        <div class="vl-note vl-theme-note"></div>
      </section>
      <section>
        <h3>顯示</h3>
        <label class="vl-switch"><span>黑膠下方的播放條</span><input type="checkbox" class="vl-prog-on"></label>
        <label class="vl-switch"><span>迷你控制鈕（滑鼠動時出現）</span><input type="checkbox" class="vl-ctrls-on"></label>
        <div class="vl-row" style="margin-bottom:8px"><span>黑膠置中</span></div>
        <div class="vl-seg vl-center-seg" style="margin-bottom:0">
          <button data-center="auto">沒歌詞時</button>
          <button data-center="always">一律置中</button>
          <button data-center="off">不要置中</button>
        </div>
        <div class="vl-note vl-center-note"></div>
      </section>
      <section>
        <h3>MV 背景</h3>
        <label class="vl-switch"><span>播放 MV</span><input type="checkbox" class="vl-mv-on"></label>
        <label class="vl-switch"><span>自動幫我找 MV</span><input type="checkbox" class="vl-mv-auto"></label>
        <div class="vl-status vl-mv-status" style="margin:0 0 10px"></div>
        <div class="vl-row" style="margin-bottom:10px">
          <button class="vl-btn ghost vl-mv-next">不是這支，換一支</button>
          <button class="vl-btn ghost vl-mv-none">這首不要 MV</button>
        </div>
        <div class="vl-row">
          <input class="vl-input vl-mv-input" placeholder="貼上這首歌的 YouTube 連結" spellcheck="false">
          <button class="vl-btn vl-mv-save">儲存</button>
        </div>
        <div class="vl-row" style="margin-top:8px">
          <button class="vl-btn ghost vl-mv-search">到 YouTube 找 MV</button>
          <button class="vl-btn ghost vl-mv-clear">清除手動設定</button>
        </div>
        <div class="vl-mv-off-box" style="margin-top:12px">
          <div class="vl-row" style="align-items:center;gap:8px">
            <span style="flex:1">MV 時間微調</span>
            <button class="vl-btn ghost vl-mv-off" data-off="-1">−1 秒</button>
            <span class="vl-mv-off-val" style="min-width:4.5em;text-align:center"></span>
            <button class="vl-btn ghost vl-mv-off" data-off="1">+1 秒</button>
            <button class="vl-btn ghost vl-mv-off" data-off="0">歸零</button>
          </div>
          <div style="margin-top:6px;font-size:12px;opacity:.6">MV 畫面比歌慢就按 +，比歌快就按 −。每首歌會分開記住。</div>
        </div>
        <div style="margin-top:14px">
          <div class="vl-row" style="justify-content:space-between"><span>背景暗度（讓歌詞更清楚）</span><span class="vl-dark-val"></span></div>
          <input type="range" class="vl-range vl-dark" min="10" max="90" step="5">
          <label class="vl-switch" style="margin:6px 0 0"><span>MV 畫面太亮時自動加深</span><input type="checkbox" class="vl-autodim"></label>
          <div class="vl-note vl-dim-note"></div>
        </div>
        <div style="margin-top:10px">
          <div class="vl-row" style="justify-content:space-between"><span>毛玻璃強度</span><span class="vl-blur-val"></span></div>
          <input type="range" class="vl-range vl-blur" min="0" max="48" step="2">
        </div>
      </section>
      <section class="vl-snd-sec">
        <h3>音效</h3>
        <label class="vl-switch"><span>開啟音效</span><input type="checkbox" class="vl-snd-on"></label>
        <div class="vl-chips vl-snd-chips"></div>
        <div style="margin-top:4px">
          <div class="vl-snd-row" style="margin-top:8px">
            <div class="vl-row" style="justify-content:space-between"><span>低音</span><span class="vl-snd-bass-val"></span></div>
            <input type="range" class="vl-range vl-snd-knob" data-k="bass" min="0" max="18" step="0.5">
          </div>
          <div class="vl-snd-row" style="margin-top:8px">
            <div class="vl-row" style="justify-content:space-between"><span>中音（人聲）</span><span class="vl-snd-mid-val"></span></div>
            <input type="range" class="vl-range vl-snd-knob" data-k="mid" min="-6" max="6" step="0.5">
          </div>
          <div class="vl-snd-row" style="margin-top:8px">
            <div class="vl-row" style="justify-content:space-between"><span>高音</span><span class="vl-snd-treble-val"></span></div>
            <input type="range" class="vl-range vl-snd-knob" data-k="treble" min="-6" max="6" step="0.5">
          </div>
          <div class="vl-snd-row" style="margin-top:8px">
            <div class="vl-row" style="justify-content:space-between"><span>空間感</span><span class="vl-snd-space-val"></span></div>
            <input type="range" class="vl-range vl-snd-knob" data-k="space" min="0" max="1" step="0.01">
          </div>
          <div class="vl-snd-row" style="margin-top:8px">
            <div class="vl-row" style="justify-content:space-between"><span>立體寬度</span><span class="vl-snd-width-val"></span></div>
            <input type="range" class="vl-range vl-snd-knob" data-k="width" min="0" max="1" step="0.01">
          </div>
        </div>
        <div class="vl-note vl-snd-note"></div>
      </section>
    </div>`;
  document.body.appendChild(root);

  const $ = (sel) => root.querySelector(sel);
  const elLabel = $(".vl-label");
  const elTitle = $(".vl-title");
  const elArtist = $(".vl-artist");
  const elRight = $(".vl-right");
  const elLines = $(".vl-lines");
  const elMV = $(".vl-mv");
  const elPanel = $(".vl-panel");
  const elTrack = $(".vl-track");
  const elFill = $(".vl-fill");
  const elKnob = $(".vl-knob");
  const elCur = $(".vl-t-cur");
  const elDur = $(".vl-t-dur");

  // ---------- 狀態 ----------
  let open = false;
  let lines = [];
  let synced = false;
  let activeIdx = -2;
  let timer = 0;
  let idleTimer = 0;
  let loadToken = 0;
  let current = null; // { uri, artistUri, artistName, title, autoTheme }
  let scope = "all";
  let mvFrame = null;
  let mvId = null;
  let mvState = ""; // "", "loading", "ok", "error"
  let mvLum = null;
  let mvHoldTimer = 0, mvLastSt = null, mvStAt = 0, mvKick = 0;
  // YouTube 暫停、緩衝或結束時會蓋上標題、「更多影片」和 logo，這時先藏起 MV，只露出純色背景
  function mvStateSeen(st) {
    if (st == null) return;
    if (st === mvLastSt) return;
    const prev = mvLastSt;
    mvLastSt = st;
    mvStAt = Date.now();
    clearTimeout(mvHoldTimer);
    if (st === 1) {
      // 剛從暫停／載入恢復時，YouTube 的控制列還會停留幾秒，等它淡掉再顯示
      if (root.classList.contains("vl-mv-hold") || prev !== 3) {
        root.classList.add("vl-mv-hold");
        mvHoldTimer = setTimeout(() => root.classList.remove("vl-mv-hold"), 4000);
      }
      return;
    }
    mvHoldTimer = setTimeout(() => root.classList.add("vl-mv-hold"), st === 3 ? 1500 : 150);
  }
  let mvLastSeek = 0, mvDur = 0, mvHello = false, lastP = 0, lastTickT = 0;

  // ---------- 顏色工具 ----------
  const imgUrl = (u) => (u && u.startsWith("spotify:image:") ? "https://i.scdn.co/image/" + u.split(":")[2] : u || "");
  function hexToRgb(h) {
    const m = /^#?([0-9a-f]{6})$/i.exec(h || "");
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h /= 6;
    }
    return [h * 360, s, l];
  }
  const hsl = (h, s, l) => `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;

  // 從封面圖片取色（Spotify 內建的 colorExtractor 在新版會回傳 null）
  async function coverColors(url) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = url;
    await img.decode();
    const N = 48;
    const c = document.createElement("canvas");
    c.width = c.height = N;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0, N, N);
    const d = x.getImageData(0, 0, N, N).data;
    const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
    let ar = 0, ag = 0, ab = 0, aw = 0;
    for (let i = 0; i < d.length; i += 4) {
      const px = [d[i], d[i + 1], d[i + 2]];
      const [h, sat, l] = rgbToHsl(px);
      const wAvg = sat + 0.2;
      ar += px[0] * wAvg; ag += px[1] * wAvg; ab += px[2] * wAvg; aw += wAvg;
      const w = sat * Math.max(0, 1 - Math.abs(l - 0.55) * 1.6);
      if (w <= 0.05) continue;
      const bin = bins[Math.floor(h / 30) % 12];
      bin.w += w; bin.r += px[0] * w; bin.g += px[1] * w; bin.b += px[2] * w;
    }
    const avg = [ar / aw, ag / aw, ab / aw];
    const top = bins.reduce((m, b) => (b.w > m.w ? b : m), bins[0]);
    const accent = top.w > N * N * 0.02 ? [top.r / top.w, top.g / top.w, top.b / top.w] : avg;
    return { avg, accent };
  }

  // 依專輯封面產生一組柔和、偏暖的主題色
  async function autoThemeFor(coverUrl) {
    try {
      if (!coverUrl) return null;
      const { avg, accent } = await coverColors(coverUrl);
      const [ah, as] = rgbToHsl(accent);
      const [bh, bs] = rgbToHsl(avg);
      const warm = 28;
      const nudge = (h, k) => h + ((((warm - h + 540) % 360) - 180) * k);
      const useAccent = as > 0.25;
      const h = nudge(useAccent ? ah : bh, 0.18);
      const sat = useAccent ? as : bs;
      return {
        bg: hsl(h, Math.min(Math.max(sat * 0.6, 0.2), 0.45), 0.17),
        text: hsl(h, 0.3, 0.92),
        hi: hsl(nudge(ah, 0.12), Math.min(Math.max(as, 0.5), 0.85), 0.8),
      };
    } catch (e) {
      return null;
    }
  }

  function themeKeyFor(cur) {
    if (cur && cur.artistUri && settings.artistThemes[cur.artistUri]) return settings.artistThemes[cur.artistUri];
    return settings.theme || "auto";
  }
  function applyTheme() {
    const key = themeKeyFor(current);
    const t = key === "auto" ? (current && current.autoTheme) || THEMES.cocoa : THEMES[key] || THEMES.cocoa;
    root.style.setProperty("--vl-bg", t.bg);
    root.style.setProperty("--vl-text", t.text);
    root.style.setProperty("--vl-hi", t.hi);
    root.classList.toggle("vl-light", !!t.light);
    renderPanel();
  }

  // ---------- MV ----------
  function parseYouTubeId(s) {
    s = (s || "").trim();
    const m = s.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([\w-]{11})/);
    if (m) return m[1];
    return /^[\w-]{11}$/.test(s) ? s : null;
  }
  function ytCmd(func, args = []) {
    try { mvFrame && mvFrame.contentWindow.postMessage(JSON.stringify({ event: "command", func, args, id: 1, channel: "widget" }), "*"); } catch (e) {}
  }
  // MV 和歌曲的時間差（秒），每首歌＋每支影片分開記
  const offKey = () => (current && mvId ? current.uri + "|" + mvId : "");
  const mvOffset = () => Number(settings.mvOffset[offKey()]) || 0;
  const mvTarget = () => Spicetify.Player.getProgress() / 1000 + mvOffset();
  function mvSeek() {
    if (!mvFrame) return;
    mvLastSeek = Date.now();
    ytCmd("seekTo", [Math.max(0, mvTarget()), true]);
  }
  function noCaptions() {
    ytCmd("unloadModule", ["captions"]);
    ytCmd("unloadModule", ["cc"]);
    ytCmd("setOption", ["captions", "track", {}]);
  }
  function fitMV() {
    if (!mvFrame) return;
    const s = Math.max(root.clientWidth / MV_W, root.clientHeight / MV_H) * 1.45;
    mvFrame.style.transform = `translate(-50%,-50%) scale(${s})`;
  }
  function clearMV() {
    if (mvFrame) mvFrame.remove();
    mvFrame = null;
    mvId = null;
    mvLum = null;
    root.classList.remove("vl-has-mv", "vl-mv-hold");
    clearTimeout(mvHoldTimer);
    mvLastSt = null;
    applyDark();
  }
  function setMVStatus(state, text) {
    mvState = state;
    const el = $(".vl-mv-status");
    el.className = "vl-status vl-mv-status" + (state === "ok" ? " ok" : state === "error" ? " err" : "");
    el.textContent = text || "";
  }

  // 這首歌要放哪支 MV：手動設定 > 「不要 MV」 > 小幫手自動找到的
  function mvChoice(cur) {
    if (!cur || cur.isAd) return null;
    if (settings.mv[cur.uri]) return { id: settings.mv[cur.uri], source: "manual" };
    if (settings.mvNone[cur.uri]) return null;
    const a = settings.autoMV && settings.mvAuto[cur.uri];
    if (a && a.cands && a.cands.length) {
      const c = a.cands[Math.min(a.idx || 0, a.cands.length - 1)];
      return { id: c.id, source: "auto", title: c.title };
    }
    return null;
  }
  function idleMVText(cur) {
    if (!cur || cur.isAd) return "";
    if (!settings.mvEnabled) return "MV 已關閉，目前用純色背景";
    if (settings.mvNone[cur.uri]) return "這首設定為不放 MV";
    if (!settings.autoMV) return "這首還沒有設定 MV，目前用純色背景";
    if (cur.mvLookup === "pending") return "正在自動找 MV…";
    if (cur.mvLookup === "offline") return "MV 小幫手沒有回應，目前用純色背景";
    const a = settings.mvAuto[cur.uri];
    if (a && a.cands && !a.cands.length) return "找不到這首的官方 MV，目前用純色背景";
    if (a && a.cands && a.idx >= a.cands.length) return "候選的 MV 都試過了，目前用純色背景";
    return "這首還沒有 MV，目前用純色背景";
  }

  // 問本機的 MV 小幫手（用你的網路去 YouTube 找）
  async function lookupMV(cur, token) {
    if (!cur || cur.isAd || !settings.autoMV || settings.mv[cur.uri] || settings.mvNone[cur.uri]) return;
    const old = settings.mvAuto[cur.uri];
    // 找到過就不再找；沒找到的隔一天再試一次
    if (old && ((old.cands && old.cands.length) || Date.now() - (old.t || 0) < 864e5)) return;
    cur.mvLookup = "pending";
    if (token === loadToken) updateMV();
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 30000);
    try {
      const q = new URLSearchParams({ artist: cur.artistName, title: cur.title, dur: String(Math.round(cur.dur || 0)) });
      const r = await fetch(`${HELPER}/mv?${q}`, { signal: ctl.signal });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || r.status);
      settings.mvAuto[cur.uri] = { idx: 0, t: Date.now(), cands: (j.candidates || []).map((c) => ({ id: c.id, title: c.title })) };
      saveSettings();
      cur.mvLookup = "done";
    } catch (e) {
      cur.mvLookup = "offline";
    } finally {
      clearTimeout(to);
    }
    if (token === loadToken) {
      updateMV();
      renderPanel();
    }
  }
  function nextAutoCandidate(cur) {
    const a = cur && settings.mvAuto[cur.uri];
    if (!a || !a.cands) return false;
    a.idx = (a.idx || 0) + 1;
    saveSettings();
    return a.idx < a.cands.length;
  }

  // 從 YouTube 縮圖估計 MV 的亮度（0 暗 ~ 1 亮）
  async function thumbLum(id) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = 32; c.height = 18;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0, 32, 18);
    const d = x.getImageData(0, 0, 32, 18).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
    return sum / (d.length / 4);
  }
  function applyDark() {
    const base = Number(settings.darkness) || 0.45;
    const boost = settings.autoDim && mvLum != null ? Math.min(0.35, Math.max(0, (mvLum - 0.3) * 0.9)) : 0;
    root.style.setProperty("--vl-dark", String(Math.min(0.95, base + boost)));
    const note = $(".vl-dim-note");
    if (note) note.textContent = boost > 0.02 ? `這支 MV 比較亮，已自動再加深 ${Math.round(boost * 100)}%` : "";
  }

  function updateMV() {
    const choice = open && settings.mvEnabled ? mvChoice(current) : null;
    const id = choice && choice.id;
    if (!id) {
      clearMV();
      if (mvState !== "error") setMVStatus("", idleMVText(current));
      return;
    }
    if (id === mvId && mvFrame) return;
    clearMV();
    mvId = id;
    mvHello = false;
    mvDur = 0;
    const start = Math.max(0, Math.floor(mvTarget()));
    const params = new URLSearchParams({
      autoplay: Spicetify.Player.isPlaying() ? "1" : "0", mute: "1", controls: "0", disablekb: "1", playsinline: "1",
      loop: "1", playlist: id, rel: "0", iv_load_policy: "3", modestbranding: "1", enablejsapi: "1", cc_load_policy: "0", start: String(start),
      origin: location.origin,
    });
    const f = document.createElement("iframe");
    f.src = `https://www.youtube-nocookie.com/embed/${id}?${params}`;
    f.allow = "autoplay; encrypted-media";
    f.referrerPolicy = "strict-origin-when-cross-origin";
    f.tabIndex = -1;
    f.addEventListener("load", () => {
      // 跟 YouTube 打招呼並訂閱事件，之後它才會回報播放到哪裡（用來對時間）
      let tries = 0;
      const hello = () => {
        if (mvFrame !== f || mvHello || tries++ > 30) return;
        try { f.contentWindow.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), "*"); } catch (e) {}
        ytCmd("addEventListener", ["onStateChange"]);
        ytCmd("addEventListener", ["onError"]);
        setTimeout(hello, 500);
      };
      hello();
      ytCmd("mute");
      ytCmd("setPlaybackQuality", ["small"]);
      noCaptions();
    });
    mvFrame = f;
    elMV.appendChild(f);
    fitMV();
    const okText = choice.source === "auto" ? `自動找到：${choice.title || id}` : "正在播放你設定的 MV";
    setMVStatus("loading", "MV 載入中…");
    thumbLum(id).then((l) => {
      if (mvId === id) {
        mvLum = l;
        applyDark();
      }
    }).catch(() => {});
    // 等影片真的開始播再顯示，避免一開始的黑畫面
    clearTimeout(updateMV._t);
    updateMV._t = setTimeout(() => {
      if (mvFrame === f && mvState === "loading") {
        root.classList.add("vl-has-mv");
        setMVStatus("ok", okText);
      }
    }, 6000);
    updateMV._okText = okText;
  }
  function onYTMessage(e) {
    if (!mvFrame || e.source !== mvFrame.contentWindow) return;
    let d;
    try { d = typeof e.data === "string" ? JSON.parse(e.data) : e.data; } catch (err) { return; }
    if (!d) return;
    if (d.event === "onError") {
      const choice = mvChoice(current);
      clearMV();
      // 自動找到的影片不能嵌入時，自動試下一支
      if (choice && choice.source === "auto" && nextAutoCandidate(current)) {
        mvState = "";
        updateMV();
      } else {
        setMVStatus("error", choice && choice.source === "auto"
          ? "找到的 MV 都不允許嵌入，改用純色背景。"
          : "這支影片不允許嵌入或已失效，改用純色背景。換一支試試看。");
      }
      return;
    }
    if (d.event === "onStateChange") {
      if (d.info === 1) noCaptions();
      mvStateSeen(d.info);
    }
    const info = d.info || {};
    if (d.event === "infoDelivery" || d.event === "initialDelivery") {
      mvHello = true;
      if (d.info && typeof d.info.playerState === "number") mvStateSeen(d.info.playerState);
      if (info.playerState === 1 && mvState === "loading") {
        root.classList.add("vl-has-mv");
        setMVStatus("ok", updateMV._okText || "正在播放 MV");
      }
      // 跟 Spotify 的進度差太多就拉回來
      if (info.duration) mvDur = info.duration;
      if (typeof info.currentTime === "number" && mvDur && info.playerState !== 3 && Spicetify.Player.isPlaying()) {
        const want = mvTarget();
        if (want >= 0 && want < mvDur - 2 && Date.now() - mvLastSeek > 3000 && Math.abs(info.currentTime - want) > 1.2) mvSeek();
      }
    }
  }
  window.addEventListener("message", onYTMessage);

  // ---------- 音效（Spotify 等化器 ＋ 本機音效引擎，合成一組控制） ----------
  // 有音效引擎（選單列 App）時：低音、空間感、寬度交給引擎做（系統層處理，效果較紮實），
  // 中音、高音交給 Spotify 等化器；兩邊分工，不會重複加強低音。
  // 沒有引擎時：全部用 Spotify 等化器，空間感和寬度停用。
  const EQ = Spicetify.Platform && Spicetify.Platform.EqualizerAPI;
  const ENGINE = "http://127.0.0.1:47824";
  const SOUND_KNOBS = {
    bass:   { label: "低音",       min: 0,  max: 18, step: 0.5, fmt: (v) => `+${v.toFixed(1)} dB` },
    mid:    { label: "中音（人聲）", min: -6, max: 6,  step: 0.5, fmt: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB` },
    treble: { label: "高音",       min: -6, max: 6,  step: 0.5, fmt: (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} dB` },
    space:  { label: "空間感",     min: 0,  max: 1,  step: 0.01, fmt: (v) => `${Math.round(v * 100)}%`, engine: true },
    width:  { label: "立體寬度",   min: 0,  max: 1,  step: 0.01, fmt: (v) => `${Math.round(v * 100)}%`, engine: true },
  };
  let engineUp = null; // null 還不知道、true 有連上、false 沒開
  let eqUnsub = null;
  async function engineCall(path, slow) {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), slow ? 10000 : 2500);
    try {
      const r = await fetch(ENGINE + path, { signal: ctl.signal });
      const j = await r.json();
      engineUp = !!(j && j.ok);
      return engineUp ? j : null;
    } catch (e) {
      engineUp = false;
      return null;
    } finally {
      clearTimeout(to);
    }
  }
  function eqGainsFor(s, withEngine) {
    const low = withEngine ? [0, 0] : [s.bass * 0.6, s.bass * 0.35];
    const g = [low[0], low[1], s.mid * 0.5, s.mid, s.mid * 0.5 + s.treble * 0.5, s.treble];
    return g.map((v) => Math.max(-12, Math.min(12, Math.round(v * 2) / 2)));
  }
  let soundBusy = false, soundAgain = false;
  async function applySound() {
    if (soundBusy) { soundAgain = true; return; }
    soundBusy = true;
    const s = settings.sound;
    try {
      const st = await engineCall("/state");
      if (st) {
        if (s.on) {
          await engineCall(`/params?bass=${s.bass}&freq=85&space=${s.space}&width=${s.width}`);
          if (!st.routing) {
            $(".vl-snd-note").textContent = "正在開啟音效引擎…";
            await engineCall("/routing?on=1", true);
          }
        } else if (st.routing) {
          await engineCall("/routing?on=0", true);
        }
      }
      if (EQ) {
        if (s.on) {
          await EQ.setEnabledState(true);
          const g = eqGainsFor(s, !!st);
          for (let i = 0; i < EQ.filters.length && i < g.length; i++) await EQ.setFilterGain(EQ.filters[i].key, g[i]);
        } else {
          await EQ.setEnabledState(false);
        }
      }
    } catch (e) {
      console.warn("[Vinyl Lyrics] sound", e);
    }
    soundBusy = false;
    renderSound();
    if (soundAgain) { soundAgain = false; applySound(); }
  }
  let soundTimer = 0;
  function applySoundSoon() {
    if (soundTimer) return;
    soundTimer = setTimeout(() => { soundTimer = 0; applySound(); }, 150);
  }
  function renderSound() {
    const s = settings.sound;
    if (!EQ && engineUp === false) {
      $(".vl-snd-sec").style.display = "none";
      return;
    }
    $(".vl-snd-sec").style.display = "";
    $(".vl-snd-on").checked = !!s.on;
    $(".vl-snd-chips").innerHTML = Object.entries(SOUND_PRESETS)
      .map(([k, p]) => `<button class="vl-chip${s.on && s.preset === k ? " on" : ""}" data-snd="${k}">${p.name}</button>`)
      .join("");
    root.querySelectorAll(".vl-snd-knob").forEach((el) => {
      const k = el.dataset.k, def = SOUND_KNOBS[k];
      const v = Number(s[k]) || 0;
      if (document.activeElement !== el) el.value = String(v);
      $(`.vl-snd-${k}-val`).textContent = def.fmt(v);
      const usable = !def.engine || engineUp !== false;
      el.disabled = !usable;
      el.closest(".vl-snd-row").style.opacity = usable ? "" : ".4";
    });
    let note = "";
    if (engineUp === true) note = "音效引擎已連線：低音、空間感、寬度由引擎處理（會影響整台電腦的聲音），中音、高音由 Spotify 等化器處理。";
    else if (engineUp === false) note = IS_WIN
      ? "Windows 版只用 Spotify 等化器調整低音、中音、高音。空間感和立體寬度需要音效引擎，目前只支援 Mac。"
      : "目前只用 Spotify 等化器。沒有偵測到音效引擎（用 install.sh 安裝後會在背景自動執行），裝好就能多出更紮實的低音、空間感和立體寬度。";
    if (s.on && s.preset === "custom") note = "自訂效果。" + note;
    $(".vl-snd-note").textContent = note;
  }
  async function refreshSound() {
    const before = engineUp;
    await engineCall("/state");
    // 引擎剛打開或剛關掉時，重新分配低音給引擎或等化器
    if (before !== null && before !== engineUp && settings.sound.on) applySound();
    renderSound();
  }

  // ---------- 設定面板 ----------
  function renderPanel() {
    const cur = current;
    const artistName = cur ? cur.artistName : "";
    $(".vl-scope [data-scope=artist]").textContent = artistName ? `只有「${artistName}」` : "只有這位歌手";
    $(".vl-scope [data-scope=artist]").disabled = !cur || !cur.artistUri;
    root.querySelectorAll(".vl-scope button").forEach((b) => b.classList.toggle("on", b.dataset.scope === scope));
    const selected = scope === "artist" && cur ? settings.artistThemes[cur.artistUri] || null : settings.theme || "auto";
    const chips = $(".vl-chips");
    const autoColor = cur && cur.autoTheme ? cur.autoTheme.bg : THEMES.cocoa.bg;
    chips.innerHTML =
      `<button class="vl-chip auto${selected === "auto" ? " on" : ""}" data-theme="auto"><span class="vl-dot" style="background:${autoColor}"></span>自動（依專輯封面配色）</button>` +
      Object.entries(THEMES)
        .map(([k, t]) => `<button class="vl-chip${selected === k ? " on" : ""}" data-theme="${k}"><span class="vl-dot" style="background:${t.bg};box-shadow:inset 0 0 0 4px ${t.bg},inset 0 0 0 9px ${t.hi}"></span>${t.name}</button>`)
        .join("");
    let note = "";
    if (scope === "artist") {
      note = cur && settings.artistThemes[cur.artistUri]
        ? `「${artistName}」的歌都會用這個顏色。<button class="vl-link vl-clear-artist">改回跟隨全部歌曲</button>`
        : `選一個顏色，「${artistName}」的歌就會固定用它。`;
    } else if (cur && settings.artistThemes[cur.artistUri]) {
      note = `這位歌手另外設定了顏色，所以現在看到的是歌手專屬的顏色。`;
    }
    $(".vl-theme-note").innerHTML = note;
    $(".vl-mv-on").checked = !!settings.mvEnabled;
    $(".vl-mv-auto").checked = !!settings.autoMV;
    $(".vl-prog-on").checked = settings.showProgress !== false;
    $(".vl-ctrls-on").checked = settings.showControls !== false;
    root.querySelectorAll(".vl-center-seg button").forEach((b) => b.classList.toggle("on", b.dataset.center === (settings.discCenter || "auto")));
    $(".vl-center-note").textContent = settings.discCenter === "always"
      ? "歌詞會改成一行字幕，顯示在黑膠下方。"
      : settings.discCenter === "off" ? "黑膠固定在左邊。" : "這首歌找不到歌詞時，黑膠會移到畫面中間。";
    $(".vl-blur").value = String(settings.blur);
    $(".vl-blur-val").textContent = settings.blur + "px";
    $(".vl-dark").value = String(Math.round((Number(settings.darkness) || 0.45) * 100));
    $(".vl-dark-val").textContent = Math.round((Number(settings.darkness) || 0.45) * 100) + "%";
    $(".vl-autodim").checked = !!settings.autoDim;
    const choice = mvChoice(cur);
    const a = cur && settings.mvAuto[cur.uri];
    $(".vl-mv-next").style.display = choice && choice.source === "auto" && a && a.cands.length > 1 ? "" : "none";
    $(".vl-mv-none").style.display = choice ? "" : "none";
    const input = $(".vl-mv-input");
    if (document.activeElement !== input) input.value = cur && settings.mv[cur.uri] ? `https://youtu.be/${settings.mv[cur.uri]}` : "";
    $(".vl-mv-off-box").style.display = mvId ? "" : "none";
    const off = mvOffset();
    $(".vl-mv-off-val").textContent = (off > 0 ? "+" : "") + off + " 秒";
    applyDark();
    renderSound();
  }

  elPanel.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    const mvBtn = ["vl-mv-save", "vl-mv-clear", "vl-mv-next", "vl-mv-none"].some((c) => t.classList.contains(c));
    if (t.dataset.off !== undefined) {
      const k = offKey();
      if (!k) return;
      const d = Number(t.dataset.off);
      const v = d === 0 ? 0 : mvOffset() + d;
      if (v) settings.mvOffset[k] = v;
      else delete settings.mvOffset[k];
      saveSettings();
      mvSeek();
      renderPanel();
    } else if (t.dataset.scope && !t.disabled) {
      scope = t.dataset.scope;
      renderPanel();
    } else if (t.dataset.theme) {
      if (scope === "artist" && current && current.artistUri) settings.artistThemes[current.artistUri] = t.dataset.theme;
      else settings.theme = t.dataset.theme;
      saveSettings();
      applyTheme();
    } else if (t.dataset.snd) {
      const pr = SOUND_PRESETS[t.dataset.snd];
      Object.assign(settings.sound, { bass: pr.bass, mid: pr.mid, treble: pr.treble, space: pr.space, width: pr.width, preset: t.dataset.snd, on: true });
      saveSettings();
      renderSound();
      applySound();
    } else if (t.classList.contains("vl-clear-artist") && current) {
      delete settings.artistThemes[current.artistUri];
      saveSettings();
      applyTheme();
    } else if (mvBtn && current && current.isAd) {
      setMVStatus("error", "現在在播廣告，等歌曲開始再設定 MV。");
    } else if (t.classList.contains("vl-mv-save") && current) {
      const id = parseYouTubeId($(".vl-mv-input").value);
      if (!id) return setMVStatus("error", "看不懂這個連結，請貼 YouTube 影片網址。");
      settings.mv[current.uri] = id;
      delete settings.mvNone[current.uri];
      saveSettings();
      mvState = "";
      updateMV();
      renderPanel();
    } else if (t.classList.contains("vl-mv-clear") && current) {
      delete settings.mv[current.uri];
      delete settings.mvNone[current.uri];
      saveSettings();
      mvState = "";
      $(".vl-mv-input").value = "";
      updateMV();
      lookupMV(current, loadToken);
      renderPanel();
    } else if (t.classList.contains("vl-mv-next") && current) {
      mvState = "";
      if (!nextAutoCandidate(current)) setMVStatus("error", "沒有其他候選的 MV 了。");
      updateMV();
      renderPanel();
    } else if (t.classList.contains("vl-mv-none") && current) {
      delete settings.mv[current.uri];
      settings.mvNone[current.uri] = true;
      saveSettings();
      mvState = "";
      updateMV();
      renderPanel();
    } else if (t.classList.contains("vl-mv-search") && current) {
      const q = `${current.artistName} ${current.title} MV`;
      window.open("https://www.youtube.com/results?search_query=" + encodeURIComponent(q), "_blank");
    }
  });
  $(".vl-mv-on").addEventListener("change", (e) => {
    settings.mvEnabled = e.target.checked;
    saveSettings();
    mvState = "";
    updateMV();
  });
  $(".vl-mv-auto").addEventListener("change", (e) => {
    settings.autoMV = e.target.checked;
    saveSettings();
    mvState = "";
    updateMV();
    if (settings.autoMV) lookupMV(current, loadToken);
    renderPanel();
  });
  $(".vl-prog-on").addEventListener("change", (e) => {
    settings.showProgress = e.target.checked;
    saveSettings();
    root.classList.toggle("vl-no-prog", !settings.showProgress);
  });
  root.querySelectorAll(".vl-center-seg button").forEach((b) => b.addEventListener("click", () => {
    settings.discCenter = b.dataset.center;
    saveSettings();
    applyCenter();
    renderPanel();
  }));
  $(".vl-ctrls-on").addEventListener("change", (e) => {
    settings.showControls = e.target.checked;
    saveSettings();
    root.classList.toggle("vl-no-ctrls", !settings.showControls);
  });
  $(".vl-blur").addEventListener("input", (e) => {
    settings.blur = Number(e.target.value);
    root.style.setProperty("--vl-blur", settings.blur + "px");
    $(".vl-blur-val").textContent = settings.blur + "px";
  });
  $(".vl-blur").addEventListener("change", saveSettings);
  $(".vl-dark").addEventListener("input", (e) => {
    settings.darkness = Number(e.target.value) / 100;
    $(".vl-dark-val").textContent = e.target.value + "%";
    applyDark();
  });
  $(".vl-dark").addEventListener("change", saveSettings);
  $(".vl-autodim").addEventListener("change", (e) => {
    settings.autoDim = e.target.checked;
    saveSettings();
    applyDark();
  });
  $(".vl-snd-on").addEventListener("change", (e) => {
    settings.sound.on = e.target.checked;
    saveSettings();
    renderSound();
    applySound();
  });
  root.querySelectorAll(".vl-snd-knob").forEach((el) => {
    el.addEventListener("input", () => {
      const k = el.dataset.k;
      settings.sound[k] = Number(el.value);
      settings.sound.preset = "custom";
      settings.sound.on = true;
      $(`.vl-snd-${k}-val`).textContent = SOUND_KNOBS[k].fmt(Number(el.value));
      $(".vl-snd-on").checked = true;
      root.querySelectorAll(".vl-snd-chips .vl-chip").forEach((b) => b.classList.remove("on"));
      applySoundSoon();
    });
    el.addEventListener("change", saveSettings);
  });
  $(".vl-mv-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $(".vl-mv-save").click();
  });
  $(".vl-gear").addEventListener("click", () => {
    root.classList.toggle("vl-panel-open");
    renderPanel();
    refreshSound();
  });
  const sndPoll = setInterval(() => {
    if (open && root.classList.contains("vl-panel-open")) refreshSound();
  }, 4000);

  // ---------- 迷你控制鈕 ----------
  const elPP = $(".vl-pp");
  const elHeart = $(".vl-heart");
  function renderControls() {
    const playing = Spicetify.Player.isPlaying();
    const want = playing ? "pause" : "play";
    if (elPP.dataset.icon !== want) {
      elPP.innerHTML = SVG[want];
      elPP.dataset.icon = want;
    }
    let liked = false;
    try { liked = !!Spicetify.Player.getHeart(); } catch (e) {}
    const hw = liked ? "on" : "off";
    if (elHeart.dataset.icon !== hw) {
      elHeart.innerHTML = liked ? SVG.heartOn : SVG.heart;
      elHeart.dataset.icon = hw;
      elHeart.classList.toggle("on", liked);
      elHeart.title = liked ? "從喜歡的歌曲移除" : "加入喜歡的歌曲";
    }
  }
  $(".vl-prev").addEventListener("click", () => Spicetify.Player.back());
  $(".vl-next").addEventListener("click", () => Spicetify.Player.next());
  elPP.addEventListener("click", () => Spicetify.Player.togglePlay());
  elHeart.addEventListener("click", () => {
    try { Spicetify.Player.toggleHeart(); } catch (e) {}
    setTimeout(renderControls, 400);
  });

  // ---------- 歌詞 ----------
  async function fetchSpotifyLyrics(id) {
    try {
      const r = await Spicetify.CosmosAsync.get(
        `https://spclient.wg.spotify.com/color-lyrics/v2/track/${id}?format=json&vocalRemoval=false&market=from_token`
      );
      const ly = r && r.lyrics;
      if (!ly || !ly.lines || !ly.lines.length) return null;
      return {
        synced: ly.syncType === "LINE_SYNCED",
        lines: ly.lines.map((l) => ({ start: Number(l.startTimeMs) || 0, text: l.words || "" })),
      };
    } catch (e) {
      return null;
    }
  }
  function parseLRC(lrc) {
    const out = [];
    for (const raw of lrc.split(/\r?\n/)) {
      const tags = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      if (!tags.length) continue;
      const text = raw.replace(/\[[^\]]*\]/g, "").trim();
      for (const t of tags) out.push({ start: Math.round((Number(t[1]) * 60 + Number(t[2])) * 1000), text });
    }
    return out.sort((a, b) => a.start - b.start);
  }
  async function fetchLrclib(item) {
    try {
      const name = item.name || item.metadata?.title || "";
      const artist = (item.artists && item.artists[0]?.name) || item.metadata?.artist_name || "";
      const album = item.album?.name || item.metadata?.album_title || "";
      const dur = Math.round((item.duration?.milliseconds || Number(item.metadata?.duration) || 0) / 1000);
      const q = new URLSearchParams({ track_name: name, artist_name: artist, album_name: album, duration: String(dur) });
      const res = await fetch("https://lrclib.net/api/get?" + q.toString());
      if (!res.ok) return null;
      const j = await res.json();
      if (j.syncedLyrics) return { synced: true, lines: parseLRC(j.syncedLyrics) };
      if (j.plainLyrics) return { synced: false, lines: j.plainLyrics.split(/\r?\n/).map((t) => ({ start: 0, text: t })) };
      return null;
    } catch (e) {
      return null;
    }
  }
  function renderLines(emptyText) {
    elLines.innerHTML = "";
    elLines.style.transform = "";
    root.classList.toggle("vl-unsynced", !synced && lines.length > 0);
    const empty = root.querySelector(".vl-empty");
    if (empty) empty.remove();
    if (!lines.length) {
      const e = document.createElement("div");
      e.className = "vl-empty";
      e.textContent = emptyText || "♪ 這首歌暫時沒有歌詞";
      elRight.appendChild(e);
      applyCenter();
      return;
    }
    for (const l of lines) {
      const d = document.createElement("div");
      const isGap = !l.text || l.text === "♪";
      d.className = "vl-line" + (isGap ? " dots" : "");
      d.textContent = isGap ? "• • •" : l.text;
      if (synced) d.addEventListener("click", () => Spicetify.Player.seek(l.start));
      l.el = d;
      elLines.appendChild(d);
    }
    activeIdx = -2;
    applyCenter();
  }

  // 黑膠置中：auto = 沒歌詞時置中；always = 一律置中（歌詞變成黑膠下的一行字幕）；off = 不置中
  let subText = null;
  function applyCenter() {
    const mode = settings.discCenter || "auto";
    const center = mode === "always" || (mode === "auto" && !lines.length);
    const was = root.classList.contains("vl-center");
    root.classList.toggle("vl-center", center);
    root.classList.toggle("vl-has-sub", center && synced && lines.length > 0);
    if (!center || !synced) setSub("");
    else { const l = lines[activeIdx]; setSub(l && l.text && l.text !== "♪" ? l.text : ""); }
    if (was !== center) setTimeout(relayoutMeta, 950);
  }
  function setSub(t) {
    const el = $(".vl-sub");
    if (!el || t === subText) return;
    subText = t;
    el.classList.add("fade");
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.textContent = t; el.classList.remove("fade"); }, t ? 180 : 0);
  }

  async function loadTrack() {
    const item = Spicetify.Player.data && Spicetify.Player.data.item;
    if (!item) return;
    const token = ++loadToken;
    const meta = item.metadata || {};
    const cover = imgUrl(meta.image_xlarge_url || meta.image_large_url || meta.image_url || item.images?.[0]?.url);
    elLabel.style.backgroundImage = cover ? `url("${cover}")` : "";
    const firstArtist = (item.artists || [])[0] || {};
    const isAd = (item.uri || "").startsWith("spotify:ad:") || item.provider === "ad" || meta.is_advertisement === "true";
    current = {
      isAd,
      uri: item.uri,
      artistUri: firstArtist.uri || meta.artist_uri || "",
      artistName: firstArtist.name || meta.artist_name || "",
      title: item.name || meta.title || "",
      dur: (item.duration?.milliseconds || Number(meta.duration) || Spicetify.Player.getDuration() || 0) / 1000,
      autoTheme: null,
      mvLookup: "",
    };
    mvState = "";
    applyTheme();
    updateMV();
    renderControls();
    lookupMV(current, token);

    autoThemeFor(cover).then((t) => {
      if (token !== loadToken || !t) return;
      current.autoTheme = t;
      applyTheme();
    });

    await loadOpenCC();
    if (token !== loadToken) return;
    setMeta(elTitle, toTrad(current.title));
    setMeta(elArtist, toTrad((item.artists || []).map((a) => a.name).join("、") || meta.artist_name || ""));

    lines = [];
    synced = false;
    elLines.innerHTML = "";
    if (isAd) {
      setMeta(elTitle, "廣告");
      setMeta(elArtist, "歌曲稍後繼續");
      renderLines("♪ 廣告時間，稍等一下");
      return;
    }
    const id = (item.uri || "").split(":")[2];
    let res = id ? await fetchSpotifyLyrics(id) : null;
    if (!res || !res.synced) {
      const alt = await fetchLrclib(item);
      if (alt && (alt.synced || !res)) res = alt;
    }
    if (token !== loadToken) return;
    if (res) {
      synced = res.synced;
      lines = res.lines.map((l) => ({ start: l.start, text: toTrad(l.text.trim()) }));
      while (lines.length && !lines[0].text && synced) lines.shift();
    }
    renderLines();
  }

  // ---------- 同步 ----------
  function centerOn(idx) {
    const l = lines[idx];
    if (!l || !l.el) return;
    const y = elRight.clientHeight * 0.45 - (l.el.offsetTop + l.el.offsetHeight / 2);
    elLines.style.transform = `translateY(${Math.round(y)}px)`;
  }
  const fmt = (ms) => {
    const t = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
  };
  let dragRatio = null;
  function drawProgress(pos, dur) {
    const r = dur > 0 ? Math.min(1, Math.max(0, pos / dur)) : 0;
    elFill.style.width = r * 100 + "%";
    elKnob.style.left = r * 100 + "%";
    elCur.textContent = fmt(pos);
    elDur.textContent = fmt(dur);
  }
  function updateProgress() {
    if (settings.showProgress === false) return;
    const dur = Spicetify.Player.getDuration() || 0;
    drawProgress(dragRatio !== null ? dragRatio * dur : Spicetify.Player.getProgress(), dur);
  }
  function tick() {
    const nowP = Spicetify.Player.getProgress(), nowT = Date.now();
    if (mvFrame && lastTickT) {
      const expect = lastP + (Spicetify.Player.isPlaying() ? nowT - lastTickT : 0);
      if (Math.abs(nowP - expect) > 1500) mvSeek();
    }
    lastP = nowP;
    lastTickT = nowT;
    // 歌在播但 MV 卡在暫停／未開始超過 2 秒（例如自動播放被擋），就再叫它播一次
    if (mvFrame && Spicetify.Player.isPlaying() && document.visibilityState === "visible" &&
        (mvLastSt === 2 || mvLastSt === -1 || mvLastSt === 5) && nowT - mvStAt > 2000 && nowT - mvKick > 3000) {
      mvKick = nowT;
      mvSeek();
      ytCmd("playVideo");
    }
    root.classList.toggle("vl-playing", Spicetify.Player.isPlaying());
    updateProgress();
    renderControls();
    if (!synced || !lines.length) return;
    const pos = Spicetify.Player.getProgress() + LEAD_MS;
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].start <= pos) idx = i;
      else break;
    }
    if (idx === activeIdx) return;
    activeIdx = idx;
    lines.forEach((l, i) => {
      l.el.classList.toggle("active", i === idx);
      l.el.classList.toggle("past", i < idx);
    });
    centerOn(Math.max(idx, 0));
    if (root.classList.contains("vl-has-sub")) {
      const l = lines[idx];
      setSub(!l || !l.text || l.text === "♪" ? "" : l.text);
    }
  }

  // ---------- 標題太長時改成跑馬燈 ----------
  function setMeta(el, text) {
    el.dataset.text = text || "";
    el.title = text || "";
    layoutMarquee(el);
  }
  function layoutMarquee(el) {
    const text = el.dataset.text || "";
    el.classList.remove("vl-marquee");
    el.innerHTML = "";
    const mq = document.createElement("span");
    mq.className = "vl-mq";
    const a = document.createElement("span");
    a.textContent = text;
    mq.appendChild(a);
    el.appendChild(mq);
    if (!el.clientWidth || a.offsetWidth <= el.clientWidth + 1) return;
    const b = a.cloneNode(true);
    mq.appendChild(b);
    el.classList.add("vl-marquee");
    const dist = a.offsetWidth; // 移動一份文字（含間距）的距離
    el.style.setProperty("--mq-dur", Math.max(6, dist / 45 / 0.85).toFixed(1) + "s");
  }
  const relayoutMeta = () => [elTitle, elArtist].forEach(layoutMarquee);

  // ---------- 滑鼠閒置 ----------
  function poke() {
    root.classList.add("vl-active-ui");
    root.classList.remove("vl-idle");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      root.classList.remove("vl-active-ui");
      root.classList.add("vl-idle");
    }, IDLE_MS);
  }

  // ---------- 開關 ----------
  async function show() {
    if (open) return;
    open = true;
    root.style.setProperty("--vl-blur", settings.blur + "px");
    root.classList.toggle("vl-no-prog", settings.showProgress === false);
    root.classList.toggle("vl-no-ctrls", settings.showControls === false);
    root.classList.add("vl-open");
    poke();
    loadTrack();
    clearInterval(timer);
    timer = setInterval(tick, 80);
    tick();
    setTimeout(relayoutMeta, 60);
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    } catch (e) {}
  }
  function hide() {
    if (!open) return;
    open = false;
    root.classList.remove("vl-open", "vl-active-ui", "vl-idle", "vl-panel-open");
    clearInterval(timer);
    clearTimeout(idleTimer);
    clearMV();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  const toggle = () => (open ? hide() : show());

  // 點一下或拖曳播放條來跳轉
  const ratioAt = (e) => {
    const b = elTrack.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - b.left) / b.width));
  };
  elTrack.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    elTrack.setPointerCapture(e.pointerId);
    elTrack.classList.add("drag");
    dragRatio = ratioAt(e);
    updateProgress();
  });
  elTrack.addEventListener("pointermove", (e) => {
    if (dragRatio === null) return;
    dragRatio = ratioAt(e);
    updateProgress();
  });
  const endDrag = (e) => {
    if (dragRatio === null) return;
    const ms = Math.round(dragRatio * (Spicetify.Player.getDuration() || 0));
    dragRatio = null;
    elTrack.classList.remove("drag");
    Spicetify.Player.seek(ms);
    if (mvFrame) setTimeout(mvSeek, 200);
  };
  elTrack.addEventListener("pointerup", endDrag);
  elTrack.addEventListener("pointercancel", endDrag);

  const onKey = (e) => {
    if (e.altKey && (IS_WIN ? e.ctrlKey && !e.metaKey : e.metaKey) && (e.key === "l" || e.key === "L" || e.code === "KeyL")) {
      e.preventDefault();
      toggle();
      return;
    }
    if (!open) return;
    const typing = e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA");
    if (e.key === "Escape") {
      e.preventDefault();
      if (root.classList.contains("vl-panel-open")) root.classList.remove("vl-panel-open");
      else hide();
    } else if (e.code === "Space" && !typing) {
      e.preventDefault();
      Spicetify.Player.togglePlay();
    }
  };
  const onFs = () => {
    if (open && !document.fullscreenElement) hide();
  };
  // 切回 Spotify 視窗時，背景被暫停的 MV 立刻跟上歌曲
  const onVis = () => {
    if (document.visibilityState !== "visible" || !mvFrame) return;
    setTimeout(() => {
      mvSeek();
      if (Spicetify.Player.isPlaying()) ytCmd("playVideo");
    }, 300);
  };
  const onSong = () => {
    if (open) loadTrack();
  };
  const onResize = () => {
    fitMV();
    relayoutMeta();
    if (open && synced) centerOn(Math.max(activeIdx, 0));
  };
  const onPlayPause = () => {
    const playing = Spicetify.Player.isPlaying();
    root.classList.toggle("vl-playing", playing);
    if (mvFrame) {
      if (playing) {
        mvSeek();
        ytCmd("playVideo");
      } else ytCmd("pauseVideo");
    }
  };

  document.addEventListener("keydown", onKey, true);
  document.addEventListener("fullscreenchange", onFs);
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("resize", onResize);
  root.addEventListener("mousemove", poke);
  $(".vl-close").addEventListener("click", hide);
  Spicetify.Player.addEventListener("songchange", onSong);
  Spicetify.Player.addEventListener("onplaypause", onPlayPause);

  // ---------- 入口按鈕 ----------
  const ICON = `<svg role="img" height="16" width="16" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0a8 8 0 1 0 0 16A8 8 0 0 0 8 0zm0 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM8 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0 2.6a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8z"/></svg>`;
  // 新版 Spotify 的 Playbar API 不會顯示，所以自己放：複製歌詞按鈕的外框，放在它左邊
  const BTN_ID = "vl-playbar-btn";
  function placeButton() {
    if (document.getElementById(BTN_ID)) return;
    const H = window.innerHeight;
    const lyr = [...document.querySelectorAll('[data-testid="lyrics-button"]')].find((b) => b.getBoundingClientRect().top > H - 140);
    const anchor = lyr || document.querySelector('[data-testid="control-button-queue"]');
    if (!anchor) return;
    const wrap = anchor.parentElement;
    const clone = wrap.cloneNode(false);
    const btn = anchor.cloneNode(false);
    btn.removeAttribute("data-testid");
    btn.removeAttribute("aria-pressed");
    btn.removeAttribute("data-active");
    btn.id = BTN_ID;
    btn.setAttribute("aria-label", `黑膠歌詞（${HOTKEY}）`);
    btn.title = `黑膠歌詞（${HOTKEY}）`;
    btn.innerHTML = '<span aria-hidden="true" style="display:flex">' + ICON + "</span>";
    btn.removeAttribute("disabled");
    btn.removeAttribute("aria-disabled");
    btn.disabled = false;
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      bootLog("button click, open=" + open);
      toggle();
    });
    clone.appendChild(btn);
    wrap.parentElement.insertBefore(clone, wrap);
  }
  let placeTimer = 0;
  const mo = new MutationObserver(() => {
    if (placeTimer || document.getElementById(BTN_ID)) return;
    placeTimer = setTimeout(() => {
      placeTimer = 0;
      placeButton();
    }, 400);
  });
  mo.observe(document.body, { childList: true, subtree: true });
  placeButton();

  window.__vinylLyrics = {
    show,
    hide,
    toggle,
    settings: () => settings,
    destroy() {
      hide();
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("fullscreenchange", onFs);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("message", onYTMessage);
      try { eqUnsub && eqUnsub(); } catch (e) {}
      clearInterval(sndPoll);
      try {
        Spicetify.Player.removeEventListener("songchange", onSong);
        Spicetify.Player.removeEventListener("onplaypause", onPlayPause);
      } catch (e) {}
      mo.disconnect();
      document.getElementById(BTN_ID)?.parentElement?.remove();
      root.remove();
      style.remove();
    },
  };
  sessionStorage.removeItem("vl-reloaded");
  bootLog("ready, button " + (document.getElementById(BTN_ID) ? "placed" : "waiting for player bar"));
  console.log("[Vinyl Lyrics] ready");
})();
