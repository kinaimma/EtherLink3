"use strict";
/* Polish layer for every module (2026-12-03): the Deck's effects on the normal app pages.
   - Numbers that change between two renders of the same view light up, like the Deck's tiles.
   - Opening a module or a view: the page title types in, then panels, cards and table rows draw in one after another.
   - After the start-up animation the app powers on: top bar, menu and page in sequence.
   - Ship cards carry their maker's HUD colour (the game's BuildingBlocks HUD palette, see boot.js).
   Everything follows Settings › Terminal effects (Term.on()) and prefers-reduced-motion. */
const FX = (() => {
  const CARDS = ".page-head,.panel,.stats>*,.prow,.mk-card,.station,.ore,.mw-card,.sy-card,.feat,.tl-card,.mat-row,.ar-row,.mlist>*,.chips,.tbl tbody tr";
  const MAX_IN = 48;
  let pending = false, prev = null, prevKey = "", prevWords = "";
  const on = () => (typeof Term === "undefined" || Term.on());

  /* every element whose own text holds a number, keyed by its place in the page */
  function numbers(root){
    const out = new Map(); let n = 0;
    const walk = (el, path) => {
      if (n > 3000) return;
      let own = "";
      for (const c of el.childNodes) if (c.nodeType === 3) own += c.nodeValue;
      own = own.trim();
      if (own && own.length < 40 && /\d/.test(own)){ out.set(path, [el, own]); n++; }
      const kids = el.children;
      for (let i = 0; i < kids.length; i++){
        const k = kids[i], t = k.tagName;
        if (t === "svg" || t === "SVG" || t === "INPUT" || t === "SELECT" || t === "TEXTAREA" || t === "CANVAS" || t === "IMG") continue;
        walk(k, path + "/" + i);
      }
    };
    walk(root, ""); return out;
  }
  function light(main){
    const f = App.cur, key = f ? f.id + "|" + (App.viewKey?.() ?? "") : "";
    const cur = numbers(main);
    // live data, not a new list: same view and the same words, only the numbers moved
    const words = main.textContent.replace(/[\d.,:%+\-−]+/g, "").replace(/\s+/g, " ");
    const same = words === prevWords; prevWords = words;
    if (key === prevKey && prev && same && on()){
      const hit = [];
      for (const [p, [el, t]] of cur){ const o = prev.get(p); if (o && o[1] !== t) hit.push(el); }
      if (hit.length && hit.length <= 80) for (const el of hit){
        el.classList.remove("fx-lit"); void el.offsetWidth; el.classList.add("fx-lit");
        setTimeout(() => el.classList.remove("fx-lit"), 900);
      }
    }
    prev = cur; prevKey = key;
  }
  /* draw-in: only what's on screen (plus a little below), one after another */
  function drawIn(root){
    if (!on()) return;
    const h = innerHeight + 120; let i = 0;
    for (const el of root.querySelectorAll(CARDS)){
      if (i >= MAX_IN) break;
      const r = el.getBoundingClientRect(); if (r.bottom < 0 || r.top > h || !r.height) continue;
      if (el.matches(".panel") && el.parentElement?.closest(".panel.fx-in")) continue;   // a panel inside a panel draws in with it
      el.style.setProperty("--fx-i", i++); el.classList.add("fx-in");
    }
    const h1 = root.querySelector(".page-head h1"); if (h1) h1.classList.add("fx-type");
    clearTimeout(drawIn._t);
    drawIn._t = setTimeout(() => { for (const el of root.querySelectorAll(".fx-in,.fx-type")){ el.classList.remove("fx-in", "fx-type"); el.style.removeProperty("--fx-i"); } }, 1000 + i * 32 + 600);
  }

  function hook(){
    if (typeof App === "undefined" || App._fxHooked) return; App._fxHooked = true;
    const render = App.render;
    App.render = function(soft){
      const r = render.apply(this, arguments);
      const main = this.main; if (!main) return r;
      try {
        light(main);
        if (pending){ pending = false; drawIn(main); }
      } catch(e){ console.error("fx", e); }
      return r;
    };
    if (typeof Term !== "undefined"){
      const enter = Term.enter.bind(Term);
      Term.enter = function(){ pending = true; prev = null; return enter(); };
    }
  }
  hook();

  // the app powering on after the start-up animation
  addEventListener("el-booted", () => {
    if (!on()) return;
    document.body.classList.add("fx-boot");
    const run = () => { if (App.main) drawIn(App.main); };
    setTimeout(run, 120);
    setTimeout(() => document.body.classList.remove("fx-boot"), 1800);
  });

  /* maker colour for a ship: from the game class (ANVL_Arrow) or the maker's name */
  function makerColor(clsOrName){
    if (typeof Boot === "undefined" || !clsOrName) return "";
    const s = String(clsOrName), code = (s.match(/^([A-Z]{3,4})_/) || [])[1];
    const m = Boot.MAKERS.find(x => code ? (x.ships || "").split(" ").includes(code) : s.toLowerCase().startsWith(x.name.toLowerCase().split(" ")[0]));
    return m && m.pal ? "#" + m.pal.split(" ")[0] : "";
  }
  return {drawIn, makerColor};
})();
