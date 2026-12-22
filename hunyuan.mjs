import { createHmac } from "node:crypto"

export const HUNYUAN_ORIGIN = "https://3d.hunyuan.tencent.com"
export const DEFAULT_MODEL = "text2ModelV3.6"
export const SIGN_KEY = "Hf6d6KFB3D"

export function randomNonce(n = 16) {
  let s = ""
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
  for (let i = 0; i < n; i++) s += chars.charAt(Math.floor(Math.random() * 62))
  return s
}

export function signParams(params, now = Date.now(), nonce = randomNonce(16)) {
  const g = { ...params }
  g.timestamp = Math.floor(now / 1000)
  g.nonce = nonce
  const pairs = Object.entries(g).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)])
  pairs.sort(([a], [b]) => a.localeCompare(b))
  const text = pairs.map(([k, v]) => k + "=" + v).join("&")
  g.sign = createHmac("md5", SIGN_KEY).update(text).digest("hex")
  return g
}

export function buildGenerationBody(prompt, opts = {}) {
  const promptText = String(prompt ?? "").trim()
  if (!promptText) throw new Error("prompt 不能为空")
  const count = Math.max(1, Math.min(4, Number(opts.count) || 1))
  return { sceneType: "playGround3D", title: promptText.slice(0, 30), prompt: promptText, modelType: opts.modelType || DEFAULT_MODEL, count }
}

export async function submitGeneration(cookie, prompt, opts = {}) {
  const body = buildGenerationBody(prompt, opts)
  const q = signParams({})
  const qs = new URLSearchParams({ timestamp: String(q.timestamp), nonce: q.nonce, sign: q.sign }).toString()
  let res
  try {
    res = await fetch(HUNYUAN_ORIGIN + "/api/3d/creations/generations?" + qs, {
      method: "POST",
      headers: { "content-type": "application/json", "x-source": "web", "x-product": "hunyuan3d", cookie, origin: HUNYUAN_ORIGIN, referer: HUNYUAN_ORIGIN + "/" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    })
  } catch (e) { return { ok: false, error: "请求失败：" + (e?.message || String(e)) } }
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  if (!res.ok) return { ok: false, status: res.status, error: text.slice(0, 300) }
  if (data && data.error) return { ok: false, error: String(data.error.message || data.error.code || JSON.stringify(data.error)).slice(0, 300) }
  const creationsId = data?.data?.creationsId ?? data?.creationsId ?? data?.data?.id ?? data?.id
  if (!creationsId) return { ok: false, error: "响应未返回 creationsId：" + text.slice(0, 300) }
  return { ok: true, creationsId, raw: data }
}

export async function fetchGeneration(cookie, creationsId) {
  const url = HUNYUAN_ORIGIN + "/api/3d/creations/detail?creationsId=" + encodeURIComponent(creationsId)
  try {
    const res = await fetch(url, { headers: { "x-source": "web", "x-product": "hunyuan3d", cookie }, signal: AbortSignal.timeout(30000) })
    const text = await res.text()
    let data = null; try { data = JSON.parse(text) } catch {}
    if (!res.ok) return { ok: false, status: res.status, error: text.slice(0, 300) }
    return { ok: true, data }
  } catch (e) { return { ok: false, error: e?.message || String(e) } }
}
