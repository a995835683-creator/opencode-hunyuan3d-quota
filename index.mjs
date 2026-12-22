import { readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { buildHunyuanSnapshot } from "./core.mjs"
import { signParams, submitGeneration, fetchGeneration } from "./hunyuan.mjs"
import { browserLoginMethod } from "./browser-login.mjs"
import { createModelFetch, HUNYUAN_MODELS } from "./model-api.mjs"

const PROVIDER = "hunyuan3d"
const QUOTA_URL = "https://3d.hunyuan.tencent.com/api/3d/quotainfo"
const QUOTA_BODY = JSON.stringify({ sceneType: "3dCreations" })
const TIMEOUT_MS = 15000

function cleanCookie(raw) {
  let s = String(raw ?? "").trim()
  if (!s) return ""
  const m = s.match(/cookie\s*:\s*(.+)$/i)
  if (m) s = m[1].trim()
  s = s.replace(/^['"]|['"]$/g, "").replace(/[\r\n]+/g, " ").trim()
  return s
}

function nextMidnightAt(now = Date.now()) {
  const sh = new Date(now + 8 * 3600 * 1000)
  const next = Date.UTC(sh.getUTCFullYear(), sh.getUTCMonth(), sh.getUTCDate() + 1) - 8 * 3600 * 1000
  return new Date(next).toISOString()
}

function buildUsage(q) {
  const total = Number(q.totalQuota ?? 0)
  const remain = Number(q.remainQuota ?? 0)
  if (!Number.isFinite(total) || !Number.isFinite(remain)) {
    return { error: "混元3D 额度字段不完整（缺少 totalQuota / remainQuota）", windows: [] }
  }
  const usedCount = Math.max(0, total - remain)
  const w = { name: "今日生成次数", span: 86400, resetsAt: nextMidnightAt() }
  if (total > 0) {
    w.used = Math.round((usedCount / total) * 1000) / 10
    w.amount = usedCount
    w.limit = total
    w.unit = "次"
    w.display = `剩 ${remain} / 共 ${total} 次`
  } else {
    w.display = "0 / 0 次（今日未下发）"
  }
  const out = { windows: [w] }
  if (q.planName) out.plan = q.planName
  if (q.planExpireDate) out.until = q.planExpireDate
  return out
}

export const Hunyuan3DQuotaPlugin = async (input) => {
  const client = input?.client
  startQuotaPanel(input)
  const configDir = resolveConfigDir(input)
  return {
  config: async (cfg) => {
    cfg.provider ??= {}
    cfg.provider[PROVIDER] ??= { name: "腾讯混元3D", models: {} }
    cfg.provider[PROVIDER].npm ??= "@ai-sdk/openai-compatible"
    cfg.provider[PROVIDER].api ??= "https://3d.hunyuan.tencent.com"
    cfg.provider[PROVIDER].models = { ...HUNYUAN_MODELS, ...(cfg.provider[PROVIDER].models || {}) }
  },
  auth: {
    provider: PROVIDER,
    methods: [browserLoginMethod(configDir), { type: "api", label: "高级：粘贴网页 Cookie", placeholder: "3d.hunyuan.tencent.com 请求头里的 Cookie 整行" }],
    async loader(getAuth) {
      return { baseURL: "https://3d.hunyuan.tencent.com", fetch: createModelFetch(getAuth) }
    },
    async usage(getAuth) {
      const auth = await getAuth()
      if (auth?.type !== "api") return { error: "需要网页 Cookie 登录", windows: [] }
      const cookie = cleanCookie(auth?.key)
      if (!cookie) return { error: "没有 Cookie：请粘贴 3d.hunyuan.tencent.com 的请求 Cookie", windows: [] }
      let res
      try {
        res = await fetch(QUOTA_URL, {
          method: "POST",
          headers: { "content-type": "application/json", "x-source": "web", "x-product": "hunyuan3d", cookie },
          body: QUOTA_BODY,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
      } catch (e) {
        const why = e?.name === "TimeoutError" ? "超时" : (e?.message || String(e))
        return { error: `混元3D 请求失败：${why}`, windows: [] }
      }
      const text = await res.text()
      if (!res.ok) {
        if (res.status === 401) return { error: "Cookie 无效或已过期（HTTP 401 web cookie user is empty）——请重新登录 3d.hunyuan.tencent.com 后重新粘贴 Cookie", windows: [] }
        return { error: `混元3D 接口返回 HTTP ${res.status}`, windows: [] }
      }
      let body
      try { body = JSON.parse(text) } catch { return { error: "混元3D 返回的不是 JSON", windows: [] } }
      if (body?.error) return { error: String(body.error.message || body.error.code || body.error), windows: [] }
      const q = body?.data ?? body
      if (!q || q.remainQuota === undefined) return { error: "混元3D 返回里没有 quotaInfo（remainQuota 缺失）", windows: [] }
      return buildUsage(q)
    },
  },
  tool: buildTools(configDir),
  }
}

export const _internal = { cleanCookie, buildUsage, nextMidnightAt }

// ---- quota aggregation panel: host polls /v1/magpie/quotas?all=1 -> panel/live.js ----
const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const LIVE_FILE = join(PLUGIN_DIR, "panel", "live.js")
let quotaTimer = null
let lastLiveText = ""
let lastSnapshot = null

function resolveConfigDir(input) {
  if (input?.directory) return input.directory
  if (input?.worktree) return input.worktree
  const home = process.env.HOME || process.env.USERPROFILE || ""
  return join(home, ".config", "magpie")
}

async function gatewayPort(configDir) {
  try {
    const j = JSON.parse(await readFile(join(configDir, "gateway.json"), "utf8"))
    const m = String(j.addr || "").match(/(\d+)$/)
    if (m) return Number(m[1])
  } catch {}
  return 3425
}

async function quotaPoll(configDir) {
  try {
    const port = await gatewayPort(configDir)
    const res = await fetch("http://127.0.0.1:" + port + "/v1/magpie/quotas?all=1")
    if (!res.ok) return
    const data = await res.json()
    const snap = buildHunyuanSnapshot(data)
    lastSnapshot = snap
    const text = "self.__hunyuanQuota && self.__hunyuanQuota(" + JSON.stringify(snap) + ");\n"
    if (text !== lastLiveText) { await writeFile(LIVE_FILE, text, "utf8"); lastLiveText = text }
  } catch {}
}

function startQuotaPanel(input) {
  if (quotaTimer) return
  const d = resolveConfigDir(input)
  quotaPoll(d)
  quotaTimer = setInterval(() => quotaPoll(d), 8000)
  if (quotaTimer.unref) quotaTimer.unref()
}

async function listAccountCookies(configDir) {
  try {
    const j = JSON.parse(await readFile(join(configDir, "plugin-auth.json"), "utf8"))
    const out = []
    for (const [key, v] of Object.entries(j)) {
      if ((key === PROVIDER || key.startsWith(PROVIDER + "#")) && v && v.type === "api" && v.key) {
        const c = cleanCookie(v.key)
        if (c) out.push({ account: key, cookie: c })
      }
    }
    return out
  } catch { return [] }
}

function buildTools(configDir) {
  return {
    hunyuan3d_generate: {
      description: "用腾讯混元3D网页端生成 3D 模型（消耗账号的今日生成次数）。prompt 必填；count 1-4 可选。按已登录账号顺序尝试，返回 creationsId。",
      args: { type: "object", properties: { prompt: { type: "string", description: "生成 3D 模型的文字描述" }, count: { type: "integer", minimum: 1, maximum: 4, description: "生成数量，默认 1" }, modelType: { type: "string", description: "模型，默认 text2ModelV3.6" } }, required: ["prompt"] },
      execute: async (args) => {
        const accounts = await listAccountCookies(configDir)
        if (!accounts.length) return "没有已登录的混元3D账号：先运行 magpie plugin login hunyuan3d，把 3d.hunyuan.tencent.com 的 Cookie 粘进去。"
        const errs = []
        for (const a of accounts) {
          try {
            const r = await submitGeneration(a.cookie, args?.prompt, { count: args?.count, modelType: args?.modelType })
            if (r.ok) return JSON.stringify({ ok: true, account: a.account, creationsId: r.creationsId, next: "用 hunyuan3d_status 查进度" })
            errs.push(a.account + ": " + r.error)
            if (r.status === 401) continue
          } catch (e) { errs.push(a.account + ": " + (e?.message || String(e))) }
        }
        return "生成失败：" + errs.join(" | ")
      },
    },
    hunyuan3d_status: {
      description: "查询腾讯混元3D生成任务的状态（creationsId 来自 hunyuan3d_generate）。",
      args: { type: "object", properties: { creationsId: { type: "string", description: "任务 id" } }, required: ["creationsId"] },
      execute: async (args) => {
        const accounts = await listAccountCookies(configDir)
        if (!accounts.length) return "没有已登录的混元3D账号"
        for (const a of accounts) {
          const r = await fetchGeneration(a.cookie, args?.creationsId)
          if (r.ok) return JSON.stringify(r.data).slice(0, 4000)
        }
        return "查询失败"
      },
    },
    hunyuan3d_quota_snapshot: {
      description: "当前腾讯混元3D所有账号的聚合额度快照（总量/已用/剩余）。",
      args: { type: "object", properties: {} },
      execute: async () => JSON.stringify(lastSnapshot)
    }
  }
}
