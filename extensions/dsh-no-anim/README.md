# dsh-no-anim

一个只改浏览器的 DSH Web 扩展：关掉 DSH 的装饰动画，并让后台空闲的 DSH 标签休眠（Chrome `tabs.discard`），点开时重新加载最新会话。不关闭标签、不重启、不触碰 DSH 服务端。

## 使用

1. 打开 `chrome://extensions`，开启“开发者模式”；
2. 点“加载已解压的扩展程序”，选择本目录；
3. 等待约 10 秒，后台 DSH 标签会进入休眠；点开任意标签会由 Chrome 自动重载。
4. 更新代码后，在 `chrome://extensions` 点一下该扩展的 Reload 即可（无需重启 Chrome）。

## 行为

- 仅匹配本地 DSH 工作区地址：`http://127.0.0.5:5300-5499/*`
- 仅休眠满足以下条件的标签：非 active、非 pinned、非 audible、非 loading、无草稿
- 触发时机：扩展安装/更新、浏览器启动、切换标签后的 10 秒、窗口失焦后的 10 秒
- **不做周期性全局扫描**（v1.5 的 1 分钟 alarm 会唤醒几十个 renderer，已删除）
- 草稿检查只看 DSH 输入框 `[contenteditable="true"]`
- 诊断计数写入 `chrome.storage.local` 的 `dshDiscardDiag`

## 说明

- DSH 服务端会话不依赖浏览器页面；`assistant-stream` 会为重新连接的 Web follower 保留状态，点开标签后前端会重新拉取。
- 当前激活标签不会被 discard；有草稿的标签也不会被 discard。
- 这是个人工作流扩展，不依赖 DSH 内部补丁，也不修改 DSH 安装文件。

详细背景、数据与踩坑见：[`dsh-web-tabs-cpu.md`](../../dsh-web-tabs-cpu.md)。
