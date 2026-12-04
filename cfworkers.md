# Cloudflare Workers 联机接口

**Worker 的职责只有一个：把两个玩家连起来。** 它分配房间、分配 peer id、转发
WebRTC 的 SDP/ICE。**所有业务数据——配对包、对战帧——都走 `RTCDataChannel`，绝不
经过 Worker。**

```
       ┌────────── 只在握手期间 ──────────┐
玩家 A ─┤ WebSocket ──▶ Worker/DO ──▶ WebSocket ├─ 玩家 B
       └──────────────────────────────────┘
                    │
                    └─ 只转发 SDP / ICE，不转发业务数据

握手完成后：
玩家 A ◀══════════ RTCDataChannel ══════════▶ 玩家 B
```

## 为什么数据不能走 Worker

| | Worker 中转 | DataChannel 直连 |
| --- | --- | --- |
| 延迟 | 多一跳，跨境可能 +30–80ms | 双方之间最短路径 |
| 成本 | 每帧都在烧 Durable Object 的 CPU 时间和流量 | 免费 |
| 抖动 | WebSocket 是 TCP，丢包会阻塞后续帧 | 可配 unreliable / unordered |
| 扩展 | 一个房间的所有流量都压在单个 DO 实例上 | 天然分散 |

对战帧是 30Hz 的持续流量，必须直连。Worker 只在**建连的那几秒**被用到。

## 设计约束

1. **peer id 必须是数字。** `pair.js` 用 `ETid`（数字）当 Map 键，
   `formatRoomCode(peerId, verifyCode)` 把它格式化成 `0x` + 8 位十六进制 + 2 位校验码
   显示给玩家。Worker 必须分配 **1..4294967295** 的整数，不能用 UUID。
2. **业务数据 Worker 不解析。** `pair.js` 自己在字节流里写 `PacketType`
   （`RPC_REQUEST = 8` / `RPC_RESPONSE = 9`）。这些包现在走 DataChannel，Worker
   完全看不到，也不需要看到。
3. **信令是唯一穿过 Worker 的业务流量**，且只在建连时出现，之后应完全静默。

## 基础

```
Base:   https://<worker-domain>
Socket: wss://<worker-domain>/ws?token=...
```

全部 JSON，`Content-Type: application/json`。
鉴权 `Authorization: Bearer <token>`，token 由 `/findperson` 首次返回，客户端存
`localStorage.cfToken`。

错误统一：

```json
{ "error": { "code": "room_full", "message": "..." } }
```

| HTTP | code | 含义 |
| --- | --- | --- |
| 400 | `bad_request` | 缺字段或格式错误 |
| 400 | `invalid_code` | 房间码解析失败 |
| 401 | `unauthorized` | token 无效/过期 |
| 404 | `room_not_found` | 房间已回收 |
| 409 | `room_full` | 人数已满 |
| 429 | `rate_limited` | 请求过于频繁 |

## POST /findperson

一次调用完成"找人 + 进房"。有符合条件的空位就加入，没有就新建。

**服务端只做配对。** 请求里只有配对需要的字段；地图、队伍模式和玩家名都是
业务数据，连上 DataChannel 后由客户端用配对包（`skillbound.pairing.v2`）交换，
Worker 既不需要知道也不应该保存。

```json
{
  "mode": "2vs2",
  "capacity": 4,
  "create": true
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `mode` | 是 | `1vs1` / `2vs2` / `3vs3` / `4vs4` |
| `capacity` | 否 | 默认由 `mode` 推导（2/4/6/8） |
| `create` | 否 | 严格布尔 `true`：跳过匹配，直接新建**私有**房间。房间不会出现在其它 `/findperson` 的匹配候选里，只能用 `/join {code}` 加入。缺省/`false` 时行为不变 |

`create: true` 若带着仍有效的旧 token：服务端先 leave 旧房间、释放旧 code，
再用同一 token 建新房间，旧 socket 会收到 `1000 "left"`，客户端不要因此重连旧会话。

旧客户端还会带 `teamMode` / `battlefield` / `name`：请忽略这些字段（不要报错），
新客户端已经不再发送。

响应 `200`（加入已有房间）或 `201`（新建）：

```json
{
  "token": "eyJ...",
  "host": true,
  "you": { "peerId": 305419896, "verifyCode": 42, "team": "A", "host": true },
  "room": {
    "id": "k3n8x2qp4z",
    "code": "0x123456780A2A",
    "mode": "2vs2",
    "capacity": 4,
    "private": true,
    "createdAt": 1764700000000
  },
  "peers": [
    { "peerId": 2596069104, "team": "B", "ready": false }
  ]
}
```

- `you.peerId` — 数字，房间内身份，对局期间不变。
- `you.verifyCode` — 0–255，与 peerId 拼成玩家可见的房间码。
- `room.code` — `formatRoomCode()` 的输出，全大写。
- `peers` — **不含自己**。`peers[].name` 固定为 `"Player"`：服务端不再接收玩家名，
  客户端显示的名字来自 DataChannel 上的配对包。

## POST /join

用玩家可见的房间码加入。**不接受内部房间 id** —— 客户端不该知道那个。

```json
{ "code": "0x123456780A2A" }
```

响应 `200`，与 `/findperson` 同结构。房间不存在 `404`，满员 `409`，码不对
`400 invalid_code`。

## POST /leave

`Authorization` 头带 token。响应 `204`。房主离开时房间交给下一个 peer；房间空了
由 DO 自行销毁。

## GET /session

重连后恢复用。**这是客户端唯一会调用的"读"接口**，token 决定读哪个房间：

```json
{
  "room": { "mode": "2vs2", "capacity": 4 },
  "peers": [
    { "peerId": 305419896, "team": "A", "ready": true, "host": true }
  ]
}
```

房间已被回收时返回 `404 room_not_found`，客户端应重新 `/findperson`。

## GET /ice

```json
{
  "iceServers": [
    { "urls": "stun:stun.cloudflare.com:3478" },
    { "urls": "turn:turn.example.com:3478", "username": "...", "credential": "..." }
  ],
  "ttl": 3600
}
```

**这一步很重要**：对称 NAT 下 P2P 打不通，没有 TURN 就有一部分玩家永远连不上
（通常 5–15%）。既然坚持"数据不走 Worker"，退路只能是 TURN，而 TURN 按流量计费。

## WebSocket /ws

**只承载成员事件和信令。不转发任何业务数据。**

### 服务端 → 客户端

连上立刻发 `hello`：

```json
{
  "type": "hello",
  "peerId": 305419896,
  "host": true,
  "room": { "id": "...", "code": "0x...", "mode": "2vs2", "capacity": 4 },
  "peers": [{ "peerId": 2596069104, "team": "B", "ready": false }]
}
```

其余事件：

```json
{ "type": "peer-join",   "peer": { "peerId": 1, "team": "A", "ready": false } }
{ "type": "peer-leave",  "peerId": 1 }
{ "type": "peer-update", "peer": { "peerId": 1, "team": "B", "ready": true } }
{ "type": "room",        "room": { "mode": "2vs2", "capacity": 4 } }
{ "type": "signal",      "from": 2596069104, "data": { "sdp": "..." } }
{ "type": "signal",      "from": 2596069104, "data": { "candidate": "..." } }
{ "type": "error",       "code": "room_full", "message": "..." }
```

### 客户端 → 服务端

```json
{ "type": "signal", "to": 2596069104, "data": { "sdp": "..." } }
{ "type": "signal", "to": 2596069104, "data": { "candidate": "..." } }
{ "type": "team",   "team": "B" }
{ "type": "ready",  "ready": true }
{ "type": "start" }
{ "type": "ping" }
```

**没有 `data` 类型。** 业务数据一律走 DataChannel；往这条 socket 塞游戏帧，Worker
应直接丢弃或断开。

`start` 只允许房主发送，服务端广播 `{ "type": "room", "room": { "started": true } }`。

### 心跳

客户端每 25 秒 `{ "type": "ping" }`，服务端回 `{ "type": "pong", "t": ... }`。
60 秒无帧视为掉线，广播 `peer-leave`。

## Durable Object

一个房间一个实例，`idFromName(roomId)`。

**roomId 只存在于服务端。** 客户端只持有一个 token，Worker 用一张映射表
（KV 或 D1，`token -> roomId`）把它解析成 DO 的 `idFromName` 参数：

```js
const session = await env.SESSIONS.get(token, { type: "json" });
const id = env.ROOM.idFromName(session.roomId);
return env.ROOM.get(id).fetch(request);
```

这样服务端可以在不通知客户端的情况下换房（重开一局、合并空房），客户端不会
失联。同时房间 id 无法被枚举。

```
RoomDurableObject
  ├─ members: Map<peerId, { name, team, ready, joinedAt, socket }>
  ├─ addPeer(peerId, name)         // 分配 id、回 hello、广播 peer-join
  ├─ removePeer(peerId)            // 广播 peer-leave、房主转移或销毁
  ├─ relaySignal(from, to, data)   // 唯一的转发路径
  └─ alarm()                       // 60s 无活动 → 清理
```

**唯一允许的转发是 `signal`。** 想给转发加别的类型前先问一句：这个数据能不能走
DataChannel？能就走。

**peerId 分配**：`crypto.getRandomValues(new Uint32Array(1))`，避开 0 和已占用值。
不用自增，是因为房间回收后 id 复用会让旧客户端收到别人的包。

**Hibernation**：`state.acceptWebSocket(ws)` 让 DO 空闲时休眠，成员表存在
`ws.serializeAttachment()`。注意：只要有 `setInterval` 心跳 DO 就不会休眠并持续
计费——心跳用 alarm。

## 客户端如何使用

`src/net/index.js` 是控制面，`src/net/rtc.js` 是数据面，组合后对上层暴露两个全局：

```js
window.net   // 房间、成员、信令；send/broadcast 会转交给 rtc
window.rtc   // DataChannel：connect / send / broadcast / status / on
```

上层（`pair.js`、`battle.js`）只认这两个名字，不关心哪条路径。**配对包和对战帧都
从 `rtc` 出去。**

```js
const { room, you, peers } = await net.findPerson({ mode: "2vs2", name: "Player" });

// 有 peer 出现时，net 会自动对每个 peer 发 rtc.connect()，
// 信令经 Worker 转发；连接建立后 Worker 静默。
net.on("peer-join", ({ peer }) => …);

// 业务数据走 DataChannel，第一字节是 PacketType
net.send(bytes, peerId);
net.broadcast(bytes);
net.on("packet", ({ from, type, payload }) => …);
```

## 需要你确认的三件事

1. **域名**：`DEFAULT_BASE` 目前是占位符，改成你的 `*.workers.dev` 或自定义域。
2. **是否上 TURN**：决定对称 NAT 用户的可用性，也决定"数据完全不经过 Cloudflare"
   能否对所有人成立。
3. **`/findperson` 的幂等性**：重复调用应返回同一房间还是新开一个？建议按 token
   幂等，避免刷新页面把房间坐满。
