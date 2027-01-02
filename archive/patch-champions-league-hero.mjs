// Makes the Champions League the face of the Home screen. Safe to run twice.
// Run from the repo folder, after patch-champions-league.mjs:
//   node patch-champions-league-hero.mjs
import fs from "node:fs";

const file = "src/App.jsx";
let s = fs.readFileSync(file, "utf8");

if (s.includes("<ChampionsLeagueHero")) { console.log("Already patched - nothing to do."); process.exit(0); }

function swap(label, from, to) {
  const n = s.split(from).length - 1;
  if (n !== 1) {
    console.error(`STOPPED: could not find "${label}" exactly once (found ${n}). Run patch-champions-league.mjs first. App.jsx was NOT changed.`);
    process.exit(1);
  }
  s = s.replace(from, to);
}

swap("import",
  'import ChampionsLeague, { ChampionsLeagueHomeSection } from "./ChampionsLeague";',
  'import ChampionsLeague, { ChampionsLeagueHero } from "./ChampionsLeague";');

swap("top of Home",
  '  return (\n    <div>\n      {/* Player card — leads the page like a game\'s home dashboard',
  '  return (\n    <div>\n      <ChampionsLeagueHero session={session} c={c} onOpenChampionsLeague={onOpenChampionsLeague} />\n      {/* Player card — leads the page like a game\'s home dashboard');

// The smaller card is replaced by the big one at the top.
swap("old small card",
  '\n        <ChampionsLeagueHomeSection session={session} c={c} onOpenChampionsLeague={onOpenChampionsLeague} />',
  '');

fs.writeFileSync(file, s);
console.log("Done: Champions League is now the hero card at the top of Home.");
