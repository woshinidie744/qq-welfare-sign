/**
 * OIDB 协议层：protobuf 手写编解码 + SSO 包解包
 * 由原 Xposed 模块 main.java 逐函数移植：
 *   qaVarint/qaTag/qaCat/qaPutInt/qaPutBytes/qaPutStr  -> pb.*
 *   qaSignBody/qaQueryBody                            -> buildSignBody/buildQueryBody
 *   qaReadVarint/qaDecodeRange/qaValue/qaAdd          -> decodeRange
 *   qaUnpack                                          -> unpack
 */
import zlib from "node:zlib"

export const SVC_SIGN = "OidbSvcTrpcTcp.0x9e9a_0"
export const SVC_QUERY = "OidbSvcTrpcTcp.0x9e99_0"

export const ID_SIGN = 40602
export const ID_QUERY = 40601
export const SCENE = 3
export const FALLBACK_VER = "9.3.75"

/** 无符号 varint */
export function varint(value) {
  let v = Number(value) >>> 0
  if (Number(value) > 0xffffffff) v = Number(value)
  const out = []
  while (true) {
    const b = v & 0x7f
    v >>>= 7
    if (v) out.push(b | 0x80)
    else {
      out.push(b)
      break
    }
  }
  return Buffer.from(out)
}

export function tag(field, wireType = 0) {
  return varint(field * 8 + wireType)
}

export function pbInt(field, value) {
  return Buffer.concat([tag(field, 0), varint(value)])
}

export function pbBytes(field, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  return Buffer.concat([tag(field, 2), varint(b.length), b])
}

export function pbStr(field, str) {
  return pbBytes(field, Buffer.from(String(str), "utf8"))
}

/** 签到内层：1=scene 2=0 */
export function signInner() {
  return Buffer.concat([pbInt(1, SCENE), pbInt(2, 0)])
}

/** 查询内层：1=scene */
export function queryInner() {
  return pbInt(1, SCENE)
}

/** 外层 OIDB 请求体，与 Java qaSignBody/qaQueryBody 一致 */
export function buildBody(commandId, inner, ver = FALLBACK_VER) {
  return Buffer.concat([
    pbInt(1, commandId),
    pbInt(2, 0),
    pbInt(3, 0),
    pbBytes(4, inner),
    pbStr(6, "android " + ver)
  ])
}

function readVarint(buf, state, end) {
  let result = 0
  let shift = 0
  while (true) {
    if (state.pos >= end) throw new Error("eof")
    const c = buf[state.pos++] & 0xff
    result += (c & 0x7f) * Math.pow(2, shift)
    if ((c & 0x80) === 0) return result
    shift += 7
    if (shift > 63) throw new Error("varint too long")
  }
}

function isText(s) {
  if (!s) return false
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c === 0xfffd) return false
    if (c < 0x20 && c !== 0x0a && c !== 0x0d && c !== 0x09) return false
    if (c === 0x7f) return false
  }
  return true
}

const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true })

function decodeText(sub) {
  try {
    const s = TEXT_DECODER.decode(sub)
    return isText(s) ? s : ""
  } catch {
    return ""
  }
}

function addField(out, field, value) {
  const key = String(field)
  if (!(key in out)) {
    out[key] = value
    return
  }
  if (!Array.isArray(out[key])) out[key] = [out[key]]
  out[key].push(value)
}

function decodeValue(buf, start, end) {
  const sub = buf.subarray(start, end)
  if (!sub.length) return ""
  const nested = decodeRange(buf, start, end)
  const keys = Object.keys(nested)
  if (keys.length) {
    if (keys.length === 1 && keys[0] === "1" && typeof nested["1"] === "string") {
      return nested["1"]
    }
    return nested
  }
  return decodeText(sub)
}

/**
 * 通用 protobuf 解析，等价于 Java 的 qaDecodeRange
 * 返回普通对象，字段名为十进制字符串，重复字段自动变为数组
 */
export function decodeRange(buf, start = 0, end = buf.length) {
  const out = {}
  if (!buf || !Buffer.isBuffer(buf)) return out
  if (start < 0 || end > buf.length || start >= end) return out

  const state = { pos: start }
  let guard = 0

  while (state.pos < end) {
    if (++guard > 20000) break
    let tagValue
    try {
      tagValue = readVarint(buf, state, end)
    } catch {
      break
    }
    const field = Math.floor(tagValue / 8)
    const wireType = tagValue & 7
    if (field < 1 || field > 200000) break

    if (wireType === 0) {
      let v
      try {
        v = readVarint(buf, state, end)
      } catch {
        break
      }
      addField(out, field, v)
    } else if (wireType === 2) {
      let len
      try {
        len = readVarint(buf, state, end)
      } catch {
        break
      }
      const avail = end - state.pos
      if (len < 0 || len > avail) break
      const a = state.pos
      const z = a + len
      state.pos = z
      addField(out, field, decodeValue(buf, a, z))
    } else if (wireType === 5) {
      if (state.pos + 4 > end) break
      state.pos += 4
    } else if (wireType === 1) {
      if (state.pos + 8 > end) break
      state.pos += 8
    } else {
      break
    }
  }
  return out
}

/** 等价于 Java qaUnpack：gzip 解压 + 去掉 4 字节长度头 */
export function unpack(input) {
  let buf = Buffer.isBuffer(input) ? input : Buffer.from(input || [])
  for (let round = 0; round < 3 && buf.length > 2; round++) {
    let changed = false
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      try {
        buf = zlib.gunzipSync(buf)
        changed = true
      } catch {
        /* 保留原样 */
      }
    }
    if (buf.length > 4) {
      const len = buf.readUInt32BE(0)
      if (len === buf.length || len === buf.length - 4) {
        buf = buf.subarray(4)
        changed = true
      }
    }
    if (!changed) break
  }
  return buf
}

/** 把解码结果中的数字字段安全转成整数 */
export function toInt(v) {
  if (typeof v === "number") return v
  if (typeof v === "string" && /^\d+$/.test(v)) return Number(v)
  if (Array.isArray(v)) return toInt(v[0])
  return 0
}

/** 取第一个字段值 */
export function first(v) {
  return Array.isArray(v) ? v[0] : v
}

function collect(o, out) {
  if (o == null) return
  if (typeof o === "object") {
    for (const k of Object.keys(o)) collect(o[k], out)
  } else {
    const s = String(o)
    if (s.length) out.push(s)
  }
}

/** 奖励文本：优先取对象的 3 字段，否则整棵子树的所有文本 */
export function pickRewards(node) {
  if (node == null) return []
  const out = []
  if (Array.isArray(node)) {
    for (const n of node) out.push(...pickRewards(n))
    return out
  }
  if (typeof node === "object") {
    const t = node["3"]
    const first3 = first(t)
    if (typeof first3 === "string" && first3.length) return [first3]
    collect(node, out)
    return out
  }
  const s = String(node)
  return s.length ? [s] : []
}

export function joinRewards(list, sep = " · ") {
  return (list || []).filter((s) => s && String(s).length).join(sep)
}

/** yyyyMMdd */
export function todayKey(date = new Date()) {
  const p = (n) => String(n).padStart(2, "0")
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}`
}
