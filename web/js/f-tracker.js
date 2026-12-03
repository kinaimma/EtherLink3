"use strict";
/* Item Tracker: what you own and where you keep it, for any item in the game.
   Reads and writes the shared inventory (inventory.js), so Wikelo materials show up here
   (marked "for Wikelo"), and Shipyard, Armory, Outfits and Regolith show "in stock" from it. */
(() => {
const UI = {view: "items", q: "", add: "", addOpen: false};
const T = {pick: []};
const rr = () => { if (App.cur?.id === "tracker") App.render(); };
Inv.onChange(rr);

function picker(){
  const res = UI.addOpen ? (T.pick = Inv.search(UI.add, () => { T.pick = Inv.search(UI.add); rr(); })) : [];
  return `<div class="panel trk-add"><div class="panel-title">Add an item</div>
    <div class="trk-pick"><input class="inp" id="trkAdd" placeholder="Search any item, ore or commodity…" value="${esc(UI.add)}" data-input="add" data-fkey="trk-add" autocomplete="off">
      ${UI.addOpen && UI.add.trim() ? `<div class="trk-res">${res.map(x => `<button class="trk-opt" data-trk-pick="${esc(x.name)}"><b>${esc(x.name)}</b><small>${esc(x.kind || "")}</small></button>`).join("")}
        <button class="trk-opt new" data-trk-pick="${esc(UI.add.trim())}"><b>＋ Add “${esc(UI.add.trim())}”</b><small>as typed</small></button></div>` : ""}</div>
    <p class="hint" style="margin-bottom:0">Pick an item, then where it is and how many. Add more places for the same item any time (Titanium at Nyx Gateway <i>and</i> HUR-L2).</p></div>`;
}
function viewItems(){
  const q = UI.q.trim().toLowerCase();
  const items = Inv.items().filter(n => !q || n.toLowerCase().includes(q) || Inv.stacks(n).some(x => (x.loc || "").toLowerCase().includes(q) || (x.note || "").toLowerCase().includes(q)));
  let h = UIx.head("Inventory", "Item Tracker") + picker();
  h += `<div class="panel mt"><div class="toolbar"><div class="search"><input class="inp" placeholder="Filter by item, place or note…" value="${esc(UI.q)}" data-input="q" data-fkey="trk-q"></div>
    <span class="muted mono" style="font-size:12px">${Inv.items().length} items · ${Inv.locationsUsed().length} places</span></div>`;
  h += items.length ? `<div class="trk-list">${items.map(n => `<div class="trk-row"><div class="trk-name"><b>${App.matLink ? App.matLink(n) : esc(n)}</b><small>${fmt(Inv.total(n))} total</small></div>
      ${Inv.stacksUI(n, {all: true})}<button class="x-btn" data-trk-del="${esc(n)}" title="Stop tracking this item">✕</button></div>`).join("")}</div>`
    : `<div class="empty" style="padding:30px">${q ? "Nothing matches." : "Nothing tracked yet. Search for an item above to add it."}</div>`;
  return h + `</div>`;
}
function viewPlaces(){
  const g = Inv.byLocation(), keys = Object.keys(g).sort((a, b) => (a.startsWith("—") - b.startsWith("—")) || a.localeCompare(b));
  let h = UIx.head("Inventory", "By Location");
  if (!keys.length) return h + UIx.empty("◈", "Nothing stored yet", "Items you add in Item Tracker or Wikelo show up here, grouped by where they're kept.");
  return h + `<div class="lgrid">${keys.map(loc => `<div class="panel lcard"><h4>${esc(loc)}</h4><ul>${g[loc].sort((a, b) => a[0].localeCompare(b[0])).map(([k, x]) =>
    `<li><span>${App.matLink ? App.matLink(k) : esc(k)}${x.for ? ` <i class="inv-for">for ${esc({wikelo: "Wikelo"}[x.for] || x.for)}</i>` : ""}</span><span>${fmt(+x.qty || 0)}</span></li>`).join("")}</ul></div>`).join("")}</div>`;
}
function onClick(e){
  const t = e.target;
  const pk = t.closest("[data-trk-pick]");
  if (pk){ const name = pk.dataset.trkPick; UI.add = ""; UI.addOpen = false; App.render();
    setTimeout(() => fakeAdd(name), 0); return; }
  const dl = t.closest("[data-trk-del]");
  if (dl){ const n = dl.dataset.trkDel, w = Inv.stacks(n).some(x => x.for);
    App.modal("Stop tracking " + n + "?", `<p>This removes every place you logged for it${w ? ", including what's set aside for Wikelo" : ""}.</p>`, [{label: "Cancel", cls: "ghost"}, {label: "Remove", cls: "warn", onClick: () => { for (const x of Inv.stacks(n).slice()) Inv.remove(n, x.id); App.render(); }}]); }
  if (!t.closest(".trk-pick") && UI.addOpen){ UI.addOpen = false; App.render(); }
}
/* a brand-new item has no row yet: open the add dialog through a temporary button */
function fakeAdd(name){ const b = document.createElement("button"); b.dataset.invAdd = name; b.dataset.invFor = ""; b.style.display = "none"; document.body.appendChild(b); b.click(); b.remove(); }
function onInput(e){
  const k = e.target.dataset.input; if (!k) return;
  UI[k] = e.target.value; if (k === "add") UI.addOpen = true; App.queueRender();
}
function onKey(e){ if (e.key === "Escape" && UI.addOpen){ UI.addOpen = false; App.render(); } if (e.key === "Enter" && e.target.id === "trkAdd" && T.pick[0]){ document.querySelector("[data-trk-pick]")?.click(); } }

App.register({
  id: "tracker", name: "Item Tracker", tagline: "What you own, where", icon: "▦", theme: "tracker", rgb: "120,200,255",
  desc: "Log any item and every place you keep it. Shared with Wikelo, Shipyard, Armory, Outfits and Regolith.",
  ui: UI,
  nav: () => [["Inventory"], ["items", "▦", "Items", Inv.items().length], ["places", "◈", "By Location", Inv.locationsUsed().length]],
  render: () => (UI.view === "places" ? viewPlaces : viewItems)(),
  after: () => Inv.loadLocations(),
  onClick, onInput, onKey,
  focusSearch: () => { UI.view = "items"; App.render(); setTimeout(() => document.getElementById("trkAdd")?.focus(), 0); },
  badge: () => Inv.items().length ? Inv.items().length + " items" : "",
  sideFoot: () => `SHARED INVENTORY<br>WIKELO · SHIPYARD · ARMORY · REGOLITH`,
});
})();
