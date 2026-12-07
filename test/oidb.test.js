/**
 * 协议自测：不联网，验证 OIDB 组包/解包、奖励提取与签到结果判定
 * 用法：node test/oidb.test.js
 */
import assert from "node:assert"
import zlib from "node:zlib"

import {
  ID_SIGN,
  ID_QUERY,
  SVC_SIGN,
  SVC_QUERY,
  buildBody,
  signInner,
  queryInner,
  decodeRange,
  unpack,
  pbInt,
  pbBytes,
  pbStr,
  pickRewards,
  joinRewards,
  todayKey
} from "../model/oidb.js"

let passed = 0
function ok(name, fn) {
  fn()
  passed++
  console.log("  ✔", name)
}

console.log("== 编解码 ==")

ok("签到请求体 = 1:40602 2:0 3:0 4:{1:3,2:0} 6:'android x'", () => {
  const body = buildBody(ID_SIGN, signInner(), "9.3.75")
  const rsp = decodeRange(body)
  assert.equal(rsp["1"], 40602)
  assert.equal(rsp["2"], 0)
  assert.equal(rsp["3"], 0)
  assert.equal(rsp["4"]["1"], 3)
  assert.equal(rsp["4"]["2"], 0)
  assert.equal(rsp["6"], "android 9.3.75")
})

ok("查询请求体 = 1:40601 4:{1:3}", () => {
  const rsp = decodeRange(buildBody(ID_QUERY, queryInner(), "9.3.75"))
  assert.equal(rsp["1"], 40601)
  assert.equal(rsp["4"]["1"], 3)
})

ok("varint 大数与多字节长度正确", () => {
  const big = 300000
  const buf = pbInt(5, big)
  assert.equal(decodeRange(buf)["5"], big)
  const payload = Buffer.alloc(200, 0x61)
  const rsp = decodeRange(pbBytes(4, payload))
  assert.equal(rsp["4"], "a".repeat(200))
})

ok("重复字段自动变为数组", () => {
  const buf = Buffer.concat([pbStr(3, "第一档"), pbStr(3, "第二档")])
  const rsp = decodeRange(buf)
  assert.deepEqual(rsp["3"], ["第一档", "第二档"])
})

ok("长度头 + gzip 双层解包", () => {
  const inner = Buffer.concat([pbInt(1, 1), pbStr(2, "今日已领")])
  const gz = zlib.gzipSync(inner)
  const withHead = Buffer.concat([Buffer.from([0, 0, 0, gz.length]), gz])
  const out = unpack(withHead)
  assert.deepEqual(decodeRange(out), { "1": 1, "2": "今日已领" })
})

console.log("== 结果判定 ==")

ok("已签到结果：1:1 2:0 3:'VIP体验卡'", () => {
  const inner = Buffer.concat([pbInt(1, 1), pbInt(2, 0), pbStr(3, "VIP体验卡")])
  const rsp = decodeRange(pbBytes(4, inner))
  const node = rsp["4"]
  assert.equal(node["1"], 1)
  assert.equal(joinRewards(pickRewards(node["3"])), "VIP体验卡")
})

ok("签到成功结果：1:0 2:1 3:{3:'会员7天'}", () => {
  const reward = pbStr(3, "会员7天")
  const inner = Buffer.concat([pbInt(1, 0), pbInt(2, 1), pbBytes(3, reward)])
  const node = decodeRange(pbBytes(4, inner))["4"]
  const rewards = joinRewards(pickRewards(node["3"]))
  assert.equal(rewards, "会员7天")
})

ok("错误码字段 3 非零可识别", () => {
  const rsp = decodeRange(Buffer.concat([pbInt(2, 3), pbInt(3, 34), pbStr(5, "频繁")]))
  assert.equal(rsp["3"], 34)
  assert.equal(rsp["5"], "频繁")
})

ok("查询列表按今日 yyyyMMdd 匹配奖励", () => {
  const today = todayKey()
  const yesterday = "20200101"
  const itemToday = Buffer.concat([
    pbStr(2, today),
    pbBytes(4, pbStr(3, "今日礼包"))
  ])
  const itemOld = Buffer.concat([pbStr(2, yesterday), pbBytes(4, pbStr(3, "昨日礼包"))])
  const inner = Buffer.concat([
    pbInt(1, 3),
    pbBytes(6, itemToday),
    pbBytes(6, itemOld)
  ])
  const rsp = decodeRange(pbBytes(4, inner))
  const list = rsp["4"]["6"]
  assert.equal(list.length, 2)
  assert.equal(list[0]["2"], today)
  assert.equal(list[0]["4"]["3"], "今日礼包")
})

ok("协议常量与 Java 源一致", () => {
  assert.equal(SVC_SIGN, "OidbSvcTrpcTcp.0x9e9a_0")
  assert.equal(SVC_QUERY, "OidbSvcTrpcTcp.0x9e99_0")
  assert.equal(ID_SIGN, 40602)
  assert.equal(ID_QUERY, 40601)
})

console.log(`\n全部通过：${passed} 项`)
