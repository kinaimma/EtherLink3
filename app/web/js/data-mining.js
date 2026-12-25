"use strict";
/* =====================================================================
   Mining data, compiled 2026-11-22 from SCMiner for 4.10.3 (scminer.rocks:
   where-to-mine, ore-by-location, signature scanner, mining heads, gadgets,
   rock crackability). Checked 2026-12-24 against SCMiner's 5.0 site: the 53
   locations are unchanged, and Nyx I is new.
   Location format: [system, name, type, gravityG, hazard, laser, roc, fps]
   where each ore list is "Ore:% Ore:% …" exactly as SCMiner lists it.
   Optional extras: env, gear, then ground: [method, biomes, ground type, density, ores],
   for planets SCMiner lists by ground type (Nyx I). Their flat lists hold each
   ore's best share on any one ground. Gravity null = not confirmed yet.
   ===================================================================== */
const MN_VERSION = "5.0";
const MN_DATE = "2026-12-24";
const MN_LOCATIONS_RAW = [
 ["Stanton","Aaron Halo","Belt",0,"Vacuum Belt","Beryl:18 Agricium:14 Aslarite:14 Titanium:14 Ice:10 Aluminium:10 Copper:10 Corundum:10 Hephaestanite:10 Iron:10 Silicon:10 Tin:10 Quantainium:2","",""],
 ["Stanton","Aberdeen","Moon",0.38,"Extreme Heat","Aluminium:30 Corundum:30 Agricium:29 Aslarite:29 Titanium:29 Ouratite:10 Beryl:2 Quantainium:2","Feynmaline:64 Glacosite:32 Beradom:4","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Akiro Cluster","Belt",0,"Vacuum Belt","Torite:29 Copper:15 Hephaestanite:15 Ice:15 Silicon:15 Tin:15 Iron:15 Laranite:10 Riccite:10 Stileron:2 Taranite:2","",""],
 ["Stanton","ARC-L1","Belt",0,"Vacuum Belt","Tungsten:20 Taranite:13 Corundum:12 Aluminium:12 Hephaestanite:12","",""],
 ["Stanton","ARC-L2","Belt",0,"Vacuum Belt","Tungsten:20 Taranite:13 Corundum:12 Aluminium:12 Hephaestanite:12","",""],
 ["Stanton","ARC-L3","Belt",0,"Vacuum Belt","Agricium:9 Beryl:6 Iron:6 Copper:6 Ice:6","",""],
 ["Stanton","ARC-L4","Belt",0,"Vacuum Belt","Tungsten:20 Taranite:13 Corundum:12 Aluminium:12 Hephaestanite:12","",""],
 ["Stanton","ARC-L5","Belt",0,"Vacuum Belt","Aslarite:16 Gold:10 Iron:10 Copper:10 Ice:10","",""],
 ["Stanton","Arial","Moon",0.32,"Extreme Heat","Aluminium:22 Copper:22 Corundum:22 Hephaestanite:22 Quartz:22 Silicon:22 Tin:22 Agricium:10 Ouratite:10 Beryl:2 Quantainium:2","Feynmaline:52 Glacosite:32 Beradom:16","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Nyx","Breaker Stations Interior","Moon",0.35,"","","","Aphorite:75 Sadaryx:25"],
 ["Nyx","Breaker Stations Large Geode","Moon",0.35,"","Savrilium:100 Torite:100","",""],
 ["Stanton","Calliope","Moon",0.35,"Extreme Cold","Iron:33 Hephaestanite:33 Ice:33 Quartz:33 Silicon:33 Beryl:2 Quantainium:2","Glacosite:84 Beradom:12 Feynmaline:4","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Stanton","Cellin","Moon",0.34,"Volcanic","Agricium:29 Aslarite:29 Titanium:29 Hephaestanite:26 Silicon:26 Quartz:26 Taranite:18 Beryl:2 Quantainium:2","Beradom:56 Glacosite:32 Feynmaline:12","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Stanton","Clio","Moon",0.35,"Extreme Cold","Copper:40 Ice:40 Tin:40 Taranite:18 Beryl:2 Quantainium:2","Glacosite:68 Beradom:20 Feynmaline:12","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Stanton","CRU-L1","Belt",0,"Vacuum Belt","Titanium:15 Bexalite:10 Iron:9 Copper:9 Ice:9","",""],
 ["Stanton","CRU-L2","Belt",0,"Vacuum Belt","Titanium:15 Bexalite:10 Iron:9 Copper:9 Ice:9","",""],
 ["Stanton","CRU-L3","Belt",0,"Vacuum Belt","Torite:11 Aluminium:9 Corundum:9 Hephaestanite:9","",""],
 ["Stanton","CRU-L4","Belt",0,"Vacuum Belt","Aslarite:16 Gold:10 Iron:10 Copper:10 Ice:10","",""],
 ["Stanton","CRU-L5","Belt",0,"Vacuum Belt","Agricium:9 Beryl:6 Iron:6 Copper:6 Ice:6","",""],
 ["Stanton","Daymar","Moon",0.35,"Dense Atmosphere","Hephaestanite:35 Silicon:35 Quartz:35 Agricium:29 Aslarite:29 Titanium:29 Beryl:2 Quantainium:2","Beradom:48 Feynmaline:40 Glacosite:12","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Stanton","Euterpe","Moon",0.34,"Extreme Cold","Copper:40 Ice:40 Tin:40 Taranite:18 Beryl:2 Quantainium:2","Glacosite:88 Beradom:12 Feynmaline:0","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Nyx","Glaciem Ring","Belt",0,"Vacuum Belt","Torite:29 Ice:21 Iron:21 Bexalite:18 Borase:18 Gold:18 Lindinium:10 Tungsten:10 Savrilium:2","",""],
 ["Stanton","Hathor Caves","Moon",0.35,"","Carinite:100","","Aphorite:30 Jaclium:19 Dolivine:18 Saldynium:16 Hadanite:3 Janalite:1"],
 ["Stanton","HUR-L1","Belt",0,"Vacuum Belt","Laranite:13 Borase:8 Aluminium:8 Corundum:8 Hephaestanite:8","",""],
 ["Stanton","HUR-L2","Belt",0,"Vacuum Belt","Tungsten:20 Taranite:13 Corundum:12 Aluminium:12 Hephaestanite:12","",""],
 ["Stanton","HUR-L3","Belt",0,"Vacuum Belt","Titanium:15 Bexalite:10 Iron:9 Copper:9 Ice:9","",""],
 ["Stanton","HUR-L4","Belt",0,"Vacuum Belt","Laranite:13 Borase:8 Aluminium:8 Corundum:8 Hephaestanite:8","",""],
 ["Stanton","HUR-L5","Belt",0,"Vacuum Belt","Torite:11 Aluminium:9 Corundum:9 Hephaestanite:9","",""],
 ["Stanton","Hurston","Planet",1.00,"Toxic Atmosphere","Aluminium:44 Copper:44 Corundum:44 Tin:44 Agricium:10 Ouratite:10 Beryl:2 Quantainium:2","Beradom:64 Glacosite:32 Feynmaline:4","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Stanton","Ita","Moon",0.35,"Vacuum Belt","Copper:35 Tin:35 Aluminium:35 Corundum:35 Agricium:29 Aslarite:29 Titanium:29 Beryl:2 Quantainium:2","Glacosite:69 Feynmaline:27 Beradom:4","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Nyx","Keeger Belt","Belt",0,"Vacuum Belt","Torite:29 Aluminium:21 Corundum:21 Ice:21 Bexalite:18 Borase:18 Gold:18 Lindinium:10 Tungsten:10 Savrilium:2","",""],
 ["Nyx","Nyx I","Planet",null,"","Tin:83.6 Copper:50.7 Aluminium:49.3 Quartz:49 Hephaestanite:44 Agricium:33.7 Laranite:33.7 Titanium:32.6 Gold:26.6 Bexalite:24.4 Torite:23.1 Savrilium:16.4 Aslarite:100 Beryl:100","Feynmaline:50 Glacosite:50","Dolivine:100 Sadaryx:100 Aphorite:100","","",[
   ["Ship","Desert, Beach","Arid ground","dense","Copper:50.7 Aluminium:49.3"],
   ["Ship","Mountains","Granite I","dense","Hephaestanite:44 Torite:23.1 Gold:17.2 Bexalite:15.8"],
   ["Ship","Prairie","Semi-Arid ground","dense","Agricium:33.7 Laranite:33.7 Titanium:32.6"],
   ["Ship","Mountains, Alpine","Granite II","medium","Quartz:49 Gold:26.6 Bexalite:24.4"],
   ["Ship","Forest, Swamp","Balanced ground","sparse","Tin:83.6 Savrilium:16.4"],
   ["Ship","Alpine","Limestone","sparse","Aslarite:100"],
   ["Ship","Anywhere","Loose rock","sparse","Beryl:100"],
   ["ROC","Anywhere","Loose rock","dense","Feynmaline:50 Glacosite:50"],
   ["FPS","Grass","Tall or short grass","","Dolivine:100"],
   ["FPS","Pond edges","Stagnant water","","Sadaryx:100"],
   ["FPS","Anywhere","Loose rock","medium","Aphorite:100"]]],
 ["Stanton","Lyria","Moon",0.34,"Extreme Cold","Copper:35 Iron:35 Tin:35 Laranite:28 Tungsten:28 Beryl:2 Quantainium:2","Beradom:48 Glacosite:48 Feynmaline:4","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Stanton","Magda","Moon",0.32,"Low Gravity","Aluminium:35 Corundum:35 Iron:35 Agricium:14 Aslarite:14 Titanium:14 Beryl:2 Quantainium:2","Glacosite:59 Feynmaline:37 Beradom:4","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Stanton","MIC-L1","Belt",0,"Vacuum Belt","Torite:11 Aluminium:9 Corundum:9 Hephaestanite:9","",""],
 ["Stanton","MIC-L2","Belt",0,"Vacuum Belt","Torite:11 Aluminium:9 Corundum:9 Hephaestanite:9","",""],
 ["Stanton","MIC-L3","Belt",0,"Vacuum Belt","Aslarite:16 Gold:10 Iron:10 Copper:10 Ice:10","",""],
 ["Stanton","MIC-L4","Belt",0,"Vacuum Belt","Agricium:9 Beryl:6 Iron:6 Copper:6 Ice:6","",""],
 ["Stanton","MIC-L5","Belt",0,"Vacuum Belt","Torite:11 Aluminium:9 Corundum:9 Hephaestanite:9","",""],
 ["Stanton","microTech","Planet",1.00,"Extreme Cold","Hephaestanite:33 Ice:33 Quartz:33 Silicon:33 Iron:33 Beryl:2 Quantainium:2","Glacosite:68 Beradom:28 Feynmaline:4","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Pyro","Pyro I","Planet",0.85,"Extreme Heat","Iron:33 Copper:33 Tin:33 Stileron:2 Taranite:2","Beradom:100","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Pyro II (Monox)","Planet",0.90,"Toxic Atmosphere","Hephaestanite:33 Quartz:33 Silicon:33 Copper:33 Iron:33 Tin:33 Stileron:2 Taranite:2","Glacosite:100","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Pyro III (Bloom)","Planet",0.95,"Volcanic","Hephaestanite:35 Iron:35 Quartz:35 Silicon:35 Bexalite:18 Borase:18 Gold:18 Laranite:10 Riccite:10 Stileron:2 Taranite:2","Beradom:100","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Pyro","Pyro IV","Planet",0.70,"Low Gravity","Laranite:29 Tungsten:29 Copper:26 Iron:26 Tin:26 Bexalite:18 Borase:18 Gold:18 Stileron:2 Taranite:2","Feynmaline:100","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Pyro V-a (Ignis)","Moon",0.35,"Extreme Heat","Copper:36 Hephaestanite:36 Silicon:36 Tin:36 Bexalite:18 Borase:18 Gold:18 Laranite:10 Riccite:10","Feynmaline:100","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Pyro V-b (Vatra)","Moon",0.34,"Volcanic","Hephaestanite:36 Iron:36 Silicon:36 Bexalite:18 Borase:18 Gold:18 Laranite:10 Riccite:10","Beradom:50 Glacosite:50","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Pyro V-c (Adir)","Moon",0.32,"Extreme Heat","Iron:44 Laranite:29 Tungsten:29 Bexalite:18 Borase:18 Gold:18 Riccite:10","Glacosite:100","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Pyro V-d (Fairo)","Moon",0.33,"Volcanic","Laranite:29 Tungsten:29 Hephaestanite:27 Silicon:27 Iron:27 Bexalite:9 Borase:9 Gold:9","Beradom:100","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Pyro V-e (Fuego)","Moon",0.35,"Toxic Atmosphere","Agricium:29 Aslarite:29 Titanium:29 Iron:27 Hephaestanite:27 Quartz:27 Silicon:27 Bexalite:9 Borase:9 Gold:9","Feynmaline:100","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Pyro","Pyro V-f (Vuur)","Moon",0.33,"Volcanic","Hephaestanite:27 Iron:27 Quartz:27 Silicon:27 Bexalite:18 Borase:18 Gold:18 Agricium:14 Aslarite:14 Titanium:14","Glacosite:100","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Pyro","Pyro VI (Terminus)","Planet",0.80,"Extreme Cold","Copper:21 Ice:21 Tin:21 Bexalite:18 Borase:18 Gold:18 Agricium:14 Aslarite:14 Titanium:14 Laranite:10 Riccite:10 Stileron:2 Taranite:2","Feynmaline:100","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Stanton","Wala","Moon",0.31,"Low Gravity","Laranite:29 Tungsten:29 Copper:26 Tin:26 Iron:26 Beryl:18 Quantainium:2","Beradom:56 Glacosite:40 Feynmaline:4","Aphorite:61 Dolivine:37 Janalite:2"],
 ["Stanton","Yela","Moon",0.35,"Extreme Cold","Agricium:29 Aslarite:29 Titanium:29 Hephaestanite:26 Silicon:26 Quartz:26 Taranite:18 Beryl:2 Quantainium:2","Glacosite:68 Beradom:24 Feynmaline:8","Aphorite:59 Dolivine:35 Hadanite:6"],
 ["Stanton","Yela Asteroid Belt","Belt",0,"Vacuum Belt","Agricium:29 Aslarite:29 Titanium:29 Copper:21 Ice:21 Iron:21 Tin:21 Ouratite:10","",""],
];
/* Ship-minable ores: [name, aUEC/SCU (0 = not listed), radar signature per rock, recommended head, recommended gadget] */
const MN_ORES_RAW = [
 ["Quantainium",200000,3170,"Lancet MH1 / MH2","BoreMax"],
 ["Stileron",140000,3185,"Lancet MH1 / MH2","BoreMax"],
 ["Riccite",66000,3385,"Lancet MH1 / MH2","BoreMax"],
 ["Gold",32000,3585,"Lancet MH1 / MH2","BoreMax"],
 ["Borase",25000,3570,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Lindinium",24000,3400,"Helix (high wattage) or Klein-S1","Sabir"],
 ["Taranite",22000,3555,"Lancet MH1 / MH2","BoreMax"],
 ["Bexalite",18000,3600,"Lancet MH1 / MH2","BoreMax"],
 ["Agricium",11000,3885,"Helix (high wattage) or Klein-S1","Sabir"],
 ["Tungsten",10000,3870,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Laranite",9100,3825,"Helix (high wattage) or Klein-S1","Sabir"],
 ["Titanium",8300,3855,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Torite",7900,3900,"Lancet MH1 / MH2","BoreMax"],
 ["Ice",5100,4300,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Beryl",4700,3540,"Helix (high wattage) or Klein-S1","Sabir"],
 ["Hephaestanite",4000,4180,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Tin",4000,4195,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Aluminium",3800,4285,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Copper",3700,4240,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Corundum",3700,4225,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Iron",3400,4270,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Silicon",2200,4255,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Quartz",1700,4210,"Helix (power) or Lancet MH1 (stability)","Sabir or BoreMax"],
 ["Savrilium",0,3200,"Lancet MH1 / MH2","BoreMax"],
 ["Ouratite",0,3370,"Lancet MH1 / MH2","BoreMax"],
 ["Aslarite",0,3840,"Lancet MH1 / MH2","BoreMax"],
 ["Carinite",0,0,"Helix (high wattage) or Klein-S1","Sabir"],
];
/* Mining heads: [name, maker, size, maxPowerW, resistance%, greenZone%, moduleSlots, soloCrackKg, price] */
const MN_HEADS_RAW = [
 ["Arbor MH1","Shubin Interstellar",1,2340,25,40,1,18000,10795],
 ["Hofstede-S1","Shubin Interstellar",1,2600,-30,60,1,20000,12113],
 ["Impact 1","Thermyte",1,2600,10,20,2,21000,54863],
 ["Klein-S1","Greycat Industrial",1,3120,-45,20,0,27000,10150],
 ["Lancet MH1","Shubin Interstellar",1,3120,0,-60,1,28000,22325],
 ["Helix 1","Kruger Interstellar",1,3900,-30,-40,2,32000,55100],
 ["Pitman","Drake Interplanetary",1,3900,25,40,2,30000,0],
 ["Arbor MH2","Shubin Interstellar",2,2900,25,40,2,26000,20378],
 ["Hofstede-S2","Shubin Interstellar",2,4060,-30,60,2,35000,21613],
 ["Impact 2","Thermyte",2,4060,10,20,3,36000,54863],
 ["Klein-S2","Greycat Industrial",2,4350,-45,20,1,46000,20150],
 ["Lancet MH2","Shubin Interstellar",2,4350,0,-60,2,48000,89300],
 ["Helix 2","Kruger Interstellar",2,4930,-30,-40,3,55000,102600],
];
/* EVA gadgets (one per rock): [name, maker, resistance%, instability%, greenZone%, clustering%, price] */
const MN_GADGETS_RAW = [
 ["BoreMax","Thermyte Concern",10,-70,0,30,12750],
 ["Okunis","Shubin Interstellar",0,0,50,-20,22088],
 ["Optimax","Greycat Industrial",-30,0,-30,60,26244],
 ["Sabir","Shubin Interstellar",-50,15,50,0,13125],
 ["Stalwart","Thermyte Concern",0,-35,-30,30,20190],
 ["Waveshift","Greycat Industrial",0,-35,100,0,18169],
];
/* Laser modules: [name, maker, kind (active|passive), power%, resistance%, instability%, greenZone%, inert%, price (0 = blueprint only)] */
const MN_MODULES_RAW = [
 ["Brandt","Musashi","active",35,16,0,0,0,2138],
 ["Clearcut","Musashi","active",15,0,0,30,0,0],
 ["Forel","Shubin","active",0,15,0,0,0,1853],
 ["Lifeline","Greycat","active",0,-15,-20,0,0,760],
 ["Optimum","Greycat","active",-15,0,-10,0,0,3000],
 ["Rime","Greycat","active",-15,-25,0,0,0,1045],
 ["Stampede","Thermyte","active",35,0,-10,0,0,1330],
 ["Surge","Thermyte","active",50,-16,10,0,0,1400],
 ["Torpid","Greycat","active",0,0,0,0,0,1853],
 ["FLTR","Greycat","passive",0,0,0,0,-8,5700],
 ["FLTR-L","Greycat","passive",0,0,0,0,-16,17100],
 ["FLTR-XL","Greycat","passive",0,0,0,0,-24,57000],
 ["Focus I","Thermyte","passive",-15,0,0,20,-3,3800],
 ["Focus II","Thermyte","passive",-10,0,0,30,-2,11400],
 ["Focus III","Thermyte","passive",-5,0,0,40,-1,40000],
 ["Rieger","Shubin","passive",15,0,0,-10,0,5700],
 ["Rieger-C2","Shubin","passive",20,0,0,-3,0,17100],
 ["Rieger-C3","Shubin","passive",25,0,0,-1,0,57000],
 ["Torrent I","Thermyte","passive",0,0,0,-3,0,4000],
 ["Torrent II","Thermyte","passive",0,0,0,-2,0,11400],
 ["Torrent III","Thermyte","passive",0,0,0,-1,0,38000],
 ["Vaux-C1","Shubin","passive",-15,0,0,0,0,1900],
 ["Vaux-C2","Shubin","passive",-10,0,0,0,0,5700],
 ["Vaux-C3","Shubin","passive",-5,0,0,0,0,20000],
 ["XTR","Greycat","passive",0,0,0,10,-2,1900],
 ["XTR-L","Greycat","passive",0,0,0,18,-4,5700],
 ["XTR-XL","Greycat","passive",0,0,0,25,-6,20000],
 ["Deluge","Musashi","passive",15,-16,0,0,0,0],
 ["Overrun","Musashi","passive",2,-25,0,0,0,0],
];
/* Ships that take mining heads: [name, laser count, head size, fixed head (or "")] */
const MN_SHIPS = [
 ["MISC Prospector",1,1,""],
 ["Drake Golem",1,1,"Pitman"],
 ["ARGO MOLE",3,2,""],
];
/* Hazard → suit guidance (from SCMiner's location notes) */
const MN_HAZARD_GEAR = {
  "Extreme Heat":"Pembroke thermal suit",
  "Extreme Cold":"Novikov suit recommended",
  "Toxic Atmosphere":"Hazard shielding",
  "Volcanic":"Heavy environment armor",
  "Low Gravity":"EVA flightsuit",
  "Vacuum Belt":"Ship cockpit / EVA flightsuit",
  "Dense Atmosphere":"Standard suit",
};
/* Loadout recommendations (derived from the 4.10.3 stats above plus
   SCMiner's per-ore advice and current community consensus). */
const MN_LOADOUTS = [
 {ship:"MISC Prospector", note:"One Size 1 head on a telescopic arm. Solo-friendly. Carry spare modules and a gadget or two in the ship's storage for odd rocks.", builds:[
   {name:"Rock breaker (default pick)", head:"Helix 1", fit:[["Helix 1","Rieger-C3","Focus III"]], mods:["Rieger-C3","Focus III"], gadget:"Sabir", why:"3,900 W and −30% resistance crack the most mass of any S1 head. Rieger-C3 adds power and Focus III widens Helix's narrow green zone. Bring a Sabir for dense rocks."},
   {name:"Volatile ores (Quantainium, Stileron, Gold)", head:"Lancet MH1", fit:[["Lancet MH1","Focus III"]], mods:["Focus III"], gadget:"BoreMax", why:"SCMiner recommends Lancet plus BoreMax for unstable high-value ores. BoreMax cuts instability by 70% so the rock is less likely to blow up while you extract."},
   {name:"Beginner / easy charge window", head:"Hofstede-S1", fit:[["Hofstede-S1","Focus II"]], mods:["Focus II"], gadget:"Waveshift", why:"The widest green zone of any S1 head (+60%) plus −30% resistance, for about 12k aUEC. Very forgiving while you learn charge control."},
   {name:"Budget breaker", head:"Klein-S1", fit:[["Klein-S1"]], mods:[], gadget:"Sabir", why:"The best resistance modifier (−45%) at 3,120 W for about 10k aUEC. It has no module slots, so pair it with a gadget for hard rocks."},
 ]},
 {ship:"ARGO MOLE", note:"Three Size 2 turrets, each run by its own operator. Mix heads so one crew member breaks the rock while the others control the charge.", builds:[
   {name:"Standard crew build", head:"Helix 2 + 2× Hofstede-S2", fit:[["Helix 2","Rieger-C3","Rieger-C3","Focus III"],["Hofstede-S2","Focus III","Rieger-C3"],["Hofstede-S2","Focus III","Rieger-C3"]], mods:["Helix: Rieger-C3 ×2 + Focus III","Hofstedes: Focus III + Rieger-C3"], gadget:"Sabir", why:"Helix II is the main breaker (4,930 W, 3 slots). The Hofstedes add power and a +60% green zone so the crew can hold the charge in the window. Matches the MOLE's own Wikelo reward fit."},
   {name:"Quantainium hunters", head:"Helix 2 + Lancet MH2 + Hofstede-S2", fit:[["Helix 2","Rieger-C3","Focus III","XTR-XL"],["Lancet MH2","Focus III","XTR-XL"],["Hofstede-S2","Focus III","XTR-XL"]], mods:["Focus III + XTR-XL on every turret for control","Rieger-C3 on the Helix"], gadget:"BoreMax", why:"Lancet MH2 is Greycat's support laser with fast charge. With BoreMax keeping instability down you can extract volatile Quantainium safely."},
 ]},
 {ship:"Drake Golem", note:"The Golem's Pitman head is fixed: 3,900 W, +25% resistance, +40% green zone, 2 module slots. Upgrade through modules and gadgets instead.", builds:[
   {name:"Power fit", head:"Pitman", fit:[["Pitman","Rieger-C3","Rieger-C2"]], mods:["Rieger-C3","Rieger-C2"], gadget:"Sabir", why:"Pitman's +25% resistance hurts on dense rocks. Power modules and a Sabir (−50% resistance) make up for it."},
   {name:"Control fit", head:"Pitman", fit:[["Pitman","Focus III","XTR-XL"]], mods:["Focus III","XTR-XL"], gadget:"BoreMax", why:"For volatile ores, use the already wide green zone and add BoreMax to tame instability."},
 ]},
];
