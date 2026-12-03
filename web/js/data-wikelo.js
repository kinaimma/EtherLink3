"use strict";
/* Wikelo project data: Star Citizen Alpha 4.10.3 (see SOURCES) */
const WK_DATA_VERSION = "4.10.3";
const WK_DATA_DATE = "2026-11-22";
const CATS = ["Intro","Currency","Weapons","Armor","Vehicles","Ships","Event","Custom"];
const CAT_ICON = {Intro:"✦",Currency:"¤",Weapons:"⌖",Armor:"⛨",Vehicles:"◫",Ships:"➤",Event:"✧",Custom:"✎"};
const RAW = [
 // ---- Intro ----
 ["Wikelo Arrive to System","Intro","1 Vestal Water; 3 Tundra Kopion Horn","Unlocks Wikelo's Emporium collection contracts",{note:"Intro contract from the mobiGlas Contract Manager. Do this first."}],
 // ---- Currency ----
 ["Trade Merc Scrip for Favors?","Currency","50 MG Scrip","1x Wikelo Favor",{gives:[1,"Wikelo Favor"]}],
 ["Trade Council Scrip for Favors?","Currency","50 Council Scrip","1x Wikelo Favor",{gives:[1,"Wikelo Favor"]}],
 ["Turn Things to Favor","Currency","50 Carinite","1x Wikelo Favor",{gives:[1,"Wikelo Favor"],note:"The in-store hologram says 40 Carinite, but the contract needs 50."}],
 ["Trade Worm Parts for Favors?","Currency","12 Irradiated Valakkar Pearl (Grade AA)","1x Wikelo Favor",{gives:[1,"Wikelo Favor"]}],
 ["Want Polaris? Need something special.","Currency","24 SCU Quantainium","1x Polaris Bit",{gives:[1,"Polaris Bit"]}],
 // ---- Weapons ----
 ["Big Style LMG","Weapons","1 F55 LMG; 5 Vanduul Metal; 20 Jaclium (Ore)",'F55 "Shadowflux" LMG + 20 magazines + blueprint',{note:"The 4.10.2 Gemini LMG recipe trade."}],
 ["Curious Weapon","Weapons","2 Vanduul Plating; 2 Vanduul Metal; 1 Boomtube Rocket Launcher",'Boomtube "Clanguard" Rocket Launcher + rocket'],
 ["Fun Kopion Skull Gun","Weapons","10 Carinite; 15 Saldynium (Ore); 1 Parallax Energy Assault Rifle; 20 Tundra Kopion Horn; 20 Jaclium (Ore)",'Parallax "Fun Kopion Skull" Energy AR + 20 batteries'],
 ["Fun Military Skull Gun","Weapons","10 Carinite; 15 Saldynium (Ore); 1 Parallax Energy Assault Rifle; 20 Irradiated Valakkar Fang (Juvenile); 20 Jaclium (Ore)",'Parallax "Fun Military Skull" Energy AR + 20 batteries'],
 ["Hot Shot","Weapons","20 Carinite; 20 Bluemoon Fungus; 1 Tripledown Pistol",'Tripledown "Heatwave" Pistol + 20 magazines'],
 ["Make VOLT shotgun angrier","Weapons","10 Irradiated Valakkar Fang (Adult); 5 Irradiated Valakkar Fang (Juvenile); 1 Prism Laser Shotgun",'Prism "Irradiated" Laser Shotgun + 20 batteries'],
 ["Red Fight Shotgun","Weapons","3 Wikelo Favor; 10 Sadaryx; 1 R97 Shotgun",'R97 "Crimson Camo" Shotgun + 20 magazines'],
 ["Snow Snipe","Weapons","7 ASD Secure Drive; 1 Zenith Laser Sniper Rifle",'Zenith "Snow Camo" Laser Sniper Rifle + 20 batteries'],
 ["Too Much Gun","Weapons","1 Wikelo Favor; 1 Vendetta HMG",'Vendetta "Snow Camo" HMG + 20 magazines + blueprint'],
 ["Yormandi Gun","Weapons","6 Yormandi Eye; 3 Yormandi Tongue; 1 Fresnel Energy LMG",'Fresnel "Yormandi" Energy LMG'],
 ["Your Best Shot","Weapons","1 Wikelo Favor; 1 Killshot Rifle; 1 Expired Quantanium Fuel Canister",'Killshot "Dominion Camo" Rifle + 20 magazines + blueprint'],
 // ---- Armor ----
 ["Armor with Vanduul","Armor","15 Vanduul Plating; 15 Vanduul Metal; 1 Testudo Helmet Turfwar; 1 Testudo Core Turfwar; 1 Testudo Arms Turfwar; 1 Testudo Legs Turfwar; 1 Testudo Backpack Turfwar",'Testudo "Clanguard" set (helmet, core, arms, legs, backpack)'],
 ["Do Lava Suit","Armor","30 Carinite; 4 RCMBNT-PWL-1; 4 RCMBNT-PWL-2; 4 RCMBNT-PWL-3; 1 Strata Helmet; 1 Strata Core; 1 Strata Arms; 1 Strata Legs; 1 Strata Backpack",'Strata "Heatwave" set (5 pieces)'],
 ["Heavy and Bright","Armor","1 Wikelo Favor; 1 BUL-H4 Helmet; 1 BUL-H4 Armor; 1 H4-PBF Ammo Carrier","BUL-H4 Snow Camo helmet, armor & ammo carrier + blueprints"],
 ["Hide Snow Suit","Armor","4 ASD Secure Drive; 1 Geist Armor Helmet ASD Edition; 1 Geist Armor Core ASD Edition; 1 Geist Armor Arms ASD Edition; 1 Geist Armor Legs ASD Edition; 1 Geist Backpack ASD Edition","Geist Snow Camo set (5 pieces)"],
 ["Make glowy armor","Armor","1 Antium Helmet; 1 Antium Core; 1 Antium Arms; 1 Antium Legs; 1 Irradiated Valakkar Pearl (Grade AAA)","Bokto armor set (helmet, core, arms, legs)"],
 ["Monolith Armor Very Smooth","Armor","1 Monolith Helmet; 1 Monolith Armor Core; 1 Monolith Armor Arms; 1 Monolith Armor Legs; 1 Monolith Backpack; 10 Vanduul Metal; 25 Saldynium (Ore)",'Monolith "Shadowflux" set + blueprints'],
 ["Red Fight Armor","Armor","3 Wikelo Favor; 10 Sadaryx; 1 Monde Helmet; 1 Monde Core; 1 Monde Arms; 1 Monde Legs; 1 Warden Backpack Monde",'Monde "Crimson Camo" set + Warden backpack'],
 ["Shiny Builder Suit","Armor","10 ASD Secure Drive; 3 RCMBNT-RGL-1; 3 RCMBNT-RGL-2; 3 RCMBNT-RGL-3; 1 Corbel Helmet Mire; 1 Corbel Core Mire; 1 Corbel Arms Mire; 1 Corbel Legs Mire; 1 Novikov Backpack Mire",'Corbel "Crush" set + Novikov "Crush" backpack'],
 ["Suit Up Take Off","Armor","1 Wikelo Favor; 1 Tailwind Flight Suit; 1 Tailwind Flight Helmet; 1 Expired Quantanium Fuel Canister","Tailwind Dominion Camo flight suit & helmet + blueprints"],
 ["Test Armor","Armor","14 Yormandi Eye; 7 Yormandi Tongue; 1 Palatino Helmet; 1 Palatino Core; 1 Palatino Arms; 1 Palatino Legs; 1 Palatino Backpack",'Palatino "Mark I" set (5 pieces)'],
 // ---- Ground vehicles ----
 ["Noxy Mod","Vehicles","4 Wikelo Favor","Aopoa Nox Wikelo Special",{note:"Listed in 4.10.2 guides but missing from the wiki's current table. Confirm in game."}],
 ["Pulse Plus","Vehicles","4 Wikelo Favor","Mirai Pulse Wikelo Special"],
 ["Make a Ursa Mod","Vehicles","4 Wikelo Favor; 20 Saldynium (Ore); 20 Jaclium (Ore)","RSI Ursa Medivac Wikelo Special"],
 ["Make ATLS shoot","Vehicles","2 Wikelo Favor; 1 Argo ATLS; 2 NN-13 Cannon; 5 Irradiated Valakkar Fang (Apex)","Argo ATLS IKTI"],
 ["Make jumpy ATLS shoot","Vehicles","1 Wikelo Favor; 1 Argo ATLS; 2 NN-13 Cannon; 5 Irradiated Valakkar Fang (Apex); 36 SCU Quantainium","Argo ATLS GEO IKTI"],
 ["ATLS Snowland Color","Vehicles","1 Wikelo Favor; 1 Argo ATLS; 1 Irradiated Valakkar Pearl (Grade AAA)","Argo ATLS GEO Snowland"],
 ["ATLS Orange Line","Vehicles","1 Wikelo Favor; 1 Argo ATLS; 36 SCU Quantainium; 8 SCU Copper; 8 SCU Tungsten; 8 SCU Corundum","Argo ATLS GEO Orange Line"],
 ["ATLS Cool Metal Color","Vehicles","1 Wikelo Favor; 1 Argo ATLS; 1 Carinite (Pure)","Argo ATLS GEO Cool Metal"],
 // ---- Ships ----
 ["Golem Rocks","Ships","2 Wikelo Favor; 15 ASD Secure Drive","Drake Golem Wikelo Work Special"],
 ["Fortune ship for you","Ships","3 Wikelo Favor; 1 Carinite (Pure)","MISC Fortune Wikelo Special"],
 ["Upgrade Intrepid","Ships","3 Wikelo Favor; 1 Government Cartography Agency Medal (Pristine)","Crusader Intrepid Wikelo Work Special"],
 ["Peregrine Wikelo Mod","Ships","4 Wikelo Favor; 1 DCHS-05 Orbital Positioning Comp-Board","Aegis Sabre Peregrine Wikelo Speedy Special"],
 ["Prospects Look Good","Ships","6 Wikelo Favor; 20 Carinite; 30 Saldynium (Ore); 40 Jaclium (Ore); 1 Carinite (Pure)","MISC Prospector Wikelo Work Special"],
 ["Ready for Raft?","Ships","8 Wikelo Favor; 10 Irradiated Valakkar Fang (Adult); 20 Irradiated Valakkar Fang (Juvenile); 5 Irradiated Kopion Horn; 1 Irradiated Valakkar Pearl (Grade AAA)","Argo RAFT Wikelo Work Special"],
 ["Spirit Cargo mod","Ships","8 Wikelo Favor; 1 Tevarin War Service Marker (Pristine)","Crusader C1 Spirit Wikelo Special"],
 ["Zeus Special","Ships","10 Wikelo Favor; 1 UEE 6th Platoon Medal (Pristine)","RSI Zeus Mk II ES Wikelo Work Special"],
 ["Where Wolf? Here Wolf","Ships","10 Wikelo Favor; 10 Vanduul Plating; 10 Vanduul Metal; 1 Large Artifact Fragment (Pristine)","Kruger L-21 Wolf Wikelo Sneak Special"],
 ["RSI Meteor Mod","Ships","10 Wikelo Favor; 10 Vanduul Plating; 10 Vanduul Metal; 5 Ace Interceptor Helmet; 1 Large Artifact Fragment (Pristine)","RSI Meteor Wikelo Sneak Special"],
 ["Sneaky Starfighter Ion","Ships","10 Wikelo Favor; 10 Yormandi Eye; 5 Ace Interceptor Helmet; 1 Tevarin War Service Marker (Pristine)","Crusader Ares Star Fighter Ion Wikelo Sneak Special"],
 ["Starfighter Inferno Special","Ships","10 Wikelo Favor; 5 Yormandi Tongue; 5 Ace Interceptor Helmet; 1 UEE 6th Platoon Medal (Pristine)","Crusader Ares Star Fighter Inferno Wikelo War Special"],
 ["Build a Mod Scorpius","Ships","15 Wikelo Favor; 4 DCHS-05 Orbital Positioning Comp-Board; 1 Tevarin War Service Marker (Pristine)","RSI Scorpius Wikelo Sneak Special"],
 ["Firebird Mod","Ships","15 Wikelo Favor; 4 DCHS-05 Orbital Positioning Comp-Board; 3 Ace Interceptor Helmet; 1 Government Cartography Agency Medal (Pristine)","Aegis Sabre Firebird Wikelo War Special"],
 ["What is Terrapin?","Ships","15 Wikelo Favor; 10 ASD Secure Drive; 1 Tevarin War Service Marker (Pristine)","Anvil Terrapin Medic Wikelo Savior Special"],
 ["Wikelo Navy F7","Ships","16 Wikelo Favor; 3 DCHS-05 Orbital Positioning Comp-Board; 5 Ace Interceptor Helmet; 1 Government Cartography Agency Medal (Pristine)","Anvil F7 Hornet Mk II Wikelo"],
 ["Guardian Fight Mod","Ships","20 Wikelo Favor; 15 Irradiated Valakkar Pearl (Grade AA); 10 Ace Interceptor Helmet; 1 Tevarin War Service Marker (Pristine)","Mirai Guardian Wikelo War Special"],
 ["Zeus Cargo Special","Ships","20 Wikelo Favor; 15 Carinite; 10 Ace Interceptor Helmet; 2 Carinite (Pure)","RSI Zeus Mk II CL Wikelo Special"],
 ["Guardian take down ship","Ships","25 Wikelo Favor; 15 Irradiated Valakkar Pearl (Grade AA); 15 DCHS-05 Orbital Positioning Comp-Board; 2 UEE 6th Platoon Medal (Pristine)","Mirai Guardian QI Wikelo Special"],
 ["Guardian Wik-X","Ships","25 Wikelo Favor; 30 Vanduul Plating; 30 Vanduul Metal; 15 Ace Interceptor Helmet; 2 Large Artifact Fragment (Pristine)","Mirai Guardian MX Wikelo War Special"],
 ["More than a Max","Ships","30 Wikelo Favor; 10 Ace Interceptor Helmet; 3 Carinite (Pure); 3 Irradiated Valakkar Pearl (Grade AAA)","MISC Starlancer MAX Wikelo Work Special"],
 ["Want Taurus ship","Ships","30 Wikelo Favor; 3 Carinite (Pure); 3 Irradiated Valakkar Pearl (Grade AAA); 3 Government Cartography Agency Medal (Pristine)","RSI Constellation Taurus Wikelo War Special"],
 ["Red Fight Apollo","Ships","30 Wikelo Favor; 48 SCU Savrilium","RSI Apollo Triage Wikelo Sneak Special"],
 ["F8 War Mod","Ships","40 Wikelo Favor; 4 Carinite (Pure); 4 Irradiated Valakkar Pearl (Grade AAA); 4 Tevarin War Service Marker (Pristine)","Anvil F8C Lightning Wikelo War Special"],
 ["Sneaky Stabber","Ships","40 Wikelo Favor; 15 DCHS-05 Orbital Positioning Comp-Board; 3 Carinite (Pure); 3 Irradiated Valakkar Pearl (Grade AAA)","Anvil F8C Lightning Wikelo Sneak Special"],
 ["Prowler More Utility","Ships","40 Wikelo Favor; 20 Yormandi Eye; 10 Yormandi Tongue; 3 Irradiated Valakkar Pearl (Grade AAA); 3 Carinite (Pure)","Esperia Prowler Utility Wikelo Work Special"],
 ["Most Special Wolf","Ships","5 Wikelo Favor",'Kruger L-21 Wolf Wikelo War Special + Antium "Midnight Sun" armor set + Fresnel "Deepwater" Energy LMG',{rep:"Very Good Customer",note:"Needs Very Good Customer reputation. Can only be done once."}],
 ["Extra Special Wolf","Ships","1 Metamaterial Test #146","Kruger L-22 Alpha Wolf Wikelo War Special",{note:"Wikelo gives you the Metamaterial Test #146 blueprint when you accept. Craft it at an Item Fabricator and deliver the finished item."}],
 ["Clipper Fight Now","Ships","1 Metamaterial Test #152","Drake Clipper Wikelo War Special",{note:"Accepting gives a single-use Metamaterial Test #152 blueprint. Craft it and deliver the item. Stileron is mined in Pyro, Ouratite in Stanton. (An older wiki survey lists #146 as the turn-in, so check the contract card.)"}],
 ["New Move Big Starlancer Ship","Ships","50 Wikelo Favor; 15 Ace Interceptor Helmet; 30 ASD Secure Drive; 3 Irradiated Valakkar Pearl (Grade AAA); 3 Tevarin War Service Marker (Pristine); 3 DCHS-05 Orbital Positioning Comp-Board; 3 Carinite (Pure)","MISC Starlancer TAC Wikelo War Special",{note:"Listed in 4.10.2 guides but missing from the wiki's current table. Confirm in game."}],
 ["Asgard Fight Mod.","Ships","50 Wikelo Favor; 3 ASD Secure Drive; 5 RCMBNT-PWL-1; 5 RCMBNT-PWL-2; 5 RCMBNT-PWL-3; 5 RCMBNT-RGL-1; 5 RCMBNT-RGL-2; 5 RCMBNT-RGL-3; 5 RCMBNT-XTL-1; 5 RCMBNT-XTL-2; 5 RCMBNT-XTL-3","Anvil Asgard Wikelo War Special"],
 ["Starlifter A2 War Mod","Ships","50 Wikelo Favor; 20 Polaris Bit; 20 MG Scrip; 6 ASD Secure Drive; 6 Irradiated Valakkar Pearl (Grade AAA); 6 Tevarin War Service Marker (Pristine); 6 DCHS-05 Orbital Positioning Comp-Board; 6 Carinite (Pure)","Crusader A2 Hercules Starlifter Wikelo War Special"],
 ["Now make Polaris. Short Time Deal.","Ships","50 Wikelo Favor; 15 Polaris Bit; 10 DCHS-05 Orbital Positioning Comp-Board; 20 Carinite; 20 Irradiated Valakkar Fang (Apex); 20 MG Scrip; 15 Ace Interceptor Helmet; 15 Irradiated Valakkar Pearl (Grade AAA); 15 UEE 6th Platoon Medal (Pristine); 15 Carinite (Pure); 15 ASD Secure Drive; 1 RCMBNT-PWL-1; 1 RCMBNT-PWL-2; 1 RCMBNT-PWL-3; 1 RCMBNT-RGL-1; 1 RCMBNT-RGL-2; 1 RCMBNT-RGL-3; 1 RCMBNT-XTL-1; 1 RCMBNT-XTL-2; 1 RCMBNT-XTL-3","RSI Polaris Wikelo Special"],
 ["Special Idris For Killing","Ships","50 Wikelo Favor; 50 Polaris Bit; 50 DCHS-05 Orbital Positioning Comp-Board; 50 Carinite; 50 Irradiated Valakkar Fang (Apex); 50 MG Scrip; 50 Ace Interceptor Helmet; 30 Irradiated Valakkar Pearl (Grade AAA); 30 UEE 6th Platoon Medal (Pristine); 30 Carinite (Pure); 30 ASD Secure Drive; 5 RCMBNT-PWL-1; 5 RCMBNT-PWL-2; 5 RCMBNT-PWL-3; 5 RCMBNT-RGL-1; 5 RCMBNT-RGL-2; 5 RCMBNT-RGL-3; 5 RCMBNT-XTL-1; 5 RCMBNT-XTL-2; 5 RCMBNT-XTL-3","Aegis Idris-P Wikelo War Special",{rep:"Very Best Customer",note:"Needs Very Best Customer reputation."}],
 // ---- Event ----
 ["Very Hungry","Event","1 Berry Blend Smoothie; 1 Ermer Family Farms Fat Free Ice Cream",'IAE 2951–2954 hats & shirts, Coda/Karna "Ascension" and "Red Alert" weapons + ammo, 69 burritos, 420 Snaggle Sticks',{note:"Tied to the Intergalactic Aerospace Expo event. It may only be offered while IAE is running."}],
];
/* Crafted turn-in items: blueprint ingredients (4.10.3-LIVE fabricator data) */
const RECIPES = {
  "Metamaterial Test #146": {time:"1m 10s", mats:"2 SCU Titanium; 2 SCU Riccite; 4 Yormandi Eye", quality:{"Titanium":"Q900+","Riccite":"Q800+"}},
  "Metamaterial Test #152": {time:"10s", mats:"0.5 SCU Stileron; 0.3 SCU Ouratite", quality:{"Stileron":"Q700+","Ouratite":"Q800+"}},
};
const WK_SOURCES = [
  ["Star Citizen Wiki: Wikelo","https://starcitizen.tools/Wikelo"],
  ["Star Citizen Alpha 4.10.3 patch notes (wiki)","https://starcitizen.tools/Star_Citizen_Alpha_4.10.3"],
  ["Stanton Beacon: Metamaterial Test #146","https://stanton-beacon.com/en/blueprints/metamaterial-test-146"],
  ["Stanton Beacon: Metamaterial Test #152","https://stanton-beacon.com/en/blueprints/metamaterial-test-152"],
  ["EXP Carry: Wikelo ships guide (4.10.2)","https://expcarry.com/star-citizen-wikelo-ships-guide"],
  ["Timesaver: Wikelo guide (4.10.2)","https://timesaver.gg/blog/star-citizen-wikelo-guide-alpha-4-10-2"],
];

