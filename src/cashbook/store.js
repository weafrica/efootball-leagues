// Cash Book data. Every entry is saved on the device first, so it works
// offline and without an account. Signed-in users are then synced to the
// cash_book_entries table (see the 20270101082138_cash_book migration).

export const KINDS = {
  in: { label: "Money in", sign: 1 },
  out: { label: "Money out", sign: -1 },
  lent: { label: "I lent", sign: -1, debt: "owedToMe", opens: true },
  got_back: { label: "Got paid back", sign: 1, debt: "owedToMe" },
  borrowed: { label: "I borrowed", sign: 1, debt: "iOwe", opens: true },
  paid_back: { label: "I paid back", sign: -1, debt: "iOwe" },
};

const storageKey = (userId) => `wa_cashbook_v1:${userId || "guest"}`;

export function loadEntries(userId) {
  try {
    const list = JSON.parse(localStorage.getItem(storageKey(userId)) || "[]");
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

// Returns false when the device refused to save (full or private browsing).
export function saveEntries(userId, entries) {
  try { localStorage.setItem(storageKey(userId), JSON.stringify(entries)); return true; } catch { return false; }
}

export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (d) =>
    (Number(d) ^ (Math.random() * 16 >> (Number(d) / 4))).toString(16));
}

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Accepts "1200", "1 200,50", "1,200.50" and "1,200". NaN if unreadable.
export function parseAmount(text) {
  let s = String(text).replace(/\s/g, "");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  else s = s.replace(",", ".");
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return NaN;
  return Math.round(Number(s) * 100) / 100;
}

const cents = (n) => Math.round(Number(n) * 100);

// Totals are worked out in cents so decimals never drift.
export function summarise(entries, month) {
  let balance = 0, monthIn = 0, monthOut = 0;
  const people = new Map();
  for (const e of entries) {
    const kind = KINDS[e.kind];
    if (e.deleted || !kind) continue;
    const amount = cents(e.amount);
    balance += kind.sign * amount;
    if (String(e.entry_date).startsWith(month)) {
      if (kind.sign > 0) monthIn += amount; else monthOut += amount;
    }
    if (kind.debt && e.person) {
      const key = `${kind.debt}:${e.person.trim().toLowerCase()}`;
      const p = people.get(key) || { name: e.person.trim(), side: kind.debt, due: 0, family: false };
      if (e.family) p.family = true;
      // Interest is added to what is due, not to the cash that moved.
      p.due += kind.opens ? Math.round(amount * (1 + Number(e.interest || 0) / 100)) : -amount;
      people.set(key, p);
    }
  }
  const open = [...people.values()].filter((p) => p.due > 0).sort((a, b) => b.due - a.due);
  return {
    balance: balance / 100, monthIn: monthIn / 100, monthOut: monthOut / 100,
    owedToMe: open.filter((p) => p.side === "owedToMe").map((p) => ({ ...p, due: p.due / 100 })),
    iOwe: open.filter((p) => p.side === "iOwe").map((p) => ({ ...p, due: p.due / 100 })),
  };
}

export function toCsv(entries) {
  // A leading = + - @ would be run as a formula by a spreadsheet.
  const cell = (v) => {
    let s = String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const rows = entries.filter((e) => !e.deleted && KINDS[e.kind])
    .sort((a, b) => a.entry_date.localeCompare(b.entry_date))
    .map((e) => [e.entry_date, KINDS[e.kind].label, e.person, e.note, KINDS[e.kind].sign * e.amount, e.interest || "", e.cost || "", e.jar || "", e.family ? "yes" : ""]);
  return [["Date", "Type", "Person", "Note", "Amount", "Interest %", "Cost", "Jar", "Family"], ...rows]
    .map((r) => r.map((v) => (typeof v === "number" ? v : cell(v))).join(",")).join("\n");
}

const COLUMNS = "id, kind, amount, person, note, interest, cost, jar, family, entry_date, deleted, updated_at";

// Pushes unsent changes, then pulls the account's entries. Changes made on
// this device that are still unsent always win over the server's copy.
// One at a time, so a slower, older sync can't overwrite a newer one.
let queue = Promise.resolve();
export function syncEntries(supabase, userId) {
  const run = queue.then(() => runSync(supabase, userId));
  queue = run.catch(() => {});
  return run;
}

async function runSync(supabase, userId) {
  const sent = loadEntries(userId).filter((e) => e.dirty);
  if (sent.length) {
    // Every row needs every column, or a bulk save would send blanks.
    const rows = sent.map(({ dirty, ...e }) => ({ person: "", note: "", interest: 0, cost: 0, jar: "", family: false, deleted: false, ...e, user_id: userId }));
    const { error } = await supabase.from("cash_book_entries").upsert(rows);
    if (error) throw error;
  }
  const remote = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("cash_book_entries").select(COLUMNS)
      .eq("user_id", userId).order("id").range(from, from + 999);
    if (error) throw error;
    remote.push(...data);
    if (data.length < 1000) break;
  }
  // Read the device again: something may have been typed while we waited.
  const sentAt = new Map(sent.map((e) => [e.id, e.updated_at]));
  const merged = new Map(remote.map((e) => [e.id, { ...e, amount: Number(e.amount), interest: Number(e.interest), cost: Number(e.cost) }]));
  for (const e of loadEntries(userId)) {
    if (e.dirty && sentAt.get(e.id) !== e.updated_at) merged.set(e.id, e);
  }
  const result = [...merged.values()];
  saveEntries(userId, result);
  return result;
}
