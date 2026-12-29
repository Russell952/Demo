/**
 * Player page HTML: an rrweb Replayer in a 1920x1080 stage with caption,
 * click highlight, and title card overlays. The renderer seeks frame by frame
 * with window.__frame(frame) and screenshots the page.
 */
export const PLAYER_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: 1920px; height: 1080px; overflow: hidden; background: #0b1020; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
  #root { position: relative; width: 1920px; height: 1080px; overflow: hidden; background: #0b1020; }
  #player { position: absolute; left: 0; top: 0; width: 1920px; height: 1080px; overflow: hidden; background: #111827; }
  .replayer-wrapper { position: absolute !important; transform-origin: 0 0 !important; left: 0; top: 0; }
  .replayer-controls { display: none !important; }
  #titleCard { position: absolute; inset: 0; display: none; flex-direction: column; justify-content: center; align-items: center; text-align: center; color: #ffffff; background: linear-gradient(135deg, #0f172a 0%, #1e3a8a 55%, #0ea5e9 100%); padding: 90px; box-sizing: border-box; }
  #titleCard h1 { font-size: 62px; font-weight: 700; margin: 0 0 26px; line-height: 1.18; max-width: 1560px; }
  #titleCard p { font-size: 32px; margin: 0; opacity: 0.9; max-width: 1360px; line-height: 1.4; }
  #titleCard .url { font-size: 26px; margin-top: 34px; opacity: 0.72; }
  #caption { position: absolute; left: 50%; bottom: 48px; transform: translateX(-50%); display: none; max-width: 1560px; padding: 20px 40px; border-radius: 18px; background: rgba(8, 13, 28, 0.84); color: #ffffff; font-size: 38px; font-weight: 600; line-height: 1.25; text-align: center; box-shadow: 0 12px 34px rgba(0, 0, 0, 0.38); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #caption .n { display: inline-block; min-width: 46px; height: 46px; line-height: 46px; border-radius: 50%; background: #38bdf8; color: #04121f; font-size: 26px; font-weight: 700; margin-right: 18px; vertical-align: middle; padding: 0 4px; box-sizing: border-box; }
  #caption .t { vertical-align: middle; }
  #click { position: absolute; display: none; width: 68px; height: 68px; margin-left: -34px; margin-top: -34px; border-radius: 50%; background: rgba(56, 189, 248, 0.36); border: 4px solid rgba(255, 255, 255, 0.92); box-shadow: 0 0 0 12px rgba(56, 189, 248, 0.22); pointer-events: none; box-sizing: border-box; }
</style>
</head>
<body>
<div id="root">
  <div id="player"></div>
  <div id="click"></div>
  <div id="caption"><span class="n"></span><span class="t"></span></div>
  <div id="titleCard"><h1></h1><p></p><div class="url"></div></div>
</div>
<script>
(function () {
  var titleEl, capEl, clickEl, playerEl, capN, capT;
  window.__initPlayer = function (events, timeline, title) {
    titleEl = document.getElementById("titleCard");
    capEl = document.getElementById("caption");
    clickEl = document.getElementById("click");
    playerEl = document.getElementById("player");
    capN = capEl.querySelector(".n");
    capT = capEl.querySelector(".t");
    titleEl.querySelector("h1").textContent = title.title || "";
    titleEl.querySelector("p").textContent = title.subtitle || "";
    titleEl.querySelector(".url").textContent = title.url || "";
    window.__replayer = new rrweb.Replayer(events, {
      root: playerEl,
      speed: 1,
      skipInactive: false,
      showDebug: false,
      showWarning: false,
      mouseTail: false,
      triggerFocus: false,
      UNSAFE_replayCanvas: false
    });
    window.__replayer.pause(0);
    window.__timeline = timeline;
    var tw = timeline.recWidth, th = timeline.recHeight;
    var scale = Math.min(1920 / tw, 1080 / th);
    var w = Math.round(tw * scale), h = Math.round(th * scale);
    var left = Math.round((1920 - w) / 2), top = Math.round((1080 - h) / 2);
    var wrapper = document.querySelector(".replayer-wrapper");
    if (wrapper) {
      wrapper.style.position = "absolute";
      wrapper.style.transformOrigin = "0 0";
      wrapper.style.left = left + "px";
      wrapper.style.top = top + "px";
      wrapper.style.transform = "scale(" + scale + ")";
    }
    window.__fitInfo = { scale: scale, left: left, top: top, width: w, height: h };
    return true;
  };
  window.__frame = function (f) {
    if (f.title) {
      titleEl.style.display = "flex";
      playerEl.style.visibility = "hidden";
      capEl.style.display = "none";
      clickEl.style.display = "none";
      return new Promise(function (resolve) { requestAnimationFrame(function () { requestAnimationFrame(resolve); }); });
    }
    titleEl.style.display = "none";
    playerEl.style.visibility = "visible";
    if (typeof f.recMs === "number" && window.__replayer) {
      try { window.__replayer.pause(f.recMs); } catch (e) {}
    }
    if (f.caption) {
      capEl.style.display = "block";
      capN.textContent = f.stepNumber ? String(f.stepNumber) : "";
      capT.textContent = f.caption;
    } else {
      capEl.style.display = "none";
    }
    if (f.click) {
      var fit = window.__fitInfo || { scale: 1, left: 0, top: 0 };
      clickEl.style.display = "block";
      clickEl.style.left = (fit.left + f.click.x * fit.scale) + "px";
      clickEl.style.top = (fit.top + f.click.y * fit.scale) + "px";
    } else {
      clickEl.style.display = "none";
    }
    return new Promise(function (resolve) {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () { setTimeout(resolve, 8); });
      });
    });
  };
})();
</script>
</body>
</html>`;
