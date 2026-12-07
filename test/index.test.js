/**
 * 命令层自测：用桩件替换 yunzai 的 plugin 基类与 model 层，验证命令分发与权限
 * 用法：node test/index.test.js
 */
import assert from "node:assert"

const calls = { reply: [], sign: [], query: [] }
let fakeResult = { status: "success", rewards: "会员7天", message: "" }
let fakeSupports = true
let fakeQuery = "今日礼包"

class FakePlugin {
  constructor(opts) {
    this.opts = opts
  }
}

// 先注册钩子替换 import 解析，再动态 import index.js
const { registerHooks } = await import("node:module")
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("lib/plugins/plugin.js")) {
      return { url: "data:text/javascript,export default class {constructor(o){this.opts=o}}", shortCircuit: true }
    }
    if (specifier.endsWith("model/signer.js")) {
      return {
        url:
          "data:text/javascript," +
          encodeURIComponent(
            [
              "export function supportsOidb(){return globalThis.__FAKE_SUPPORTS__}",
              "export async function signWelfare(){return globalThis.__FAKE_SIGN_RESULT__}",
              "export async function queryTodayReward(){return globalThis.__FAKE_QUERY__}"
            ].join("\n")
          ),
        shortCircuit: true
      }
    }
    return nextResolve(specifier, context)
  }
})

globalThis.__FAKE_SUPPORTS__ = fakeSupports
globalThis.__FAKE_SIGN_RESULT__ = fakeResult
globalThis.__FAKE_QUERY__ = fakeQuery

const pluginPath = new URL("../index.js", import.meta.url).href
const mod = await import(pluginPath)
const Ctor = mod.QQWelfareSign || mod.default

let passed = 0
async function ok(name, fn) {
  await fn()
  passed++
  console.log("  ✔", name)
}

function newPlugin() {
  const p = new Ctor()
  p.cfg = { ...p.cfg, autoSign: false, allowAll: false, allowGroup: true, notifyMaster: false }
  p.startAutoSign = () => {}
  return p
}

function fakeEvent(over = {}) {
  const e = {
    isMaster: true,
    isGroup: false,
    bot: { uin: 10001 },
    replies: [],
    reply(msg) {
      e.replies.push(msg)
      calls.reply.push(msg)
      return Promise.resolve()
    },
    ...over
  }
  return e
}

console.log("== 命令与权限 ==")

await ok("规则表包含签到/查询/记录/帮助", () => {
  const p = newPlugin()
  const regs = p.opts.rule.map((r) => r.reg)
  assert.equal(p.opts.name, "QQ福利签到")
  assert.equal(regs.length, 4)
  assert.ok(regs[0].includes("签到"))
  assert.ok(regs[1].includes("查询"))
})

await ok("#福利签到 主人可用，回复成功文案", async () => {
  globalThis.__FAKE_SIGN_RESULT__ = { status: "success", rewards: "会员7天" }
  const p = newPlugin()
  const e = fakeEvent()
  await p.doSign(e)
  assert.equal(e.replies[0], "签到成功\n会员7天")
})

await ok("非主人被拒绝", async () => {
  const p = newPlugin()
  const e = fakeEvent({ isMaster: false })
  await p.doSign(e)
  assert.match(e.replies[0], /只有主人/)
})

await ok("allowAll 后非主人可用", async () => {
  globalThis.__FAKE_SIGN_RESULT__ = { status: "already", rewards: "体验卡" }
  const p = newPlugin()
  p.cfg.allowAll = true
  const e = fakeEvent({ isMaster: false })
  await p.doSign(e)
  assert.equal(e.replies[0], "今日任务已完成\n今日奖励：体验卡")
})

await ok("allowGroup=false 时群聊拒绝", async () => {
  const p = newPlugin()
  p.cfg.allowGroup = false
  const e = fakeEvent({ isGroup: true })
  await p.doSign(e)
  assert.match(e.replies[0], /私聊/)
})

await ok("协议端不支持时给出提示", async () => {
  globalThis.__FAKE_SUPPORTS__ = false
  const p = newPlugin()
  const e = fakeEvent()
  await p.doSign(e)
  assert.match(e.replies[0], /OIDB/)
  globalThis.__FAKE_SUPPORTS__ = true
})

await ok("失败结果带服务端文案", async () => {
  globalThis.__FAKE_SIGN_RESULT__ = { status: "fail", message: "操作频繁，请稍后再试" }
  const p = newPlugin()
  const e = fakeEvent()
  await p.doSign(e)
  assert.equal(e.replies[0], "签到失败\n操作频繁，请稍后再试")
})

await ok("#福利查询 输出今日奖励", async () => {
  globalThis.__FAKE_QUERY__ = "今日礼包"
  const p = newPlugin()
  const e = fakeEvent()
  await p.doQuery(e)
  assert.equal(e.replies[0], "今日福利奖励：今日礼包")
})

await ok("#福利帮助 输出帮助文本", async () => {
  const p = newPlugin()
  const e = fakeEvent()
  await p.doHelp(e)
  assert.match(e.replies[0], /#福利签到/)
})

await ok("并发锁生效：进行中再次触发提示", async () => {
  const p = newPlugin()
  p.locked = true
  const e = fakeEvent()
  await p.doSign(e)
  assert.match(e.replies[0], /进行中/)
})

console.log(`\n全部通过：${passed} 项`)
