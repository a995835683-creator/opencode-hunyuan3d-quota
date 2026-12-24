import { submitGeneration, fetchGeneration } from "./hunyuan.mjs"

// One text prompt in -> one 3D job on the Tencent Hunyuan 3D web site -> final result text back.
export const HUNYUAN_MODELS = {
  "text2ModelV3.6": {
    name: "混元3D 文生3D",
    limit: { context: 8192, output: 4096 },
    reasoning: false,
    tool_call: false,
    modalities: { input: ["text"], output: ["text"] },
    cost: { input: 0, output: 0 },
    free: true,
  },
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function promptFromChat(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : []
  const parts = []
  for (const m of msgs) {
    if (!m || m.role !== "user") continue
    if (typeof m.content === "string") parts.push(m.content)
    else if (Array.isArray(m.content)) for (const c of m.content) if (c && c.type === "text" && typeof c.text === "string") parts.push(c.text)
  }
  return (parts.length ? parts[parts.length - 1] : "").trim()
}

function normalizeDetail(resp) {
  const d = resp?.data ?? resp
  return d?.data && typeof d.data === "object" && !Array.isArray(d.data) ? d.data : d
}

export async function waitForGeneration(cookie, worksId, opts = {}) {
  const deadline = Date.now() + (opts.timeoutMs || 600000)
  let last = null
  while (Date.now() < deadline) {
    if (opts.signal && opts.signal.aborted) return { ok: false, status: "aborted", data: last }
    const r = await fetchGeneration(cookie, worksId)
    if (r.ok) {
      last = normalizeDetail(r.data)
      const ps = Number(last?.pipelineStatus ?? last?.status)
      if (ps === 2) return { ok: true, status: "success", data: last }
      if (!Number.isFinite(ps) && last?.modelInfo?.geometryGenerationRsp?.glbUrl) return { ok: true, status: "success", data: last }
      if (last?.modelInfo?.errorCode) return { ok: false, status: "failed", data: last }
    }
    await sleep(opts.intervalMs || 2000)
  }
  return { ok: false, status: "timeout", data: last }
}

function resultText(worksId, outcome) {
  const item = outcome.data || {}
  const g = item?.modelInfo?.geometryGenerationRsp || {}
  const lines = [outcome.ok ? "腾讯混元3D 生成完成（任务 " + worksId + "）" : "腾讯混元3D 生成失败/超时（任务 " + worksId + "，状态 " + outcome.status + "）"]
  if (g.glbUrl) lines.push("GLB: " + g.glbUrl)
  if (g.fbxUrl) lines.push("FBX: " + g.fbxUrl)
  if (g.plyUrl) lines.push("PLY: " + g.plyUrl)
  if (g.imageUrl) lines.push("封面: " + g.imageUrl)
  if (!g.glbUrl) lines.push(JSON.stringify(item).slice(0, 6000))
  return lines.join("\n")
}

function chatCompletion(content, model) {
  return new Response(JSON.stringify({ id: "chatcmpl-" + Date.now().toString(36), object: "chat.completion", created: Math.floor(Date.now() / 1000), model: model || "text2ModelV3.6", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }), { status: 200, headers: { "content-type": "application/json; charset=utf-8" } })
}

function sseResponse(content, model) {
  const id = "chatcmpl-" + Date.now().toString(36)
  const created = Math.floor(Date.now() / 1000)
  const frame = (o) => "data: " + JSON.stringify(o) + "\n\n"
  const base = { id, object: "chat.completion.chunk", created, model: model || "text2ModelV3.6" }
  const text = frame({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] }) + frame({ ...base, choices: [{ index: 0, delta: { content }, finish_reason: null }] }) + frame({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "data: [DONE]\n\n"
  return new Response(text, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } })
}

export function createModelFetch(getAuth) {
  return async function hunyuanModelFetch(input, init = {}) {
    let body
    try { body = JSON.parse(init.body || "{}") } catch { return new Response("bad JSON body", { status: 400 }) }
    const auth = await getAuth()
    const cookie = String(auth?.key || "").trim()
    if (!cookie) return new Response("没有登录腾讯混元3D：请先在 Magpie 的 腾讯混元3D 账号登录里完成网页登录", { status: 401, headers: { "content-type": "text/plain; charset=utf-8" } })
    const prompt = promptFromChat(body)
    if (!prompt) return new Response("请在消息里写要生成的 3D 模型描述（prompt）", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } })
    const sub = await submitGeneration(cookie, prompt, { modelVersion: "v3.6", faceCount: 2000000 })
    if (!sub.ok) return new Response("腾讯混元3D 提交失败：" + (sub.error || "未知错误"), { status: sub.status || 502, headers: { "content-type": "text/plain; charset=utf-8" } })
    const outcome = await waitForGeneration(cookie, sub.worksId, { timeoutMs: 600000, intervalMs: 2000, signal: init.signal })
    const content = resultText(sub.worksId, outcome)
    return body.stream ? sseResponse(content, body.model) : chatCompletion(content, body.model)
  }
}
