"use strict";
/* HCN news ticker: headlines from hcnradio.com scrolling under the top bar.
   Clicking opens HCN's news page in the default browser. */
const NewsBar = (() => {
  let el, timer, data = null, on = false;
  const HCN_NEWS = "https://www.hcnradio.com/news";
  function mount(){
    if (el) return el;
    el = document.createElement("div");
    el.id = "newsbar"; el.className = "newsbar";
    el.title = "HCN News: click to read on hcnradio.com";
    el.addEventListener("click", () => App.openExternal(data?.link || HCN_NEWS));
    document.querySelector(".topbar").after(el);
    return el;
  }
  function draw(){
    if (!el) return;
    if (!data?.items?.length){ el.innerHTML = `<span class="nb-tag">HCN</span><span class="nb-msg">${data?.error ? "News wire offline" : "Connecting to the HCN news wire…"}</span>`; return; }
    const parts = [];
    if (data.breaking) parts.push(`<span class="nb-item nb-break"><b>Breaking</b>${esc(data.breaking)}</span>`);
    for (const s of data.items) parts.push(`<span class="nb-item">${s.category ? `<i>${esc(s.category)}</i>` : ""}${esc(s.title)}</span>`);
    const run = parts.join(`<span class="nb-dot">◆</span>`) + `<span class="nb-dot">◆</span>`;
    el.innerHTML = `<span class="nb-tag"><span class="nb-live"></span>HCN NEWS</span><div class="nb-view"><div class="nb-track">${run}${run}</div></div>`;
    requestAnimationFrame(() => { const t = el.querySelector(".nb-track"); if (t) t.style.animationDuration = Math.max(40, t.scrollWidth / 2 / 55) + "s"; });
  }
  async function load(){
    if (!App.desktop) return;
    try { const r = await App.api("/api/hcn/news"); data = r; }
    catch(e){ data = Object.assign({}, data || {}, {error: e.message}); }
    draw();
  }
  function set(enabled){
    on = !!enabled && App.desktop;
    document.body.classList.toggle("has-news", on);
    clearInterval(timer);
    if (!on){ el?.remove(); el = null; return; }
    mount(); draw(); load();
    timer = setInterval(load, 15 * 60000);
  }
  return {set, refresh: load};
})();
