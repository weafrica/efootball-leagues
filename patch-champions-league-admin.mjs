// Gives the Champions League screen its admin tools. Safe to run twice.
// Run from the repo folder, after patch-champions-league.mjs:
//   node patch-champions-league-admin.mjs
import fs from "node:fs";

const file = "src/App.jsx";
let s = fs.readFileSync(file, "utf8");

const from = '<ChampionsLeague session={session} c={c} onBack={goBack} />';
const to = '<ChampionsLeague session={session} c={c} onBack={goBack} isAdmin={isAdmin} />';

if (s.includes(to)) { console.log("Already patched - nothing to do."); process.exit(0); }
const n = s.split(from).length - 1;
if (n !== 1) {
  console.error(`STOPPED: found the Champions League screen line ${n} times (need exactly 1). Run patch-champions-league.mjs first. App.jsx was NOT changed.`);
  process.exit(1);
}
fs.writeFileSync(file, s.replace(from, to));
console.log("Done: admin tools switched on for admins.");
