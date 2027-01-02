// Puts the animated Champions League banner at the top of the homepage
// (signed-in Home AND the signed-out guest page). Safe to run twice.
// Run from the repo folder, after patch-champions-league.mjs:
//   node patch-champions-league-banner.mjs
import fs from "node:fs";

const file = "src/App.jsx";
let s = fs.readFileSync(file, "utf8");
const count = (t) => s.split(t).length - 1;

function swap(label, from, to) {
  const n = count(from);
  if (n !== 1) {
    console.error(`STOPPED: could not find "${label}" exactly once (found ${n}). Run patch-champions-league.mjs first. App.jsx was NOT changed.`);
    process.exit(1);
  }
  s = s.replace(from, to);
}

// 1. import
if (s.includes('{ ChampionsLeagueHomeSection } from "./ChampionsLeague"')) {
  swap("import", 'import ChampionsLeague, { ChampionsLeagueHomeSection } from "./ChampionsLeague";',
    'import ChampionsLeague, { ChampionsLeagueHero } from "./ChampionsLeague";');
} else if (!s.includes('{ ChampionsLeagueHero } from "./ChampionsLeague"')) {
  swap("import", 'import CashLadder from "./CashLadder";',
    'import CashLadder from "./CashLadder";\nimport ChampionsLeague, { ChampionsLeagueHero } from "./ChampionsLeague";');
}

// 2. old small card goes away
const small = '\n        <ChampionsLeagueHomeSection session={session} c={c} onOpenChampionsLeague={onOpenChampionsLeague} />';
if (s.includes(small)) s = s.replace(small, "");

// 3. signed-in Home: very top
if (!s.includes("<ChampionsLeagueHero session={session}")) {
  swap("top of Home",
    '  return (\n    <div>\n      {/* Player card — leads the page like a game\'s home dashboard',
    '  return (\n    <div>\n      <ChampionsLeagueHero session={session} c={c} onOpenChampionsLeague={onOpenChampionsLeague} />\n      {/* Player card — leads the page like a game\'s home dashboard');
}

// 4. guest homepage: first thing under the header
if (!s.includes("<ChampionsLeagueHero guest")) {
  swap("top of guest page",
    '        <section className="grid grid-cols-4 gap-2 mt-4">\n          <GuestMenuTile icon={Gamepad2} label="eFootball"',
    '        <ChampionsLeagueHero guest c={c} onOpenChampionsLeague={() => onSignIn(staySignedIn)} />\n        <section className="grid grid-cols-4 gap-2 mt-4">\n          <GuestMenuTile icon={Gamepad2} label="eFootball"');
}

fs.writeFileSync(file, s);
console.log("Done: animated Champions League banner is at the top of Home and the guest page.");
