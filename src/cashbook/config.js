// Each person's jar names, shares and opening balances.
import { DEFAULT_CONFIG } from "./game.js";

const key = (userId) => `wa_cashbook_cfg:${userId || "guest"}`;

function read(userId) {
  try { return JSON.parse(localStorage.getItem(key(userId))) || {}; } catch { return {}; }
}

export function loadConfig(userId) {
  const data = read(userId).data;
  return data && Array.isArray(data.splits) ? { ...DEFAULT_CONFIG, ...data } : DEFAULT_CONFIG;
}

export function saveConfig(userId, data) {
  try { localStorage.setItem(key(userId), JSON.stringify({ data, dirty: true })); return true; } catch { return false; }
}

// An unsent change on this device wins; otherwise take the account's copy.
export async function syncConfig(supabase, userId) {
  const local = read(userId);
  if (local.dirty) {
    const { error } = await supabase.from("cash_book_settings")
      .upsert({ user_id: userId, data: local.data, updated_at: new Date().toISOString() });
    if (error) throw error;
    localStorage.setItem(key(userId), JSON.stringify({ data: local.data }));
  } else {
    const { data, error } = await supabase.from("cash_book_settings").select("data").eq("user_id", userId).maybeSingle();
    if (error) throw error;
    if (data) localStorage.setItem(key(userId), JSON.stringify({ data: data.data }));
  }
  return loadConfig(userId);
}
