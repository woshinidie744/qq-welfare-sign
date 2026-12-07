/**
 * QQ 福利签到 —— trss-yunzai 插件
 * 协议：OIDB 0x9e9a_0（签到） / 0x9e99_0（查询今日奖励）
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import plugin from "../../lib/plugins/plugin.js"
import { SVC_SIGN, SVC_QUERY } from "./model/oidb.js"
import { signWelfare, queryTodayReward, supportsOidb } from "./model/signer.js"

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))
const CONFIG_FILE = path.join(PLUGIN_DIR, "config", "config.json")
const RECORD_FILE = path.join(PLUGIN_DIR, "data", "records.json")

const DEFAULT_CONFIG = {
  /** 每天自动签到 */
  autoSign: true,
  /** 自动签到时间 HH:mm（服务器本地时区） */
  autoSignTime: "08:30",
  /** 自动签到后私聊通知主人 */
  notifyMaster: true,
  /** 允许非主人使用（签名用的是机器人账号，默认关闭） */
  allowAll: false,
  /** 允许在群里使用 */
  allowGroup: true,
  /** 签到后补查今日奖励 */
  queryReward: true,
  /** 单次请求超时（秒） */
  timeoutSec: 15,
  /** 最多保留多少条签到记录 */
  maxRecords: 60
}

function log(...args) {
  try {
    if (global.logger && typeof global.logger.mark === "function") {
      global.logger.mark(...args)
    } else {
      console.log(...args)
    }
  } catch {
    console.log(...args)
  }
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"))
  } catch {
    return fallback
  }
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8")
  } catch (err) {
    log("[QQ福利签到] 写入失败", file, err.message)
  }
}

function loadConfig() {
  const saved = readJson(CONFIG_FILE, null)
  if (!saved) {
    writeJson(CONFIG_FILE, DEFAULT_CONFIG)
    return { ...DEFAULT_CONFIG }
  }
  return { ...DEFAULT_CONFIG, ...saved }
}

function pad(n) {
  return String(n).padStart(2, "0")
}

function nowText(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function todayText(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
}

function statusLine(result) {
  switch (result.status) {
    case "already":
      return result.rewards ? [`今日任务已完成`, `今日奖励：${result.rewards}`] : [`今日任务已完成`, `明天再来`]
    case "success":
      return result.rewards ? [`签到成功`, result.rewards] : [`签到成功`, `奖励已到账`]
    case "fail":
      return [`签到失败`, result.message]
    default:
      return [`签到完成`, result.rewards || result.message || ``]
  }
}

function pickBot(e) {
  if (e && e.bot) return e.bot
  if (global.Bot) return global.Bot
  return null
}

function masterList(bot) {
  try {
    const cfg = (bot && bot.config) || {}
    let master = cfg.master || []
    if (!master || !master.length) {
      const gb = global.yunzai || global.Bot
      master = (gb && gb.config && gb.config.master) || []
    }
    return Array.isArray(master) ? master : [master].filter(Boolean)
  } catch {
    return []
  }
}

export class QQWelfareSign extends plugin {
  constructor() {
    super({
      name: "QQ福利签到",
      dsc: "QQ福利任务签到（OIDB 0x9e9a / 0x9e99），支持每日自动签到",
      event: "message",
      priority: -50,
      rule: [
        { reg: "^#?(QQ)?福利(签到|打卡|领取)$", fnc: "doSign" },
        { reg: "^#?(QQ)?福利(查询|查看|奖励)$", fnc: "doQuery" },
        { reg: "^#?(QQ)?福利(记录|日志)$", fnc: "doRecords" },
        { reg: "^#?(QQ)?福利(签到)?帮助$", fnc: "doHelp" }
      ]
    })
    this.cfg = loadConfig()
    this.locked = false
    this.timer = null
    // 延迟到下一轮事件循环再挂定时器，避免插件加载阶段阻塞/报错
    setTimeout(() => {
      try {
        this.startAutoSign()
      } catch (err) {
        log("[QQ福利签到] 自动签到初始化失败", err && err.message)
      }
    }, 3000)
  }

  allowed(e) {
    if (this.cfg.allowAll) return true
    if (e.isMaster) return true
    return false
  }

  guard(e) {
    if (!this.cfg.allowGroup && e.isGroup) {
      e.reply("请私聊使用福利签到")
      return false
    }
    if (!this.allowed(e)) {
      e.reply("只有主人可以使用福利签到（改 config/config.json 的 allowAll 可开放）")
      return false
    }
    return true
  }

  async doSign(e) {
    if (!this.guard(e)) return true
    const bot = pickBot(e)
    if (!supportsOidb(bot)) {
      e.reply("当前协议端不支持 OIDB 请求，请使用 icqq 协议登录")
      return true
    }
    if (this.locked) {
      e.reply("上一次签到还在进行中，请稍候")
      return true
    }
    this.locked = true
    try {
      const result = await signWelfare(bot, {
        timeoutSec: this.cfg.timeoutSec,
        queryReward: this.cfg.queryReward
      })
      const [title, detail] = statusLine(result)
      await e.reply(`${title}${detail ? `\n${detail}` : ""}`)
      this.addRecord({ uin: bot.uin, time: nowText(), status: result.status, text: detail })
      return true
    } finally {
      this.locked = false
    }
  }

  async doQuery(e) {
    if (!this.guard(e)) return true
    const bot = pickBot(e)
    if (!supportsOidb(bot)) {
      e.reply("当前协议端不支持 OIDB 请求，请使用 icqq 协议登录")
      return true
    }
    const reward = await queryTodayReward(bot)
    e.reply(reward ? `今日福利奖励：${reward}` : "今天还没查到奖励，可能是任务暂未上线")
    return true
  }

  async doRecords(e) {
    if (!this.allowed(e)) {
      e.reply("只有主人可以查看签到记录")
      return true
    }
    const list = readJson(RECORD_FILE, [])
    if (!Array.isArray(list) || !list.length) {
      e.reply("暂无签到记录")
      return true
    }
    const lines = list.slice(0, 10).map((r) => `${r.time}  ${r.status}${r.text ? `  ${r.text}` : ""}`)
    e.reply(["最近签到记录：", ...lines].join("\n"))
    return true
  }

  async doHelp(e) {
    e.reply(
      [
        "QQ福利签到",
        "",
        "#福利签到 —— 领取今日福利",
        "#福利查询 —— 查看今日奖励内容",
        "#福利记录 —— 查看最近签到记录（主人）",
        "#福利帮助 —— 本帮助",
        "",
        `自动签到：每天 ${this.cfg.autoSignTime}（config/config.json 可改）`
      ].join("\n")
    )
    return true
  }

  addRecord(record) {
    const list = readJson(RECORD_FILE, [])
    const arr = Array.isArray(list) ? list : []
    arr.unshift(record)
    const max = Number(this.cfg.maxRecords) || 60
    writeJson(RECORD_FILE, arr.slice(0, max))
  }

  startAutoSign() {
    if (!this.cfg.autoSign) return
    const schedule = () => {
      const [hh, mm] = String(this.cfg.autoSignTime || "08:30")
        .split(":")
        .map((x) => Number(x))
      const now = new Date()
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh || 8, mm || 30, 0, 0)
      if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
      const delay = next.getTime() - now.getTime()
      this.timer = setTimeout(async () => {
        try {
          await this.autoSign()
        } catch (err) {
          log("[QQ福利签到] 自动签到异常", err && err.message)
        } finally {
          schedule()
        }
      }, delay)
      if (this.timer && typeof this.timer.unref === "function") this.timer.unref()
      log(`[QQ福利签到] 下次自动签到：${nowText(next)}`)
    }
    schedule()
  }

  async autoSign() {
    const bot = global.Bot
    if (!bot || !supportsOidb(bot)) {
      log("[QQ福利签到] 自动签到跳过：Bot 未登录或协议端不支持 OIDB")
      return
    }
    if (this.locked) return
    this.locked = true
    try {
      const result = await signWelfare(bot, {
        timeoutSec: this.cfg.timeoutSec,
        queryReward: this.cfg.queryReward
      })
      const [title, detail] = statusLine(result)
      log(`[QQ福利签到] 自动签到：${title} ${detail || ""}`)
      this.addRecord({
        uin: bot.uin,
        time: nowText(),
        status: `auto:${result.status}`,
        text: detail
      })
      if (this.cfg.notifyMaster) {
        for (const uin of masterList(bot)) {
          try {
            const friend = bot.pickFriend(uin)
            await friend.sendMsg(`QQ福利签到：${title}${detail ? `\n${detail}` : ""}`)
          } catch {
            /* 推送失败忽略 */
          }
        }
      }
    } finally {
      this.locked = false
    }
  }
}

export { SVC_SIGN, SVC_QUERY }
