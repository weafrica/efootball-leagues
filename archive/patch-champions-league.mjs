// Adds the Champions League screen to src/App.jsx. Safe to run twice.
// Run from the repo folder:  node patch-champions-league.mjs
import fs from "node:fs";

const file = "src/App.jsx";
let s = fs.readFileSync(file, "utf8");

if (s.includes("ChampionsLeagueHomeSection")) {
  console.log("Already patched - nothing to do.");
  process.exit(0);
}

function swap(label, from, to) {
  const n = s.split(from).length - 1;
  if (n !== 1) {
    console.error(`STOPPED: could not find "${label}" exactly once (found ${n}). App.jsx was NOT changed.`);
    process.exit(1);
  }
  s = s.replace(from, to);
}

swap("import",
  'import CashLadder from "./CashLadder";',
  'import CashLadder from "./CashLadder";\nimport ChampionsLeague, { ChampionsLeagueHomeSection } from "./ChampionsLeague";');

swap("screen",
  '        ) : view === "cashLadderAdmin" && isAdmin ? (',
  '        ) : view === "championsLeague" ? (\n          <ChampionsLeague session={session} c={c} onBack={goBack} />\n        ) : view === "cashLadderAdmin" && isAdmin ? (');

swap("home props call",
  'onOpenCashLadder={() => setView("cashLadder")}',
  'onOpenCashLadder={() => setView("cashLadder")} onOpenChampionsLeague={() => setView("championsLeague")}');

swap("home props signature",
  'onOpenCompletedLeagues, onOpenCashLadder, memberAvatars,',
  'onOpenCompletedLeagues, onOpenCashLadder, onOpenChampionsLeague, memberAvatars,');

swap("home card",
  '        <CashLadderHomeSection session={session} c={c} onOpenCashLadder={onOpenCashLadder} />',
  '        <CashLadderHomeSection session={session} c={c} onOpenCashLadder={onOpenCashLadder} />\n        <ChampionsLeagueHomeSection session={session} c={c} onOpenChampionsLeague={onOpenChampionsLeague} />');

swap("menu entry",
  '    { icon: Wallet, label: "League Ladder (Cash Rewards)", onClick: () => setView("cashLadder") },',
  '    { icon: Wallet, label: "League Ladder (Cash Rewards)", onClick: () => setView("cashLadder") },\n    { icon: Trophy, label: "Champions League", onClick: () => setView("championsLeague") },');

fs.writeFileSync(file, s);
console.log("Done: Champions League added to src/App.jsx (screen, home card, menu entry).");
