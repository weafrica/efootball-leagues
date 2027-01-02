// The game on top of the Cash Book. Everything here is worked out from the
// entries, so XP syncs with them and deleting an entry takes its XP back.
import { KINDS, summarise } from "./store.js";

export const FIXED_JARS = [
  { id: "cash", name: "Cash at hand", icon: "💵" },
  { id: "loans", name: "Loans", icon: "🏦" },
  { id: "sales", name: "Sales", icon: "🛒" },
  { id: "stock", name: "Capital / Stock", icon: "📦" },
  { id: "profit", name: "Profit", icon: "📈" },
  { id: "family", name: "Family", icon: "👨‍👩‍👧" },
];
const ICONS = { invest: "🚀", house: "🏠", spend: "🛍️" };

export const DEFAULT_CONFIG = {
  asOf: "", ready: 1000, open: {},
  splits: [
    { id: "fun", name: "Fun", pct: 10 }, { id: "invest", name: "Investment", pct: 30 },
    { id: "transport", name: "Transport", pct: 10 }, { id: "house", name: "House budget", pct: 10 },
    { id: "spend", name: "Spending", pct: 40 },
  ],
};

export const splitIcon = (id) => ICONS[id] || "🎯";
const cents = (n) => Math.round(Number(n || 0) * 100);

// Opening balances plus every entry dated on or after the opening date.
export function jarBalances(entries, config) {
  const b = {};
  for (const j of [...FIXED_JARS, ...config.splits]) b[j.id] = cents(config.open?.[j.id]);
  const add = (id, v) => { b[id] = (b[id] || 0) + v; };
  for (const e of entries) {
    const kind = KINDS[e.kind];
    if (e.deleted || !kind || (config.asOf && e.entry_date < config.asOf)) continue;
    const v = cents(e.amount);
    add("cash", kind.sign * v);
    if (e.kind === "in") {
      if (e.jar) add(e.jar, v);
      else {
        const profit = v - cents(e.cost);
        add("sales", v); add("stock", cents(e.cost)); add("profit", profit);
        // The last jar with a share takes the rounding, so no cent goes missing.
        const shared = config.splits.filter((s) => Number(s.pct) > 0);
        let left = profit;
        shared.forEach((s, i) => {
          const part = i === shared.length - 1 ? left : Math.round(profit * s.pct / 100);
          left -= part; add(s.id, part);
        });
        if (!shared.length) add("spend", profit);
      }
    } else if (e.kind === "out") add(e.jar || "spend", -v);
    else if (e.kind === "lent" || e.kind === "got_back") add(e.family ? "family" : "invest", kind.sign * v);
    else { add("loans", -kind.sign * v); add("invest", kind.sign * v); }
  }
  for (const k of Object.keys(b)) b[k] /= 100;
  return b;
}

const profitOf = (e) => (e.kind === "in" && !e.jar ? Number(e.amount) - Number(e.cost || 0) : 0);

function entryXp(e) {
  const a = Number(e.amount);
  let xp = 0;
  if (e.kind === "in") xp = 10 + Math.max(0, profitOf(e)) / 10;
  else if (e.kind === "lent") xp = e.family ? 20 : 15;
  else if (e.kind === "got_back") xp = (e.family ? 50 : 30) + a / 50;
  else if (e.kind === "paid_back") xp = 30;
  return Math.min(500, Math.floor(xp));
}

const dayNumber = (date) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
const weekNumber = (date) => Math.floor((dayNumber(date) + 3) / 7); // weeks start on Monday

export const QUESTS = [
  { id: "ins", label: "Record 3 money-ins", goal: 3, count: (e) => (e.kind === "in" ? 1 : 0) },
  { id: "profit", label: "Make 500 profit", goal: 500, count: (e) => Math.max(0, profitOf(e)) },
  { id: "payback", label: "Get paid back twice", goal: 2, count: (e) => (e.kind === "got_back" ? 1 : 0) },
];
const QUEST_XP = 50;
const TITLES = ["Starter", "Saver", "Hustler", "Trader", "Lender", "Banker", "Money Maker", "Tycoon"];

export function gameState(entries, config, todayDate) {
  const live = entries.filter((e) => !e.deleted && KINDS[e.kind]);
  let xp = 0;
  const weeks = new Map();
  for (const e of live) {
    xp += entryXp(e);
    const w = weekNumber(e.entry_date);
    if (!weeks.has(w)) weeks.set(w, {});
    for (const q of QUESTS) weeks.get(w)[q.id] = (weeks.get(w)[q.id] || 0) + q.count(e);
  }
  for (const totals of weeks.values()) for (const q of QUESTS) if (totals[q.id] >= q.goal) xp += QUEST_XP;
  const now = weeks.get(weekNumber(todayDate)) || {};
  const quests = QUESTS.map((q) => ({ ...q, have: Math.min(q.goal, Math.round(now[q.id] || 0)), done: (now[q.id] || 0) >= q.goal }));

  const level = Math.floor(Math.sqrt(xp / 50)) + 1;
  const floor = 50 * (level - 1) ** 2, next = 50 * level ** 2;

  // Days in a row with money coming in. Today may still be empty.
  const days = new Set(live.filter((e) => e.kind === "in" || e.kind === "got_back").map((e) => dayNumber(e.entry_date)));
  let day = dayNumber(todayDate), streak = 0;
  if (!days.has(day)) day -= 1;
  while (days.has(day)) { streak += 1; day -= 1; }

  const jars = jarBalances(entries, config);
  const owed = summarise(entries, todayDate.slice(0, 7));
  const onLoan = owed.owedToMe.reduce((a, p) => a + p.due, 0);
  const profit = live.reduce((a, e) => a + profitOf(e), 0);
  const badges = [
    { icon: "🌱", name: "First profit", got: profit > 0 },
    { icon: "🔥", name: "7 day streak", got: streak >= 7 },
    { icon: "🤝", name: "Family helper", got: live.some((e) => e.family && e.kind === "got_back") },
    { icon: "🗡️", name: "Debt slayer", got: live.some((e) => e.kind === "paid_back") && owed.iOwe.length === 0 },
    { icon: "💰", name: "10 000 profit", got: profit >= 10000 },
    { icon: "🛡️", name: "Ready to lend", got: config.ready > 0 && jars.cash >= config.ready },
  ];
  return {
    xp, level, title: TITLES[Math.min(level - 1, TITLES.length - 1)],
    progress: (xp - floor) / (next - floor), toNext: next - xp,
    streak, quests, badges, jars, onLoan,
  };
}

// The money engine: keep enough at hand to lend, and put the rest to work.
export function engine(state, config) {
  const cash = state.jars.cash, ready = Number(config.ready) || 0;
  const working = state.onLoan + Math.max(0, cash) > 0 ? state.onLoan / (state.onLoan + Math.max(0, cash)) : 0;
  if (cash < ready) return { working, mood: "low", text: "Refill your lending cash before you spend or lend more." };
  if (ready > 0 && cash > ready * 2) return { working, mood: "idle", text: "Some cash is sitting idle. Stock or a safe loan can make it earn." };
  return { working, mood: "good", text: "Engine humming: cash is ready and money is working." };
}
