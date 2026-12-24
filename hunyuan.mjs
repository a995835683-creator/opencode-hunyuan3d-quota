import { createHmac, randomUUID } from "node:crypto"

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

export function randomRequestId() { return randomUUID().replace(/-/g, "").slice(0, 22) }

// 3D Studio「高模生成 → 文生3D」实际调用的接口（v3.6）。
// 旧 /api/3d/creations/generations 已废弃：HTTP 400 configInfo not found。
export function buildGenerationBody(prompt, opts = {}) {
  const promptText = String(prompt ?? "").trim()
  if (!promptText) throw new Error("prompt 不能为空")
  return {
    prompt: promptText,
    modelVersion: opts.modelVersion || "v3.6",
    faceCount: Number(opts.faceCount) || 2000000,
    textureStyle: opts.textureStyle || "",
    enableTexture: opts.enableTexture !== false,
    textureOptions: opts.textureOptions || { texRes: "4K", texFmt: "jpeg", removeLighting: true, seamLess: false },
    requestId: opts.requestId || randomRequestId(),
  }
}

export async function submitGeneration(cookie, prompt, opts = {}) {
  const body = buildGenerationBody(prompt, opts)
  let res
  try {
    res = await fetch(HUNYUAN_ORIGIN + "/api/game3d/geometry_generation/text2geometry_v2", {
      method: "POST",
      headers: { "content-type": "application/json", "x-source": "web", "x-product": "hunyuan3d", cookie, origin: HUNYUAN_ORIGIN, referer: HUNYUAN_ORIGIN + "/studio/creation/model/high" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    })
  } catch (e) { return { ok: false, error: "请求失败：" + (e?.message || String(e)) } }
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  if (!res.ok) return { ok: false, status: res.status, error: text.slice(0, 300) }
  if (data && data.errNo != null && data.errNo !== 0) return { ok: false, error: String(data.errMsg || data.errNo).slice(0, 300) }
  if (data && data.error) return { ok: false, error: String(data.error.message || data.error.code || JSON.stringify(data.error)).slice(0, 300) }
  const worksId = data?.worksId ?? data?.data?.worksId ?? data?.data?.creationsId
  if (!worksId) return { ok: false, error: "响应未返回 worksId：" + text.slice(0, 300) }
  return { ok: true, worksId, requestId: data.requestId || body.requestId, raw: data }
}

export async function fetchGeneration(cookie, worksId) {
  try {
    const res = await fetch(HUNYUAN_ORIGIN + "/api/game3d/general_info/get_works_list", {
      method: "POST",
      headers: { "content-type": "application/json", "x-source": "web", "x-product": "hunyuan3d", cookie, origin: HUNYUAN_ORIGIN },
      body: JSON.stringify({ worksPipeline: 0, worksIds: [worksId], offset: 0, limit: 30, requestId: randomRequestId() }),
      signal: AbortSignal.timeout(30000),
    })
    const text = await res.text()
    let data = null; try { data = JSON.parse(text) } catch {}
    if (!res.ok) return { ok: false, status: res.status, error: text.slice(0, 300) }
    const list = data?.data?.list || data?.list || []
    const item = Array.isArray(list) ? list.find((x) => x && x.worksId === worksId) || list[0] : null
    if (!item) return { ok: false, error: "get_works_list 未找到任务：" + text.slice(0, 300) }
    if (data?.errNo != null && data.errNo !== 0) return { ok: false, error: String(data.errMsg || data.errNo).slice(0, 300) }
    return { ok: true, data: item }
  } catch (e) { return { ok: false, error: e?.message || String(e) } }
}
