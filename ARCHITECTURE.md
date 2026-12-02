# 代码结构

这份文档解释每个文件做什么，重点在**联机**和**对战**两块。构建、部署、缓存清单见
[BUILD.md](BUILD.md)。

## 运行时拓扑

站点是"壳 + iframe"结构，不是单页应用：

```
/                      index.html ── 引导层（顶层窗口）
                          │  1. 打开 CacheStorage
                          │  2. 下载 flist.json 里的每个文件并校验 SHA256
                          │  3. 注册 sw.js
                          └─ 4. iframe.src = /home.html
                                     │
iframe 里的页面 ←────────────────────┘  home / login / dashboard / lang / pair / battle …
```

**为什么用 iframe**：页面之间是普通的多页跳转（`location.href = "login.html"`），
每次换页 iframe 重新加载，但顶层文档不变。所以音频、WebSocket 连接、调试面板
这些东西挂在顶层窗口，跨页面不会中断。iframe 通过 `src/js/runtime.js` 借用它们。

## 模块化

`src/js/*.js` 全部是 ES 模块，`src/pages/*.js` 是每页一个入口：

```
src/pages/battle.js
    import "../js/basic.js";
    import "../js/runtime.js";
    import "../js/translate.js";
    import "../js/battle-render.js";
    import "../js/battle.js";
```

导入顺序就是原来 `<script>` 的顺序，Rollup 保证这些副作用导入按序执行。
每个页面 HTML 只有一行：`<script type="module" src="/src/pages/<page>.js">`。

**跨文件引用怎么还能用**：这些文件的年代是"经典脚本共享全局作用域"，改成模块后
模块作用域是独立的。所以每个文件末尾追加了一段

```js
Object.assign(window, { wait, download, isWeChat, … });
```

把顶层声明重新挂回 `window`——模块里用裸标识符读 `window` 上的属性是合法的，
所以别的文件照旧能读到。

少数几个**会被重新赋值**的变量（`battle.js` 的 `selfState`、`mapWidth`、
`mapHeight`、`TILE_SIZE`）不能快照，改用 getter 绑定：

```js
Object.defineProperty(window, "selfState", {
  get: () => selfState,
  set: (value) => { selfState = value; },
  configurable: true,
});
```

`public/js/crypto.min.js` 是唯一的例外：第三方 UMD 库，必须作为经典脚本先加载，
打包会破坏它设置 `window.CryptoJS` 的方式。`runtime.js` 再把它桥接给 iframe。

## 每个文件

### 顶层（只有 `index.html` 加载）

| 文件 | 作用 |
| --- | --- |
| `index.html` | 引导层。缓存更新、哈希校验、注册 Service Worker，最后把 iframe 指向 `/home.html`。开发模式下（`%MODE% === "development"`）跳过预缓存和 SW。 |
| `public/sw.js` | Service Worker。文档请求走网络优先（否则更新后仍会跑旧引导页），其余资源缓存优先。 |
| `src/net/index.js` | **控制面。** Cloudflare Worker + Durable Object：房间、成员、WebRTC 信令、配对包中继。挂 `window.net`，接口见 [cfworkers.md](cfworkers.md)。 |
| `src/net/rtc.js` | **数据面。** 每个对手一条 `RTCDataChannel`，信令走 `net`。挂 `window.rtc`。 |
| `src/js/shell.js` | 调试面板：标题栏、标签页、日志条目、easytier 事件钩子。轮询等待 `window.easytier` 出现后订阅 `connected / disconnected / state / error / packet / peer-observed / scan-peer` 事件。 |
| `src/js/audioHandler.js` | 音频。顶层窗口创建 `AudioController`（一个循环播放的 `<audio>`），iframe 里创建 `AudioClient`，通过 `MessageChannel` 发 `audio-play / pause / seek / volume / mute` 指令。两边是同一个文件，靠 `window.top === window` 分支。 |
| `public/js/crypto.min.js` | 第三方 CryptoJS（110KB，UMD）。引导层用它算 SHA256 校验缓存文件，`runtime.js` 把它桥接给 iframe，`crypto.js` 依赖它。 |
| `src/js/crypto.js` | 自研密码学工具：`TOTP`（RFC 6238）、`SimpleAES`、`RSA_TOOL`、`generateRandomBase32Secret`。不是每页都加载，`signup.js` 用 `using("/js/crypto.js")` 按需注入。 |

### iframe 公共

| 文件 | 作用 |
| --- | --- |
| `src/js/runtime.js` | **12 行，但很关键。** 把顶层窗口的 `easytier`、`easytierWebRTC`、`CryptoJS`、`TOTP`、`SimpleAES`、`RSA_TOOL`、`shell` 复制到 iframe 的全局作用域，并转发 `RTCPeerConnection`。没有它，iframe 里的页面既连不上网也看不到调试面板。 |
| `src/js/basic.js` | 小工具：`wait(ms)`、`download()`、`copyToClipboard()`、`isWeChat()`、`isIE` 拦截、`showLoadingAnimation()`、`using(url)`（动态注入脚本）。 |
| `src/js/translate.js` | 读 `localStorage.lang`，没有就跳 `lang.html`；有就注入 `/lang/<code>.css`。 |

### 页面脚本

| 文件 | 作用 |
| --- | --- |
| `src/js/index.js` | 首页（`home.html`）：把"开始游戏"按钮接到登录/大厅跳转，播放 BGM。 |
| `src/js/login.js` | 只做跳转：已登录去大厅，未登录去注册。 |
| `src/js/signup.js` | 注册页：按需加载 `crypto.js`，生成 TOTP 密钥并展示。 |
| `src/js/dashboard.js` | 大厅：读用户/金币/体力，定时刷新，跳配对页。 |
| `src/js/lang.js` | 语言选择页：写入 `localStorage.lang`，切换样式表。 |
| `src/js/energy.js` | **孤儿文件**，没有任何页面加载它（曾对应一个不存在的 `energy.html`）。 |
| `src/js/pair.js` | **配对页**，见下节。 |
| `src/js/battle.js` | **对战页主逻辑**，见下节。 |
| `src/js/battle-render.js` | **对战页渲染**，见下节。 |

## 联机

### 传输层契约

应用只通过两个全局对象上网，其余代码不关心底层协议：

```js
window.net                      // 控制面，Cloudflare Worker + Durable Object
  findPerson({mode, teamMode, battlefield, name}) -> { room, you, peers }
  joinRoom(roomId, code) / leaveRoom() / getRoom(roomId) / getIce()
  connect()                     // 页面跳转后按 sessionStorage 里的房间恢复
  status() -> { connected, localPeerId, server, room, peerCount }
  send(bytes, peerId) / broadcast(bytes)     // 转交给 rtc，走 DataChannel
  on(name, fn) / off(name, fn)               // room / peer-join / peer-leave / packet / error

window.rtc                      // 数据面
  connect(peerId) / send(data, peerId) / broadcast(data)
  status() -> { openPeerIds }
  on(name, fn) / off(name, fn)               // open / message / close / error
```

完整接口（REST 路径、请求体、返回字段、WebSocket 事件表、Durable Object 结构）
写在 [cfworkers.md](cfworkers.md)。

**peer id 是数字**：Worker 给每个连接分配一个 1..4294967295 的整数 id。
`pair.js` 用它做 Map 键，并格式化成房间码（`0x` + 8 位十六进制 + 2 位校验码），
所以不能用 UUID。

**Worker 只转发信令**：配对包和对战帧全部走 `RTCDataChannel`，不经过 Worker。
Worker 的 WebSocket 只承载成员事件和 SDP/ICE，握手完成后应当完全静默。
原因见 [cfworkers.md](cfworkers.md)：延迟、TCP 队头阻塞、以及 Durable Object 的
CPU 计费都不允许把 30Hz 的对战帧塞进去。

### 消息信封

`battle.js` 把所有对战消息包成一个信封再发：

```
{ protocol: "skillbound.battle.v1", kind, payload, messageId, … }
```

`battleSend()` → `sendBattleEnvelope()` → `easytierWebRTC.send/broadcast()`。
收到时 `handleMessage()` 先按 `protocol` 过滤，再分派给 `handleMessage` 的具体分支。
`relayBattleEnvelope()` 会把某些消息转发给其他 peer，所以在 3 人以上时形成中继。

### 移动校验（反作弊设计）

因为是无权威服务器的 P2P，位置由玩家自己上报。`battle.js` 用一套投票机制兜底：

1. 收到别人的 `player_update` 后，`validateRemoteMovement()` 用
   **BFS 最短路**（`findShortestRoute`，跑在整数格子上）重新算一遍它能不能走到新位置；
2. 算出允许的距离上限，超出就判定为可疑；
3. 把判定作为一票广播出去（`recordMovementVote` / `receiveMovementVote`），
   达到阈值（`movementVoteThreshold()`）才采纳或拒绝。

这套校验能成立，**是因为移动在网格上是离散的**——整数运算跨浏览器结果一致。
一旦引入浮点物理，这个模型就不成立了（详见之前的分析）。

## 对战

### `battle.js` 的流程

```
init()                    → cacheDom / bindEvents / bindGamepadEvents / 读会话
connectBattleWebRTC()     → 等 window.easytier 就绪 → 连控制通道
                          → 订阅 easytierWebRTC 的 open/message/close/error
                          → 对每个对手 easytierWebRTC.connect(peerId)
applyInitialPlayers()     → 从 sessionStorage 取本局玩家
gameLoop(timestamp)       → requestAnimationFrame 主循环
```

主循环每帧做四件事：`pollGamepad()` → `updateSelfMovement(dt)` → `updateCamera()` →
`renderProjectiles()` / `renderEffects()`。

`updateSelfMovement()` 按 `BASIC_MOVE_SPEED` 积分位移，逐轴做格子碰撞
（`isBlockedByTile`），并且每 `SEND_INTERVAL_MS`（32ms，约 31Hz）把自己的位置
打包成 `player_update` 广播出去。

### 当前未完成的部分

- `gameLoop` 里调用的是 `renderProjectiles([])`——**弹道系统还没接上**，每帧清空白画布。
- `renderEffects()` 是空函数，只把统计清零。
- `Movement` 之外的战斗逻辑（伤害、血量结算）没有实现。

所以现在的对战页实际能跑的是"移动 + 同步 + 校验"，不是完整的战斗。

### `battle-render.js` 的渲染方式

混合方案，不是纯 canvas：

| 层 | 实现 |
| --- | --- |
| 地图瓦片 | `<canvas>` 2D，尺寸是 `mapWidth × TILE_SIZE`（100×32 = 3200px），启动时**只画一次** |
| 弹道 | 另一张同尺寸 `<canvas>`，每帧 `clearRect` 后重画 |
| 玩家 | **DOM `<div>`**，绝对定位，由 `renderPlayers()` 整层重建 |
| 镜头 | 不移动 canvas，而是给 `worldLayer` 加 `transform: translate(tx, ty)` |

`battle-render.js` 与 `battle.js` 是**互相引用**的：渲染层读 `battle.js` 里的
`dom`、`players`、`selfState`、`mapWidth`、`TILE_SIZE`；`battle.js` 调用渲染层的
`renderMap()`、`renderPlayers()`、`updateCamera()` 等。这是全局脚本时代的产物，
也是把它们改成 ES 模块时最麻烦的一点（循环依赖）。

已知的两个性能问题（还没修）：

1. `renderPlayers()` 每次玩家更新都 `innerHTML = ""` 整层重建，而更新频率是 31Hz；
2. `updateCamera()` 每帧调 `getBoundingClientRect()`，触发同步布局。

### `pair.js`：匹配

`PAIR_PROTOCOL = "skillbound.pairing.v2"`，自定义包类型：

| 值 | 名称 | 含义 |
| --- | --- | --- |
| 0 | `RequestPair` | 请求配对 |
| 1 | `RefusePair` | 拒绝 |
| 2 | `AcceptPair` | 接受 |
| 3 | `RedirectPair` | 转交给别人 |
| 4 | `UpdatePair` | 更新房间状态 |
| 5 | `StartBattle` | 开始对战 |
| 6 | `SyncPair` | 定期同步（`PEER_SYNC_INTERVAL_MS = 2500`） |
| 7 | `TeamChange` | 换队 |

流程：先 `pair.html` 页从 `runtime.js` 借用 `easytier`，连控制通道 →
`scanPeerIds()` 扫描附近 peer（`PUBLIC_SCAN_RADIUS = 256`）→ 用 `PacketType.RPC_REQUEST`
发配对请求 → 收集应答生成房间 → `StartBattle` 时跳到
`battle.html?matchId=…`。队伍分配走 `assignRandomTeams()`。

## 数据文件

| 文件 | 作用 |
| --- | --- |
| `flist.txt` | 预缓存清单，第一行版本名，之后一行一个路径/URL。构建的唯一输入。 |
| `public/dynamic.json` | 运行时配置（汇率、服务器地址、缓存版本号）。 |
| `public/maps/*.map` | 地图，纯文本按行字符：`A` 地面、`G` 草丛、`W` 水、`B` 阻挡。 |
| `public/maps/index.json` | 地图索引。 |
| `public/data/skills.json` | 技能数据。 |
| `public/lang/*.css` | 每个语言一份样式表，由 `translate.js` 按需注入，不是 JS 文案表。 |
