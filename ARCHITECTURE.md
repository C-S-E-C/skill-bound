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
| `index.html` | 引导层。缓存更新、哈希校验、注册 Service Worker，最后把 iframe 指向 `/home.html`。开发模式下（`%MODE% === "development"`）跳过预缓存和 SW。清单超过 48 个文件时下载/校验切到 12 并发并改用汇总日志（贴图预缓存后清单有 1145 项）。 |
| `public/sw.js` | Service Worker。文档请求走网络优先（否则更新后仍会跑旧引导页），其余资源缓存优先。 |
| `src/net/index.js` | **控制面。** Cloudflare Worker + Durable Object：房间、成员、WebRTC 信令、配对包中继。挂 `window.net`，接口见 [cfworkers.md](cfworkers.md)。 |
| `src/net/rtc.js` | **数据面。** 每个对手一条 `RTCDataChannel`，信令走 `net`。负责帧编解码、按 peer 的延迟探测（`latency` 事件 / `rtc.latency(peerId)`）。挂 `window.rtc`。 |
| `src/net/codec.js` | **线格式。** 一字节帧类型 + 载荷；大载荷走 gzip（`CompressionStream`），延迟探测走独立的 13 字节二进制帧。 |
| `src/js/shell.js` | 调试面板：标题栏、标签页、日志条目、联机事件钩子。轮询等待 `window.net` 出现后订阅 `connected / disconnected / state / error / packet / peer-observed / peer-join / peer-leave / room` 事件。 |
| `src/js/audioHandler.js` | 音频。顶层窗口创建 `AudioController`（一个循环播放的 `<audio>`），iframe 里创建 `AudioClient`，通过 `MessageChannel` 发 `audio-play / pause / seek / volume / mute` 指令。两边是同一个文件，靠 `window.top === window` 分支。 |
| `public/js/crypto.min.js` | 第三方 CryptoJS（110KB，UMD）。引导层用它算 SHA256 校验缓存文件，`runtime.js` 把它桥接给 iframe，`crypto.js` 依赖它。 |
| `src/js/crypto.js` | 自研密码学工具：`TOTP`（RFC 6238）、`SimpleAES`、`RSA_TOOL`、`generateRandomBase32Secret`。不是每页都加载，`signup.js` 用 `using("/js/crypto.js")` 按需注入。 |

### iframe 公共

| 文件 | 作用 |
| --- | --- |
| `src/js/runtime.js` | **12 行，但很关键。** 把顶层窗口的 `net`、`rtc`、`CryptoJS`、`TOTP`、`SimpleAES`、`RSA_TOOL`、`shell` 复制到 iframe 的全局作用域，并转发 `RTCPeerConnection`。没有它，iframe 里的页面既连不上网也看不到调试面板。 |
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
| `src/battle/engine.js` | 对战引擎入口：地图加载、物理/渲染的粘合层。 |
| `src/battle/physics.js` | **Rapier 2D**：瓦片碰撞体、角色控制器、固定步长。 |
| `src/battle/view.js` | **PixiJS**：瓦片池、玩家精灵、相机、调试线。 |

## 联机

### 传输层契约

应用只通过两个全局对象上网，其余代码不关心底层协议：

```js
window.net                      // 控制面，Cloudflare Worker + Durable Object
  findPerson({mode, capacity?}) -> { room, you, peers }
  join(code) / leave() / getIce() / session()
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

**服务端只做配对**：`findPerson` / `join` 只带 `mode`、`capacity`、房间码，
地图、队伍模式和玩家名都通过 `skillbound.pairing.v2` 配对包在 DataChannel 上
交换，Worker 不保存这些字段。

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

`battleSend()` → `sendBattleEnvelope()` → `rtc.send/broadcast()`（走 DataChannel）。
收到时 `handleMessage()` 先按 `protocol` 过滤，再分派给 `handleMessage` 的具体分支。
`relayBattleEnvelope()` 只转发定向消息（`relay: true`）且最多一跳（`hops < 1`）：
广播本身已经到达每个打开的通道，再中继一次等于把 8 人局的流量放大 6 倍——这正是之前
"延迟高"的主因之一。

### 数据面线格式（`src/net/codec.js`）

每条 `RTCDataChannel` 消息都是一个帧：`[帧类型 1B][载荷]`。

| 帧类型 | 值 | 含义 |
| --- | --- | --- |
| `DATA_JSON` | 0x80 | UTF-8 JSON（对战信封） |
| `DATA_BINARY` | 0x81 | 不透明字节（配对包） |
| `DATA_JSON_GZIP` | 0x82 | gzip 后的 JSON |
| `DATA_BINARY_GZIP` | 0x83 | gzip 后的字节 |
| `PING` / `PONG` | 0x84 / 0x85 | 8 字节 float64 UTC 毫秒 + 4 字节序号 |

帧类型都在 0x80 以上，和载荷里的 `net.PacketType`（0..15）不可能冲突；收到裸 JSON
字符串或裸 `PacketType` 开头的二进制时按旧协议兼容处理，滚动发布时新旧客户端可以互
通。

**gzip 是"按体积"触发的**：`CompressionStream` 是异步 API，对 30~50Hz 的小包做压缩
等于用一整个微任务 + worker 往返换几十字节，反而增加延迟。所以默认只压缩
≥256 字节的载荷（`localStorage.netGzipThreshold` 可调，`localStorage.netGzip = "0"`
可整体关闭），典型收益是 8 人 `game_state` 快照 773B → 242B。真正压延迟的是下面
的位置帧：8 字节二进制，同步发送，不走 gzip。

压缩是异步的，所以每个 peer 有一条"压缩发送链"保证相对顺序；小帧在链空闲时同步写出，
不会被排队。

### 延迟显示

`rtc.js` 每秒给每个 peer 发一个 `PING`，载荷是**本机 `Date.now()` 的 UTC 时间戳**；
对端原样回显成 `PONG`，发送方用自己收到回显的 `Date.now()` 相减：

```
rtt     = Date.now() - at      // 只用到发送方一个时钟
one-way = rtt / 2              // 界面上显示的单向延迟
```

这样做而不是"各发各的时间戳互减"，是因为两台设备的墙钟可能差几小时——只有一个时钟
参与运算时，结果天然免疫时钟偏差。EWMA 平滑后连同抖动（RFC 3550 式）和丢包率一起
通过 `latency` 事件抛出；`battle.js` 把它映射到玩家 id，画在角色名牌下方（F3 面板里
还有 rtt / jitter / loss 明细和 `收到/发出` 的探测计数），shell 面板的连接卡片也会显示一行。

对端连续 5 次不回 `PONG` 时，快照会带上 `stale: true`：名牌显示灰色 `?`、F3 写明
"peer may be an older build"、shell 卡片显示 "did not answer probes"，控制台只告警一次。
这条是给**混合版本**准备的——旧客户端不认识 0x84 帧，会静默丢弃，没有这个标记时
"没有延迟数字"看起来像功能坏了。

### 移动校验（反作弊设计）

因为是无权威服务器的 P2P，位置由玩家自己上报。`battle.js` 用一套投票机制兜底：

1. 收到别人的位置帧后，`validateRemoteMovement()` 先按**真实经过时间**（距上一条的间隔，
   上限 250ms）算出允许距离；直线距离在允许范围内就直接通过，绝大多数包走到这里；
2. 只有超出时才用 **BFS 最短路**（`findShortestRoute`，跑在整数格子上，半径 6 格）复核；
   原先是每个包都跑一次全图 BFS，4v4 时每秒上千次，是主要的帧时间开销之一；
3. 把判定作为一票广播出去（`recordMovementVote` / `receiveMovementVote`），
   达到阈值（`movementVoteThreshold()`）才采纳或拒绝。
4. 去重集合（`validatedMoveMessages` / `seenBattleMessages` / `movementResults`）
   都有容量上限并 FIFO 淘汰：50Hz 下一个无上限的 `Set` 一局能涨到上百万条。

这套校验能成立，**是因为移动在网格上是离散的**——整数运算跨浏览器结果一致。
一旦引入浮点物理，这个模型就不成立了（详见之前的分析）。

## 对战

### `battle.js` 的流程

```
init()                    → cacheDom / createBattleEngine / loadMap / bindEvents
connectBattleWebRTC()     → 等 window.net 就绪 → 恢复房间会话
                          → 订阅 rtc 的 open/message/close/error
                          → 对每个对手 rtc.connect(peerId)
applyInitialPlayers()     → 从 sessionStorage 取本局玩家
gameLoop(timestamp)       → requestAnimationFrame 主循环
```

主循环每帧：`pollGamepad()` → `updateSelfMovement(dt)` → 战斗/资源/爆破计时更新 →
`engine.render(dt, selfState, hiddenPlayerIds, bombOverlay)`。

`updateSelfMovement()` 只负责把输入方向交给 Rapier 的角色控制器，再把物理位置
写回 `selfState`；每 `SEND_INTERVAL_MS`（20ms，50Hz）把自己位置编码成 **8 字节二进制
帧**（`0xC1 | flags | x u16 | y u16 | seq u16`）广播出去，方向变化时立即补发一帧、停下
时再补一帧（`moving: false`），所以按下方向键不会先等一个发送周期。早期版本是
~450 字节的 JSON 信封、31Hz：现在帧率更高、带宽反而更低。碰撞、滑墙和边界都由物理
层完成，不再手写逐轴 `isBlockedByTile` 判定。

### 对战引擎（`src/battle/`）

| 层 | 实现 |
| --- | --- |
| 地图瓦片 | PixiJS `Sprite` 池，只保留视口内（含 1 格余量）的瓦片，相机跨格时重建 |
| 爆破标记 | `bombLayer`（特效之上）：已安置炸弹画读秒标记、携带者头顶画“持弹”标记，标记按 key 池化复用 |
| 玩家 | PixiJS `Container`（角色贴图 + 名字 + 延迟标签），远端位置按 45ms 快照缓冲插值/短时外推，超过 320px 视为传送；隐藏目标整棵容器不绘制 |
| 特效 | 独立 `fxLayer`（玩家之上）：施法时播放该技能的六帧 96px 特效图，播完自动销毁 |
| 镜头 | 平移世界容器（`world.position`），本地玩家仍由 DOM 自绘、固定在屏幕中心 |
| 物理 | Rapier 2D：每行连续实心瓦片合并成一个 cuboid，再补四面边界墙 |
| 玩家碰撞 | `KinematicCharacterController`，半径 14，固定 1/60s 步长，最多补 5 步/帧 |
| 调试 | F3 的路线直接画在 Pixi `Graphics` 层上，不再有独立的 debug canvas |

`selfState` 仍是联机协议看到的位置来源；服务器下发的位置只有偏离超过 12px 才会
`teleportIfFar()` 纠正，避免回声把本地移动拉回去。出生点会先做"圆形碰撞体是否
压墙"的检查，必要时螺旋搜索最近的空位，防止角色卡在墙里动不了。

**依赖体积**：`@dimforge/rapier2d-compat` 把 wasm 以 base64 内联，`battle.js`
产物约 3.7MB（gzip 1.4MB）。如果以后要压体积，可换非 compat 的
`@dimforge/rapier2d`（独立 .wasm）或用动态 `import()` 拆包。

### 草丛可见性与施法特效

对战页现在会**真的隐藏草丛里的敌人**，并按 1–8 键**播放所选角色该技能的特效**。

- 可见性：`battle.html` 先加载 `public/live/visibility.js`（挂 `globalThis.GrassVision`），
  `battle.js` 的 `updateVisibility()` 每帧用地图字符算 `terrainAt`（`G→grass`、`B→wall`、`W→water`，其余地面），
  以本队为观者调用 `GrassVision.isVisible()`，把不可见的敌方 id 放进 `hiddenPlayerIds`；
  `engine.render(dt, self, hidden)` → `view.render()` 把对应玩家整棵容器设为不可见（位置采样照常跑，
  复现时不跳变，也不补画隐藏期间的轨迹）。自己与队友永远可见；离开草地立即重新判定。
- 揭示：暂时没有镜子/试纸等揭示技能，`reveals` 数组留好接口——把 `world = {time, terrainAt, reveals}` 
  交给 `isVisible()` 即可（`selftest-battle-visibility.mjs` 已覆盖揭示到期与压平草格）。
- 施法表现：`castSkill(slot)` 查 catalog 得到技能、按 `cooldown_s[0]` 记冷却、广播
  `skill_cast {playerId, championId, skillId, slot, x, y, angle}`（大范围广播，无需中继），
  自己与所有 peer 用 `championSkillFxUrl()` 取 `champions/<id>/fx/<skill>_lv1.webp`（576×96 六帧、80ms/帧）
  在世界坐标播放；施法者对本方不可见时不画（打草不暴露位置）。技能栏冷却用 `is-cooling` 遮罩 + 剩余秒数。
- 个人资源条：`battle.html` 先加载 `./hud/resources.js` 与 `./hud/hud-view.js`。`潮量/砂量/金币`
  三个元素的角色在技能栏上方按 `design/hud.json` 渲染资源条（`HudView.meter`），按 1–8 施放时
  先经 `HudResources.actions()/apply()` 扣/得资源；资源不足的技能槽加 `is-unfunded` 压暗并提示原因。
  其余元素的角色不显示资源条，只按冷却。资源只在本地结算（和特效一样，P2P 下没有权威）。
  多形态技能（如点射/蓄力）目前只取该槽第一个可用起手，子菜单没有暴露。
- 网络边界：这是 **P2P 网状**，没有服务端权威；隐藏只是本地不画，防不了作弊客户端。
  素材包的正式建议（服务端按接收方过滤）要在有权威服务器后才成立。

### 当前未完成的部分

- 弹道/持续特效没接：现在只有"按一下放一段六帧特效"，`public/live/dynamic-fx.js`（PixelFX，
  按世界坐标生成链/带状/区域指令）仍是参考实现，需要事件系统驱动（起手/命中/结束阶段）。
- 战斗逻辑（伤害、血量、死亡）没有实现；技能只广播表现，不结算数值。
- `public/hud/` 只接了个人资源条；敌人头顶血条/药色标记、场上物件（火种/幼苗/正负极钉）还没接，
  需要战斗结算事件（命中/死亡/状态到期）才能驱动。`hud-view.js` 的 `enemyVisible` 回调可接 `GrassVision` 但没接。

所以现在的对战页能跑的是"选角 + 移动 + 同步 + 校验 + 草丛可见性 + 施法表现 + 个人资源条"，不是完整的战斗。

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

流程：先 `pair.html` 页从 `runtime.js` 借用 `net`，恢复房间会话 →
`scanPeerIds()` 扫描附近 peer（`PUBLIC_SCAN_RADIUS = 256`）→ 用 `PacketType.RPC_REQUEST`
发配对请求 → 收集应答生成房间 → `StartBattle` 时跳到
`battle.html?matchId=…`。队伍分配走 `assignRandomTeams()`。

### 选角阶段（pick）

配对完成、全员 WebRTC 通道就绪之后，先进入**选角**，确认完才进 3-2-1 倒计时。
选角是 `battle.html` 里的浮层，不新开页面——省掉第二次 WebRTC 握手。

- **协议**（`src/battle/champion-pick.js`，走既有 battle DataChannel）：
  `champion_pick`（选人）、`champion_confirm`（确认）、`champion_sync`（快照，发给新连上的 peer）、
  `champion_start`（全员确认后由首个完成的客户端广播）。
- **规则**：同一角色只能一人持有；未确认的选人冲突按 **peerId 小者胜**，
  两端用同一规则收敛，不依赖到达顺序；已确认的选人锁定，不会被抢；
  本地被抢会清空选择并提示重选。`isComplete()` = 每个 peer 都选了且都确认了。
- **状态机**：见 `src/battle/champion-pick.js`（`selectLocal` / `confirmLocal` / `applyRemotePick` /
  `applySnapshot` / `finish`），纯逻辑、无 DOM，`scripts/selftest-champion-pick.mjs` 覆盖 8 个场景。
- **接线**（`src/js/battle.js`）：`beginChampionPick()` 在 `finishNetHandoff()` 与无对端回退两处触发；
  拉 `/data/skill-catalog.json` 后建 `championPickState.machine`，卡片可选/确认；
  收到全员完成（自己判定或 `champion_start`）后把 peerId 映射成 playerId 写入 `championByPlayer`，
  再广播 `game_start` 并开始倒计时。
- **技能跟随角色**：`renderSkillSlots()` 用 `champions/<id>/icons/<skill>_lv1.webp` 填 8 格技能栏
  （槽位就是 catalog 的 `slot` 1–8，8 号为终极技）。掉/捡技能机制已移除，等级从 Lv.1 起。
- **角色贴图**：`src/battle/view.js` 读 `champions/<id>/character/walk.webp`（4 列 × 8 行 × 64px，
  行序 N/NE/E/SE/S/SW/W/NW），按移动方向选行、110ms 循环 4 帧，停下用首帧；加载失败保留原圆形。

### 战斗计算（技能伤害 / 倒地 / 救援）

技能即武器：没有独立普攻，施放 `castSkill(slot)` 时用 `src/battle/combat.js` 的纯函数结算。

- **数值**：伤害取 catalog `damage_sample.values[0]`（Lv.1；四级数值已在表里），
  治疗/增益类 `damages_enemies:false`、伤害为 0。生命取 `base_stats.max_hp`（900–1580）。
- **命中形状**：`line/wall/trail`（射线+半宽）、`cone`（90° 扇面）、`self/circle`（半径）、
  `target`（最近敌人）、`bounce`（最近敌人后按 6 格链到最多 4 个）、`placed/teleport`（落点小圆）。
- **结算**：施放者本地先算命中，把 `hits:[{id,amount,crit}]` 随 `skill_cast` 广播；每个客户端按同一形状
  本地重算**验算**（不一致只写日志），但自己是否被命中以施放者 claim 为准——连续暴击只有施放者知道。
  连续命中第 4 次暴击 ×2、落空清零。
- **倒地 / 死亡 / 复活**：HP 归零 → 倒地 30s（不能移动/施放/被命中）；队友在 1 格内**站定按住 F 8s**
  救起（回 40% 血）；无人救援则阵亡，10s 后回出生点满血复活。技能不可掉落，死亡不掉技能。
  状态走 `damage` / `rescued` 消息同步，远端按消息更新血条与倒地表现。
- **表现**：`view.js` 头顶血条（绿→黄→红）、伤害飘字（暴击金色加大）、倒地/死亡半透明；
  `engine.showDamage()` 透传。`scripts/selftest-combat.mjs` 覆盖 20 个命中/暴击场景。
- **限制**：草丛隐身只挡渲染、不挡伤害；范围/伤害的等级切换还没做 UI，统一按 Lv.1；冷却也用 Lv.1 秒数。

### 5v5 双向爆破（`?mode=bomb`）

`battle.html?mode=bomb`（或 `demolition`）开启爆破模式；不加参数仍是原来的自由对局，
所以两种玩法共用同一个页面和网络层。组队页选 5 VS 5 时 `pair.js` 的 `startBattle()`
会自动带上 `mode=bomb`（`teamSize()` 上限已放到 5）。

- **规则状态机**：`src/battle/bomb-mode.js` 是纯函数（不碰 DOM、不自己计时），
  时长集中在 `BOMB_RULES`：安置 5s、拆除 10s、引爆 60s、对局 8min、复活 12s、
  拆除后 12s 回台座；命中判定“恰好拆完算成功”（`clock <= fuseEndsAt`）。
  `scripts/selftest-bomb-mode.mjs` 覆盖 33 个场景（拾取/掉落/水中挪位/安置/加时/
  拆除/回台座/先爆先赢/同时爆平局/8 分钟判平）。
- **基地与台座**：`public/maps/bases.json` 给每张图配 `spawn`（出生室，仅本队可进）
  与 `plant`（安置区）两个 5×5 区域；台座 = 出生室中心，复活点也改到这里。
  敌人闯进出生室会被 `updateSelfMovement` 退回原位置，且在出生室内不能施法。
- **交互（F）**：优先级 放下 → 拾取 → 开始安置 → 开始拆除。安置/拆除都是“按住读条”，
  松开 F、移动、阵亡、被打断都会清零；拆除要求 1.6 格内且连线无实墙。
- **同步**：只广播离散动作 `bomb_event`（`pickup`/`drop`/`plant`/`defuse`/`end`），
  接收端用同一个状态机重放。所有时间都传“持续时间”而不是绝对时间戳，
  因为各端 `battleClock` 不同步；先到引爆时刻的客户端广播 `end`，避免各端显示不同胜负。
- **HUD 与表现**：`#mode-bar`（对局时钟、目标提示、双方炸弹倒计时）、`#bomb-prompt`
  （交互读条）、`#bomb-banner`（安置/拆除/爆炸提示）；`view.js` 在 `bombLayer` 上
  画已安置炸弹的读秒标记和携带者的“持弹”标记（敌人被草丛隐藏时标记也隐藏）。
- **限制**：普通伤害不打断安拆（规则页首测设定）；复活时间 12s 只对爆破模式生效；
  团灭不判负，胜负只看基地是否被炸。

## 数据文件

| 文件 | 作用 |
| --- | --- |
| `flist.txt` | 预缓存清单，第一行版本名，之后一行一个路径/URL。构建的唯一输入。 |
| `public/dynamic.json` | 运行时配置（汇率、服务器地址、缓存版本号）。 |
| `public/maps/*.map` | 地图，纯文本按行字符：`A` 地面、`G` 草丛、`W` 水、`B` 阻挡。100 行 × 100 字符，行宽必须一致；作者附在末尾的署名行（`MAP BY ...`）按元数据忽略，不会变成第 101 行。 |
| `public/maps/index.json` | 地图索引。 |
| `public/maps/bases.json` | 爆破模式的出生室与安置区：每张图 `A/B` 各 `spawn`/`plant`，`[x, y, w, h]`（格）。缺配置时 `battle.js` 会扫 5×5 全可走块兜底。 |
| `public/data/skill-catalog.json` | **角色技能表（唯一来源）**：15 角色 × 8 技能（`slot` 1–8，8 号为终极技），每个技能四级数值、冷却、范围、`shape`、`blend`、`mechanics`/`details`/`audit`/`growth`/`terrain`/`team_*`，以及角色生命/移速/`glossary`。2.0 起用 `slot` 取代旧 `ultimate` 字段；3.0 每个技能新增 `fx_binding`（特效挂点/阶段）、`world_fx`（世界表现说明），部分技能有 `vision_effect`（草丛/叶幕可见性），与 `design/fx-bindings.json` 对应。sb1.0 只调了 `rock_guardian` 的 `quarry_split`（`blend: normal`，`audit.fx` 改为地裂缝描述），并新增 `design/preview-camera.json`（图鉴演练镜头）。 |
| `public/data/skills.json` | 旧版"15 元素 × 5 技能"设计表（来自 `玩法.md`），保留作设计参考，**不再是角色技能来源**。 |
| `public/champions/` | 15 个角色素材包，全部**无损 WebP**：`<id>/character/{walk.webp,idle/*.webp}`、`icons/` 32 张、`fx/` 32 张、`champion.json`；`index.json` 是选人顺序。每个角色 74 个文件，共 1110 个（758KB）。格式见 [change_effects.md](change_effects.md)。 |
| `preview.html`（根目录） | 图鉴：切角色/技能、对比四级、范围标尺、反复看特效。开发工具，双击打开，不参与构建。 |
| `public/hud/` | 局内状态 HUD：`atlas.webp`+`atlas.json`（96×32，12 帧）、`icons/` 12 张 16×16 无损 WebP、`hud.json` 配置、`hud-view.js` / `resources.js` / `world.js` / `hud.css`（以 `<script>` 方式加载，挂到 `window.HudResources` / `HudWorld` / `HudView`）。3.0 的 `world.js` 训练场只绘制本队已揭示的敌人（`enemyVisible` 可注入 `GrassVision.isVisible`）。 |
| `public/live/` | 特效/可见性实现：**`visibility.js` 已接入 battle（草丛遮蔽）**；`dynamic-fx.js`（PixelFX，按世界坐标生成链/带状/区域绘制指令）、`quarry.js`（地裂线几何，需在 `dynamic-fx.js` 之前加载）、`skill-playback.js`（图鉴用施放 storyboard，仅离线演示、不结算数值）与 `fx-parts.webp`+`fx-parts.json`（96×96 六帧粒子图集）仍是参考实现，尚未接入战斗；`arena-fixtures.js`/`fixture-geometry.js`/`grass-scenarios.js` 是练习用场景；`接入说明.md`/`草丛接入.md` 是规则文档。 |
| `design/` | 出包说明与设计数据：`README.txt` / `validation.txt` / `skill-catalog.json`（源）/ `hud.json` / `terrain-rules.json` / `art-review.json` / `team-balance.json` / `fx-bindings.json`（120 招的阶段/挂点/可见条件）/ `preview-camera.json` / `preview-pixel-audit.json`。 |
| `scripts/check-champion.mjs` | 素材包校验器：PNG 走逐格像素检查（空帧/安全边/步态/八边形/强度曲线），WebP 走尺寸/格式/结构检查；两种模式都校验 catalog 字段。 |
| `scripts/png-to-webp.py` | 把角色贴图无损转成 WebP（逐像素比对），供交付时转码。 |
| `public/lang/*.css` | 每个语言一份样式表，由 `translate.js` 按需注入，不是 JS 文案表。 |
