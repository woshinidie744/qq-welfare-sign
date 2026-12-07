import assert from "node:assert"
import zlib from "node:zlib"
import { signWelfare, queryTodayReward, supportsOidb } from "../model/signer.js"
import { pbInt, pbBytes, pbStr, buildBody, decodeRange, unpack, todayKey } from "../model/oidb.js"

let passed = 0
async function ok(name, fn) {
  await fn()
  passed++
  console.log("  ✔", name)
}

/** 模拟 icqq Client：sendUni 返回指定 payload，并记录收到的请求 */
function mockBot(responder) {
  return {
    uin: 10001,
    apk: { ver: "9.3.75" },
    sent: [],
    async sendUni(cmd, body, timeout) {
      this.sent.push({ cmd, body: Buffer.from(body), timeout })
      return responder(cmd, Buffer.from(body))
    },
    pickFriend() {
      return { sendMsg: async () => {} }
    }
  }
}

const wrap = (inner) => Buffer.from(pbBytes(4, inner))

console.log("== 业务层 ==")

await ok("supportsOidb 识别 sendUni / sendOidbSvcTrpcTcp", () => {
  assert.equal(supportsOidb(mockBot(() => Buffer.alloc(0))), true)
  assert.equal(supportsOidb({ sendOidbSvcTrpcTcp: () => {} }), true)
  assert.equal(supportsOidb({}), false)
})

await ok("签到成功 + 一次补查奖励", async () => {
  const today = todayKey()
  const bot = mockBot((cmd, body) => {
    const req = decodeRange(body)
    if (cmd === "OidbSvcTrpcTcp.0x9e9a_0") {
      assert.equal(req["1"], 40602)
      assert.equal(req["4"]["1"], 3)
      assert.equal(req["6"], "android 9.3.75")
      return wrap(Buffer.concat([pbInt(1, 0), pbInt(2, 1)]))
    }
    if (cmd === "OidbSvcTrpcTcp.0x9e99_0") {
      return wrap(
        Buffer.concat([pbInt(1, 3), pbBytes(6, Buffer.concat([pbStr(2, today), pbBytes(4, pbStr(3, "今日礼包"))]))])
      )
    }
    throw new Error("unexpected cmd " + cmd)
  })
  const r = await signWelfare(bot, { timeoutSec: 15 })
  assert.equal(r.status, "success")
  assert.equal(r.rewards, "今日礼包")
  assert.equal(bot.sent.length, 2)
})

await ok("已签到：status=already，丢弃网络补查", async () => {
  const bot = mockBot(() =>
    wrap(Buffer.concat([pbInt(1, 1), pbInt(2, 0), pbStr(3, "会员体验卡")]))
  )
  const r = await signWelfare(bot)
  assert.equal(r.status, "already")
  assert.equal(r.rewards, "会员体验卡")
  assert.equal(bot.sent.length, 1)
})

await ok("错误码 34 -> 明确失败文案", async () => {
  const bot = mockBot(() => wrap(Buffer.concat([pbInt(3, 34), pbStr(5, "频繁")])))
  const r = await signWelfare(bot, { queryReward: false })
  assert.equal(r.status, "fail")
  assert.match(r.message, /频繁/)
})

await ok("gzip + 长度头响应可正常解析", async () => {
  const inner = Buffer.concat([pbInt(1, 0), pbInt(2, 1), pbBytes(3, pbStr(3, "压缩礼物"))])
  const gz = zlib.gzipSync(wrap(inner))
  const withHead = Buffer.concat([Buffer.from([0, 0, 0, gz.length]), gz])
  const bot = mockBot(() => withHead)
  const r = await signWelfare(bot, { queryReward: false })
  assert.equal(r.status, "success")
  assert.equal(r.rewards, "压缩礼物")
})

await ok("网络异常转成中文提示", async () => {
  const bot = mockBot(() => {
    throw new Error("packet timeout (seq: 1)")
  })
  const r = await signWelfare(bot)
  assert.equal(r.status, "fail")
  assert.match(r.message, /超时/)
})

await ok("查询今日奖励命中当天条目", async () => {
  const today = todayKey()
  const bot = mockBot(() =>
    wrap(
      Buffer.concat([
        pbInt(1, 3),
        pbBytes(6, Buffer.concat([pbStr(2, "20000101"), pbBytes(4, pbStr(3, "旧礼包"))])),
        pbBytes(6, Buffer.concat([pbStr(2, today), pbBytes(4, pbStr(3, "新礼包"))]))
      ])
    )
  )
  assert.equal(await queryTodayReward(bot), "新礼包")
})

await ok("查询无当天条目返回空串", async () => {
  const bot = mockBot(() => wrap(Buffer.concat([pbInt(1, 3), pbBytes(6, Buffer.concat([pbStr(2, "20000101"), pbBytes(4, pbStr(3, "旧礼包"))]))])))
  assert.equal(await queryTodayReward(bot), "")
})

console.log(`\n全部通过：${passed} 项`)