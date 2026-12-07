# QQ福利签到 · trss-yunzai 插件

由工作区里的 Xposed 模块 `QQ福利签到/main.java`（Android，插件 id `atror_QQ福利签到-9178-114514`，版本 1.0.3）移植而来。
协议不变：**OIDB `0x9e9a_0`（签到） / `0x9e99_0`（查询今日奖励）**，protobuf 手写编解码逐函数照搬。

## 一、安装

```bash
# 1. 把整个目录放进 trss-yunzai 的 plugins 目录
cd /path/to/trss-yunzai/plugins
cp -r /path/to/qq-welfare-sign .

# 2. 重启（或发 #重启）
node app
```

要求：

- trss-yunzai 使用 **icqq** 协议端登录（`sendUni` / `sendPacket` / `sendOidbSvcTrpcTcp` 任一个存在即可，插件会自动选）。
- Node ≥ 18（用了 `node:test`、`TextDecoder`、ESM）。
- 无第三方依赖，不用 `pnpm add`。

## 二、命令

| 命令 | 说明 | 权限 |
| --- | --- | --- |
| `#福利签到` / `#QQ福利签到` / `#福利打卡` | 领取今日福利 | 主人（`allowAll` 可放开） |
| `#福利查询` / `#福利奖励` | 查今日奖励内容 | 同上 |
| `#福利记录` | 最近 10 条签到记录 | 主人 |
| `#福利帮助` | 帮助 | 所有人 |

签到走的是**机器人账号**，所以默认只有主人能触发，避免群友把机器人账号的福利一天领完。

## 三、配置 `config/config.json`

插件首次加载会自动生成，改完 `#重启` 生效。

```json
{
  "autoSign": true,          // 每天自动签到
  "autoSignTime": "08:30",   // 自动签到时间 HH:mm（服务器时区）
  "notifyMaster": true,      // 自动签到结果私聊主人
  "allowAll": false,         // 是否允许非主人使用
  "allowGroup": true,        // 是否允许群聊触发
  "queryReward": true,       // 签到响应没带奖励时补查 0x9e99
  "timeoutSec": 15,          // 单次请求超时（秒）
  "maxRecords": 60           // 记录条数上限
}
```

签到记录写在 `data/records.json`。

## 四、目录结构

```
qq-welfare-sign/
├── index.js              插件入口：命令规则、权限、定时自动签到（trss loader 只认 index.js 里的 plugin 类）
├── model/
│   ├── oidb.js           protobuf 编码/解码、gzip+长度头解包、奖励提取
│   └── signer.js         OIDB 请求发送、签到判定、今日奖励查询
├── config/config.json    配置
├── test/                 离线自测（不发真实请求）
└── package.json
```

## 五、移植对照表

| main.java | 插件 |
| --- | --- |
| `qaVarint/qaTag/qaCat/qaPutInt/qaPutBytes/qaPutStr` | `model/oidb.js` 的 `varint/tag/pbInt/pbBytes/pbStr` |
| `qaSignBody()` | `buildBody(ID_SIGN=40602, signInner())` |
| `qaQueryBody()` | `buildBody(ID_QUERY=40601, queryInner())` |
| `qaReadVarint/qaAdd/qaDecodeRange/qaValue` | `decodeRange()` |
| `qaUnpack()` | `unpack()` |
| `qaPickRewards/qaCollect/qaRewards` | `pickRewards/joinRewards/locateRewards` |
| `qaQueryTodayReward()` | `queryTodayReward()` |
| `qaSign()` + `qaSetStatus` | `signWelfare()` + `statusLine()` |
| `qaSendRaw()`（Xposed 反射注入 MSF） | `callOidb()`（走 icqq `sendUni`，无需反射） |
| `qaMenu/qaShowDialog` 原生弹窗 | 聊天命令 + 定时任务 |

## 六、自测

```bash
npm test            # 或分步：
node test/oidb.test.js     # 编解码 / 解包 / 奖励提取（10 项）
node test/signer.test.js   # 发送链路与签到判定，mock bot（8 项）
node test/index.test.js    # 命令分发、权限、并发锁（10 项，桩掉 plugin 基类）
```

全部离线，不需要登录 QQ。

## 七、常见问题

- **提示「当前协议端不支持 OIDB 请求」**：当前 Bot 不是 icqq 客户端（例如走 OneBot11 转发）。需要在 trss-yunzai 里用 icqq 登录。
- **错误码 1100 / 1101**：客户端版本校验，改 `model/oidb.js` 里的 `FALLBACK_VER`（默认 `9.3.75`，icqq 会优先用 `bot.apk.ver`）。
- **返回「今日任务已完成」但没奖励文本**：说明签到接口 1 字段=1，此时会补查 `0x9e99` 拿奖励文案。
- **自动签到没执行**：检查 `global.Bot` 是否在线（`#状态`），以及 `config.json` 的 `autoSign`/`autoSignTime`；日志前缀 `[QQ福利签到]`。