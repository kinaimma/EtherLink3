"use strict";
/* Item database (2026-12-25): one place every app reads game stats from, built by the desktop app from the player's own
   game files during the game-data pass (internal/live/components.go, weaponstats.go; /api/gamedata?name=…), cached per
   game build. The Wiki stays the fallback for what the game files don't hold (prices, descriptions) and for the web
   build. Pieces:
     ItemDB.part(cls)    ship parts: power, coolant, signatures, power steps, aim assist, shields, armor, ammo counts
     ItemDB.weapon(cls)  ship guns and FPS weapons: damage by type, fire modes, alpha, DPS, range, speed, magazine
     ItemDB.armor(cls)   armor and clothing: damage multipliers, temperature, radiation, EM/IR, G tolerance, storage, mass
                         (internal/live/armor.go)
     ItemDB.mining(cls)  mining heads, modules and gadgets: power, resistance, instability, window, inert, slots, range
                         (the "items" of Regolith's set, internal/live/mining.go)
   Keys are game class names (any case). A piece loads the first time it's asked for; ItemDB.onLoad(fn) runs when one
   arrives, so a page can redraw or re-work its list. */
window.ItemDB = (() => {
  const SETS = {parts: "shipparts", weapons: "weaponstats", armor: "armorstats", mining: "mining"};
  const D = {}, asked = {}, subs = [];
  async function load(key){
    if (asked[key] || typeof App === "undefined" || !App.desktop) return;   // App is a script-level const (core.js), not window.App
    asked[key] = true;
    try {
      let doc = await App.api("/api/gamedata?name=" + SETS[key]);
      for (let i = 0; doc?.building && i < 40; i++){ await new Promise(r => setTimeout(r, 5000)); doc = await App.api("/api/gamedata?name=" + SETS[key]); }
      if (doc?.items){ D[key] = doc.items; for (const fn of subs) try { fn(key); } catch(e){} App.queueRender?.(); }
    } catch(e){}
  }
  const get = key => { if (!D[key]) load(key); return D[key] || null; };
  /* An item's key game numbers as [label, value] pairs, the same for every app that shows a stats strip (Item Finder;
     12-25). Looks in every piece; null when the game files have nothing for that class name. */
  const n0 = v => typeof fmtNum === "function" ? fmtNum(v) : String(v);
  const n1 = v => typeof fmtNum === "function" ? fmtNum(Math.round(v * 10) / 10, v % 1 ? 1 : 0) : String(v);
  const sgn = v => v == null || !v ? "" : (v > 0 ? "+" : "−") + n1(Math.abs(v)) + "%";
  const scu = v => v >= 1 ? n1(v) + " SCU" : v > 0 ? n0(Math.round(v * 1e6)) + " µSCU" : "";
  const cap = s => String(s || "").replace(/^./, c => c.toUpperCase());
  function stats(cls){
    if (!cls) return null;
    const k = String(cls).toLowerCase(), D2 = key => get(key)?.[k];
    let r = [];
    const w = D2("weapons"), a = D2("armor"), mn = D2("mining"), p = D2("parts");
    if (mn){
      const head = mn.type === "WeaponMining";
      r = head ? [["Power", n0(mn.power)], ["Resistance", sgn(mn.resistance)], ["Instability", sgn(mn.instability)], ["Window", sgn(mn.window)], ["Inert", sgn(mn.filter ? -mn.filter : 0)],
          ["Module slots", mn.slots ? n0(mn.slots) : ""], ["Range", mn.fullRange ? n0(mn.fullRange) + " m" : ""]]
        : [["Power", sgn(mn.power)], ["Resistance", sgn(mn.resistance)], ["Instability", sgn(mn.instability)], ["Window", sgn(mn.window)], ["Uses", mn.activation && mn.activation !== "ActivateOnAttach" && mn.charges > 0 ? n0(mn.charges) : ""],
          ["Lasts", mn.lifetime ? n0(mn.lifetime) + " s" : ""]];
    } else if (w){
      const md = w.modes?.[0] || {}, top = Object.entries(w.dmg || {}).sort((x, y) => y[1] - x[1])[0];
      r = [["Damage", cap(top?.[0])], ["Alpha", w.alpha ? n1(w.alpha) : ""], ["DPS", w.dps ? n0(Math.round(w.dps)) : ""], ["Fire rate", md.rpm ? n0(md.rpm) + " rpm" : ""],
        ["Magazine", w.mag ? n0(w.mag) : ""], ["Range", w.range ? n0(Math.round(w.range)) + " m" : ""]];
    } else if (a){
      const dr = a.dr?.physical;
      r = [["Damage reduction", dr != null && dr < 1 ? Math.round((1 - dr) * 100) + "%" : ""], ["Temperature", a.tmin != null ? `${n0(a.tmin)} … ${n0(a.tmax)} °C` : ""],
        ["Radiation", a.rad ? n0(a.rad) + " REM" : ""], ["Storage", scu(a.scu || 0)], ["Mass", a.mass ? n1(a.mass) + " kg" : ""], ["EM", a.em ? n0(a.em) : ""]];
    } else if (p){
      const sh = p.x?.shield, qd = p.x?.qd?.params;
      r = [["Output", p.gen ? n0(p.gen) + " power" : ""], ["Coolant", p.cool ? n0(p.cool) : ""], ["Shield HP", sh?.MaxShieldHealth ? n0(Math.round(sh.MaxShieldHealth)) : ""],
        ["Regen", sh?.MaxShieldRegen ? n0(Math.round(sh.MaxShieldRegen)) + "/s" : ""], ["Speed", qd?.driveSpeed ? n0(Math.round(qd.driveSpeed / 1e6)) + " Mm/s" : ""],
        ["Spool", qd?.spoolUpTime ? n1(qd.spoolUpTime) + " s" : ""], ["Power use", p.pw ? n0(p.pw) + " pips" : ""], ["EM", p.em ? n0(p.em) : ""], ["IR", p.ir ? n0(p.ir) : ""], ["Health", p.hp ? n0(p.hp) : ""]];
    } else return null;
    r = r.filter(x => x[1]);
    return r.length ? r : null;
  }
  return {
    parts: () => get("parts"),
    weapons: () => get("weapons"),
    part: cls => cls ? get("parts")?.[String(cls).toLowerCase()] || null : null,
    weapon: cls => cls ? get("weapons")?.[String(cls).toLowerCase()] || null : null,
    armors: () => get("armor"),
    armor: cls => cls ? get("armor")?.[String(cls).toLowerCase()] || null : null,
    minings: () => get("mining"),
    mining: cls => cls ? get("mining")?.[String(cls).toLowerCase()] || null : null,
    stats: cls => stats(cls),
    onLoad: fn => subs.push(fn),
    has: key => !!D[key],
  };
})();
