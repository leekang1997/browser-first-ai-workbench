# 70 个 DSH 标签，电脑越来越卡：一次只改浏览器的排查与修复

> 一句话结论：**真正让电脑卡的，不一定是服务端，也不一定是你以为的那个动画；先看“谁在唤醒几十个浏览器 renderer”。**
>
> 这次我们没关标签、没重启 Chrome、没动远程 DSH 服务，只改了一个本地 Chrome 扩展，最后定位到：**自己的定时扫描把 74 个 DSH 标签每 60 秒集体唤醒一次**。

---

## 一、目标与约束

场景：本地 Linux 工作站上长期开着 280 多个浏览器标签，其中约 74 个是 DSH Web 工作区。每个工作区占一个独立本地 origin（`127.0.0.5:5300-5499` 的独立端口），再通过 SSH 多车道隧道转到远程 DSH 服务。

目标不是“省一点内存”，而是：

1. 后台的 DSH 标签**不要持续实时渲染**：不点开时，让远程任务继续跑，浏览器不要每秒刷新；
2. **点开时能看到最新结果**，不要求手动刷新；
3. 用户明确约束：**不关闭标签、不移动标签、不重启 Chrome、不触碰远程 DSH 服务端**；
4. 只允许在浏览器侧解决。

这四条约束决定了方案必须是：**标签保留、页面可休眠、点开自动重载**，而不是“少开几个标签”。

---

## 二、现象与数据

2026-12-15 凌晨的现场：

| 指标 | 实测 |
|---|---|
| Chrome 进程 | 约 190 个（其中 renderer 约 168 个） |
| Chrome RSS | 51.4 GB |
| 系统内存 | 45 GB，可用仅剩约 5 GB |
| swap | 已用 35 GB |
| 浏览器标签 | 283 个，其中 DSH 约 74 个 |
| load average | 17–44 / 20 线程 |

Chrome Task Manager 里排在前面的不是某个陌生进程，而是 **DSH / ChatGPT / Gemini 的活动标签**，单个 20–64% CPU。更关键的证据是：

- **DSH 标签的 Network 列是 0**，CPU 却很高；
- 不是“某个标签在下载”，而是**本地大量页面自己在跑 JavaScript / 动画 / 定时器**；
- 另一个独立 Chrome（IPv6 profile）里还在放 B 站视频，但这是另一份 CPU。

所以问题有两层：

1. **历史问题：DSH 前端空闲动画 + 每秒 tick**
   - 旧版 `.turnStatus` 用 `background-position` 动画 + `background-clip: text`，每帧重绘整段对话层；
   - 再叠加 `setInterval(tick, 1e3)`，每秒 `setState`；
   - 2026-12-13 用 Chrome 扩展注入 `animation: none` 后，load 曾从 21.78 降到 3.90，但**内存仍然爆**。
2. **结构问题：70 个 DSH 标签 = 70 个独立 renderer**
   - 每个工作区一个 origin，内存不共享；
   - 一个标签页面约 300–450 MB，70 个就是 20 GB+；
   - Chrome 开了 11 天没重启，渲染器越积越多。

---

## 三、第一版“浏览器侧休眠”：方向对了，但实现埋了雷

第一版扩展（`dsh-no-anim`）做了两件事：

1. **CSS 关动画**：`* { animation: none !important; transition: none !important; }`，并对 0.3.0 新的 `TextShimmer` 装饰层做隐藏；
2. **后台标签休眠**：用 `chrome.tabs.discard()` 把非 active、非 pinned、非 audible、无草稿的 DSH 标签卸载；标签不关不挪，点开时 Chrome 自动重新加载。

这个方向本身是对的：**DSH 服务端会话不依赖浏览器页面**，页面只是 follower。DSH API session controller 的 `assistant-stream` 明确保留 process-local 状态给重连 follower，断开再连会从头补拉；所以 discard 是安全的，远程任务继续跑。

但 v1.5 的实现里留了一个**每分钟一次的 `chrome.alarms`**：

- 每 60 秒执行 `discardIdle()`；
- 对每个还没休眠的 DSH 标签执行 `chrome.scripting.executeScript()`，在里面查“有没有草稿”；
- 当时草稿判断写得很宽：`textarea, input[type=text], input:not([type]), [contenteditable=true]`；
- 结果不少标签被误判成“有草稿”，一直没被 discard；
- 于是每分钟又扫描一遍，**几十个 renderer 被同时唤醒执行脚本**。

表现就是：每隔一阵卡约 5 秒，Network 0，DSH 标签 CPU 80%+，过后又恢复。截图里“高 CPU 的 DSH 标签 + Network 0”就是扫描现场；第二张“0.5%”是扫描结束后的正常状态。

---

## 四、排查过程中走过的坑

### 1. 不是“保活”打架

系统里确实有很多保活：

- autossh 隧道心跳；
- 15 秒一次的隧道健康检查；
- 远程服务本身的 WebSocket / ping。

但保活只维持连接，**不会强制浏览器标签实时渲染**。真正冲突的是扩展自己的定时扫描，不是保活。

### 2. 只派发 `offline/online` 事件不够

我们试过在页面里模拟浏览器网络事件：

```js
window.dispatchEvent(new Event('offline')); // 隐藏时
window.dispatchEvent(new Event('online'));  // 回来时
```

DSH 的 `ConnectionController` 确实监听这两个事件，但只停掉了**事件流 generation**；聊天数据用的是另一个 `RemoteStreamMuxClient`，它持有独立的 `/api/remote.mux` 物理 WebSocket。结果：

- 状态显示 disconnected；
- 聊天流仍可能在推送；
- CPU 不一定降。

所以**纯页面事件不足以停掉整个标签的实时开销**；最终还是要让 Chrome 真正 unload 页面（discard），或者从协议层同时断开全部流。

### 3. 不要用“每分钟所有标签执行脚本”做维护

这是最大的教训：

- `executeScript` 会唤醒后台 renderer；
- 60 个标签逐个跑一次，慢的是 IPC 和 renderer 被唤醒的代价，不是脚本那几行查询；
- 再叠加错误的草稿判断，标签永远不会休眠，于是每分钟重复一次。

---

## 五、v1.6 的修复逻辑

修复分三块：

### A. 删除周期性扫描

- 去掉 `dsh-idle-discard` 的 1 分钟 alarm；
- 启动时 `chrome.alarms.clearAll()`，清掉旧版本留下的 alarm；
- 只在以下时机触发一次休眠检查：
  - 扩展安装/更新；
  - 浏览器启动；
  - 切换标签后 10 秒；
  - 窗口失焦后 10 秒。

### B. 修正“有草稿”的判断

只检查 DSH 输入框本身：

```js
const els = document.querySelectorAll('[contenteditable="true"]');
```

不再把侧栏、设置里的 `input/textarea` 算进来；排除零宽字符后再 trim。草稿标签仍然保护，但不会被误判。

### C. 休眠逻辑保持“无损”

对符合以下条件的 DSH 标签执行 `chrome.tabs.discard()`：

- URL 匹配本地 DSH 工作区端口范围；
- 非 active；
- 非 pinned；
- 非 audible；
- 非 loading；
- 非 discarded；
- 输入框没有未发草稿。

标签位置、标题、URL 保留；用户点开时 Chrome 自动 reload，DSH 前端重新连接并补拉最新会话。服务端任务继续跑。

另外增加了诊断：

```js
chrome.storage.local.set({
  dshDiscardDiag: {
    at, dshCount, discarded, active, alreadyDiscarded,
    pinned, audible, loading, drafts, liveInactive, errors
  }
});
```

这样下次出现“好像没休眠”时，可以直接看到是草稿、active、加载中，还是 `discard` 报错。

---

## 六、当前状态与下一步

### 已经完成

- 定位到 DSH 页面的 CPU 来源（旧动画 / 每秒 tick / 每标签独立 renderer）；
- 证明“藏后台标签”是安全且符合约束的：服务端会话保留，点开重连补拉；
- 写出 `dsh-no-anim` v1.6 扩展：CSS 关动画 + 事件驱动标签休眠 + 诊断；
- 排除了“保活打架”和“页面 offline 事件足以停流”两个错误方向。

### 下一步 1：重载扩展，读取诊断

在 `chrome://extensions` 点一下扩展 Reload，确认：

- `dshDiscardDiag.discarded` 是否接近预期；
- `drafts` 是否仍有大量标签（若是，需要收紧草稿检测或改为“草稿持久化后允许 discard”）；
- `errors` 是否有 `chrome.tabs.discard` 失败；
- CPU 是否还有周期性尖峰。

### 下一步 2：处理“当前激活标签”

Chrome 不允许 discard active tab。如果用户同时开多个窗口，未聚焦窗口里的 active DSH 标签仍可能在跑。后续可以考虑：

- 在扩展里允许“休眠所有非当前窗口的 DSH 标签”（需要处理点开重载体验）；
- 或交给 DSH 上游实现“失焦后暂停渲染”。

### 下一步 3：推动 DSH 上游做 visibility-aware 生命周期

合理的上游改进：

1. `document.hidden` 时，客户端主动停止 UI timer、移除动画，并**同时关闭**事件流和 `/api/remote.mux` 聊天流；
2. 页面重新可见时，建立新 generation，按游标恢复并补拉会话；
3. 把这个能力做成 Web 客户端的一个可选开关，或者默认对隐藏标签关闭实时渲染。

这样就不需要任何浏览器扩展，所有用户都受益。关键不是“加一个轮询”，而是**让连接生命周期跟着页面可见性走**。

### 下一步 4：扩展本身

- 提供 Chrome Web Store / GitHub Release 安装包；
- 最小权限：`tabs` + `scripting` + `storage`，不请求 `alarms`（除非需要清理旧 alarm）；
- 增加关闭开关，方便对比定位；
- 对旧客户端（0.1.5 页面）与新客户端（0.3.0）的 DOM/重连行为分别回归。

---

## 七、结论：三句话

1. **先看“谁在唤醒 renderer”，再看“服务端怎么了”。** Task Manager 里 Network 0 + CPU 80% 的 DSH 标签，说明锅在本地渲染/定时器，而不是网络。
2. **浏览器侧最稳的“后台静默”是 discard，不是页面内假装 offline。** 标签不关不挪，点开重载，服务端任务继续跑。
3. **扩展自己不要成为新的定时炸弹。** 一次 `executeScript` 可能只花几毫秒，但乘以几十个后台 renderer、再乘以每分钟一次，就是用户每次感觉到的 5 秒卡顿。

---

## 附：代码与复现材料

- 扩展源码（本仓库）：[`extensions/dsh-no-anim/`](extensions/dsh-no-anim/)
- 扩展文件：`manifest.json`、`no-anim.css`、`auto-sync.js`、`sw.js`
- 版本：v1.6（2026-12-15）

相关阅读：
- 上一章：[别再在 VS Code 里修面板了：把远程 AI 工作台搬回浏览器](README.md)

---

*写于 2026-12-15 凌晨。原始内容已脱敏：不包含主机名、IP、用户名、具体实验名或私有工作区路径。*
