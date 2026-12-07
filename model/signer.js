/**
 * 业务层：调用 OIDB 领取/查询接口
 * 对应 Java 的 qaSendRaw / qaSign / qaQueryTodayReward
 */
import {
  SVC_SIGN,
  SVC_QUERY,
  ID_SIGN,
  ID_QUERY,
  FALLBACK_VER,
  buildBody,
  signInner,
  queryInner,
  decodeRange,
  unpack,
  toInt,
  first,
  pickRewards,
  joinRewards,
  todayKey
} from "./oidb.js"

/** 当前客户端协议端是否支持发 OIDB 包 */
export function supportsOidb(bot) {
  if (!bot) return false
  return (
    typeof bot.sendUni === "function" ||
    typeof bot.sendPacket === "function" ||
    typeof bot.sendOidbSvcTrpcTcp === "function"
  )
}

function clientVersion(bot) {
  try {
    if (bot.apk && bot.apk.ver) return bot.apk.ver
    if (bot.version && typeof bot.version === "string") return bot.version
  } catch {
    /* ignore */
  }
  return FALLBACK_VER
}

/**
 * 发送一个 OIDB 请求，返回已解包的响应 Buffer
 * @param {any} bot icqq Client
 * @param {string} cmd 服务命令
 * @param {number} commandId OIDB 命令号
 * @param {Buffer} inner 内层 protobuf
 * @param {number} timeoutSec 超时秒数
 */
export async function callOidb(bot, cmd, commandId, inner, timeoutSec = 15) {
  if (!bot) throw new Error("bot 未就绪")
  if (typeof bot.sendUni === "function") {
    const body = buildBody(commandId, inner, clientVersion(bot))
    const payload = await bot.sendUni(cmd, body, timeoutSec)
    return unpack(Buffer.from(payload))
  }
  if (typeof bot.sendPacket === "function") {
    const body = buildBody(commandId, inner, clientVersion(bot))
    const payload = await bot.sendPacket("Uni", cmd, body)
    return unpack(Buffer.from(payload))
  }
  if (typeof bot.sendOidbSvcTrpcTcp === "function") {
    const innerResp = await bot.sendOidbSvcTrpcTcp(cmd, inner)
    return unpack(Buffer.from(innerResp))
  }
  throw new Error("当前协议端不支持 OIDB 请求")
}

/** 拆外层 OIDB 响应：字段 3=错误码，4=内层 body，5=错误文本 */
function unwrapInner(buf) {
  const rsp = decodeRange(buf, 0, buf.length)
  const inner = rsp["4"]
  if (inner && typeof inner === "object") {
    return { code: toInt(rsp["3"]), errMsg: first(rsp["5"]) || "", inner }
  }
  // 没有外层结构，说明返回的就是内层 body（sendOidbSvcTrpcTcp 分支已剥掉外层）
  return { code: 0, errMsg: "", inner: rsp }
}

/** 内层 body 里的失败提示（字段 5），可能直接是字符串或嵌套结构 */
function innerErrorText(inner) {
  if (!inner || typeof inner !== "object") return ""
  const v = first(inner["5"])
  if (typeof v === "string" && v.length) return v
  if (v && typeof v === "object") {
    for (const k of Object.keys(v)) {
      const s = first(v[k])
      if (typeof s === "string" && s.length && !/^\d+$/.test(s)) return s
    }
  }
  return ""
}

function describeError(code) {
  if (code === 0) return ""
  const table = {
    1: "请求参数错误",
    34: "操作频繁，请稍后再试",
    48: "需要重新登录",
    1000: "服务繁忙",
    1100: "客户端身份校验失败，请升级协议端版本",
    1101: "请求被拒绝",
    100000: "接口已下线"
  }
  return table[String(code)] || `服务端返回错误码 ${code}`
}

/**
 * 查询今日奖励文本
 * @returns {Promise<string>} 无数据返回空串
 */
export async function queryTodayReward(bot, timeoutSec = 8) {
  let buf
  try {
    buf = await callOidb(bot, SVC_QUERY, ID_QUERY, queryInner(), timeoutSec)
  } catch {
    return ""
  }
  const { inner, code } = unwrapInner(buf)
  if (code !== 0 || !inner) return ""

  const listNode = inner["6"]
  if (!listNode) return ""
  const list = Array.isArray(listNode) ? listNode : [listNode]
  const today = todayKey()

  for (const item of list) {
    if (!item || typeof item !== "object") continue
    const day = first(item["2"])
    if (String(day === undefined || day === null ? "" : day) !== today) continue
    const reward = item["4"]
    if (reward && typeof reward === "object") {
      const txt = first(reward["3"])
      if (typeof txt === "string" && txt.length) return txt
      const texts = pickRewards(reward)
      if (texts.length) return joinRewards(texts)
    } else if (typeof reward === "string" && reward.length) {
      return reward
    }
  }
  return ""
}

/**
 * 在签到响应的内层 body 中定位奖励文本（等价 Java qaRewards + qaCollect）
 * Java 的兜底是遍历整棵子树再拼文本，但那样会把 1/2 这类状态位也当成奖励，
 * 这里做过滤：跳过纯数字、跳过状态字段 1/2/5。
 */
async function locateRewards(inner) {
  const out = []
  const walk = (o, key) => {
    if (o == null) return
    if (typeof o === "object") {
      for (const k of Object.keys(o)) walk(o[k], k)
      return
    }
    const s = String(o)
    if (!s.length) return
    if (/^\d+$/.test(s)) return
    if (key === "1" || key === "2" || key === "5") return
    out.push(s)
  }
  walk(inner, null)
  return joinRewards(out)
}

/**
 * 执行签到
 * @returns {Promise<{status:'done'|'already'|'success'|'fail'|'unknown', rewards:string, message:string, code:number, errMsg:string}>}
 */
export async function signWelfare(bot, { timeoutSec = 15, queryReward = true } = {}) {
  let buf
  try {
    buf = await callOidb(bot, SVC_SIGN, ID_SIGN, signInner(), timeoutSec)
  } catch (err) {
    const msg = String(err && err.message ? err.message : err)
    let friendly = "网络异常，请稍后再试"
    if (/timeout|超时|timed out/i.test(msg)) friendly = "网络超时，请稍后再试"
    else if (/not online|未登录/i.test(msg)) friendly = "账号未在线，请稍后再试"
    return { status: "fail", rewards: "", message: friendly, code: -1, errMsg: msg }
  }

  const { code, errMsg, inner } = unwrapInner(buf)
  if (!inner) {
    return { status: "fail", rewards: "", message: "数据异常", code, errMsg }
  }

  const already = toInt(inner["1"])
  const ok = toInt(inner["2"])
  const failText = innerErrorText(inner)
  const failed = (code !== 0 || !!failText) && already !== 1 && ok !== 1

  let rewards = ""
  if (!failed) {
    rewards = joinRewards(pickRewards(inner["3"]))
    if (!rewards) rewards = await locateRewards(inner)
    if (!rewards && queryReward) {
      rewards = await queryTodayReward(bot).catch(() => "")
    }
  }

  if (code !== 0) {
    return { status: "fail", rewards: "", message: describeError(code) || "签到失败", code, errMsg }
  }
  if (already === 1) return { status: "already", rewards, message: "今日任务已完成", code, errMsg }
  if (failed) {
    return { status: "fail", rewards: "", message: failText || "签到失败，请稍后再试", code, errMsg }
  }
  if (ok === 1 || rewards) {
    return { status: "success", rewards, message: "签到成功", code, errMsg }
  }
  return { status: "unknown", rewards, message: "签到完成", code, errMsg }
}
