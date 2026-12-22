export const SNAPSHOT_VERSION = 1
export const PROVIDER_ID = "hunyuan3d"
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
export function buildHunyuanSnapshot(payload, generatedAt = new Date().toISOString()) {
  const rows = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.data) ? payload.data : [])
  const mine = rows.filter((row) => row && row.provider === PROVIDER_ID)
  const buckets = new Map()
  for (const row of mine) {
    const ws = Array.isArray(row.windows) ? row.windows : []
    for (const w of ws) {
      if (!w || w.aside) continue
      const name = String(w.name || "额度")
      const unit = String(w.unit || "")
      const key = name + "\u0000" + unit
      let b = buckets.get(key)
      if (!b) b = { name, unit, limit: 0, amount: 0, remaining: 0, accounts: 0, resetsAt: null }
      const limit = w.limit == null ? 0 : num(w.limit)
      let amount = w.amount == null ? 0 : num(w.amount)
      if (w.amount == null && limit > 0 && typeof w.used === "number") amount = limit * w.used / 100
      const remaining = w.remaining == null ? Math.max(0, limit - amount) : num(w.remaining)
      b.limit += limit; b.amount += amount; b.remaining += remaining; b.accounts += 1
      if (w.resetsAt && (!b.resetsAt || Date.parse(w.resetsAt) < Date.parse(b.resetsAt))) b.resetsAt = w.resetsAt
      buckets.set(key, b)
    }
  }
  const windows = [...buckets.values()].map((b) => ({ ...b, usedPercent: b.limit > 0 ? Math.round(b.amount / b.limit * 1000) / 10 : null }))
  return { version: SNAPSHOT_VERSION, generatedAt, provider: PROVIDER_ID, accountCount: mine.length, windows }
}
