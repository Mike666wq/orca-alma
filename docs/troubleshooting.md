[返回中文主页](../README.zh-CN.md) · [安装指南](installation.md) · [日常使用](usage.md)

# 常见问题与排查

遇到异常时，推荐先在面板左下角点击 **更多 → 自检**，做一次只读接口兼容性检查（不会发送消息或修改数据），再对照以下条目排查。

---

## 1. 面板显示「离线」或一直「连接中」

- 确认本机 Alma 已经启动且未退出，默认监听地址为 `http://127.0.0.1:23001`。
- 如果你修改过 Alma 端口，请到 Orca **Settings → Plugins → Alma Console** 把 `baseUrl` 改成对应地址。
- Alma 重启后若状态没有刷新，请执行命令面板里的 **Alma: 刷新**，或点导航栏顶部的刷新按钮。

---

## 2. 安装或升级报错

- **退出码 `3`（`approval_required` / `approval_stale`）**：这是正常的授权确认步骤。复制 Orca 本次输出的完整 `--approve <fingerprint>` 命令再执行；如果本地重新构建或改过文件，旧指纹会失效，需重新运行一次不带 `--approve` 的命令获取新指纹。
- **提示 `plugin_system_disabled`**：前往 Orca **Settings → Plugins**，点击 **Turn on plugins** 启用插件系统。
- **从 0.70.0 升级失败或提示新权限**：0.80.2（自 0.80.1 起）新增了 `workspace:read`、`workspace:write`、`workspace:create` 三项权限，需重新执行授权确认。

---

## 3. 装了新版本但界面还是旧版

通常是因为之前加载过开发模式目录（`orca plugin dev load` 或 `dev watch`），开发目录会优先覆盖同名正式版。运行：

```bash
orca plugin dev unload local.alma-console
orca plugin list | grep alma-console
```

确认输出不再带有开发模式覆盖后，重新打开 Alma 面板即可。

---

## 4. 拖放文件没有自动附加上，或粘贴图片失败

- **拖入普通文件弹出手动路径框**：这是刻意的安全行为。插件只信任宿主在真实 `File` 对象上提供的绝对 `File.path`，不会从 `text/uri-list` 猜测本地路径。在弹出的 **附件** 框中粘贴本机路径即可。
- **粘贴图片提示超限**：剪贴板图片单张上限 **4 MiB**，仅支持 PNG / JPEG / WebP / GIF。更大的图片请改用 **附件** 填本地路径上传。
- **对话里图片只显示文件名**。缩略图预览上限是 **600 KiB**，图片过大或缓存已失效时，请回到 Alma 或原文件位置查看。

---

## 5. 无法使用工作树、审查改动或代码跳转

逐项核对以下条件：

1. Alma 必须运行在本机（远端 Alma 不支持本地代码跳转）。
2. 当前仓库已在 Orca 中作为**本地 Git 工作树**添加，且不是 SSH 远端工作树或分离头指针（detached HEAD）。
3. Alma 中的项目路径与 Orca 工作树真实路径一致（若存在符号链接差异，确保指向同一目录；若未自动匹配，可使用面板内的 **一键关联目录**）。
4. Orca worker 所在环境的 `PATH` 能找到 `git` 与 `orca` 可执行文件。

---

## 6. `@` 引用菜单没弹出或提示不可用

- `@` 引用依赖本机 Alma 提供 `/api/refs/search` 接口。如果当前 Alma 版本较旧或接口短暂报错，插件会进入短时间冷却并静默降级，不影响正常打字。
- 升级 Alma 或恢复连接后，重连会自动重置冷却状态。

---

## 7. 点了「复制」按钮提示剪贴板权限受限

部分宿主环境限制 iframe 直接写入系统剪贴板。此时插件会自动帮你选中整个代码块文本并提示，直接按 `⌘/Ctrl+C` 即可完成复制。

---

## 8. 想在外部客户端用 ACP 或 MCP

- **ACP**：Alma Console 插件已不再内置 ACP，独立 ACP 适配层仅适用于支持自定义 stdio ACP 的外部客户端，无法注册进 Orca。详见 [acp/README.zh-CN.md](../acp/README.zh-CN.md)。
- **MCP Bridge**：升级插件不会更新你之前在 Claude Code / Codex 里单独注册的 MCP 路径。如需更新，请指向最新 `bridge/server.mjs` 并重启对应会话，详见 [bridge/README.zh-CN.md](../bridge/README.zh-CN.md)。
