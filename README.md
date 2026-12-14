# Polaris Ontology MCP

**[接入 Polaris Agent](https://polaris-ontology.guoyifan2014.chatgpt.site/workspace#/agents)** 是所有账号的安装、更新和首次调用入口。选择正在使用的客户端，按自己的站点账号验证。业务工具随站点发布，授权目录以该账号实际发现的工具为准。

## Windows Codex 插件升级

已安装官方 Git 插件的同事继续用 `@polaris` 选择 **polaris ontology MCP**。云端业务工具和匹配规则随站点发布，重新读取目录和指南即可。需要升级本机连接程序时，将下面这段话复制给 Codex。

> 请更新我的 Windows Git 插件 `polaris-ontology-mcp@polaris-ontology-mcp`。先运行 `codex plugin marketplace list --json`，核对同名市场是否来自 `https://github.com/guoyifan0711/polaris-ontology-mcp.git`。若是以前固定的旧标签，先运行 `codex plugin marketplace remove polaris-ontology-mcp`，再按下面的命令从官方 main 安装。若已跟踪 main，先运行 `codex plugin marketplace upgrade polaris-ontology-mcp` 再安装。同名市场来自其他来源时请保留并告诉我。核对安装版本和启用状态后提醒我重启 Codex。在新聊天用原插件读取来源状态、工具指南和一条有权查看的记录，验证通过后再回复「Windows MCP 更新成功」。

首次安装或移除旧市场后，运行以下两条命令。

```powershell
codex plugin marketplace add guoyifan0711/polaris-ontology-mcp --ref main --json
codex plugin add polaris-ontology-mcp@polaris-ontology-mcp --json
```

确认插件 ID 是 `polaris-ontology-mcp@polaris-ontology-mcp`、版本为 `0.6.3` 或更高。重启 Codex，在新聊天输入 `@polaris` 选中 **polaris ontology MCP**。

Agent 先用原插件调用 `polaris_source_status`。首次连接如返回 `pair_command`，Agent 在当前 Windows 用户的本机终端执行一次。用户在打开的 Polaris 页面点击「连接本机 Agent」并保留该页。配对命令读回云端来源快照后才报告成功。Agent 随后在原聊天读取 `polaris_catalog(section="guide")` 和一笔可见记录，回复实际版本、配对回报的授权工具数和记录单号。

打开聊天、探测工具和重试查询都不会打开浏览器。多个聊天共用配对页。提示等待或恢复时，请切回原页，再读来源状态。重复运行 `pair` 会复用活动连接或等待已经打开的页面。若刷新后配对信息丢失，连接页提供「复制给 Agent 的重连请求」。用户明确要求重开后，Agent 可执行当前插件返回的 `reopen_command`。原页已关闭时也可在同一安装目录运行 `node polaris.mjs pair --reopen`。写入已发出却未收到结果时，先回读原记录。若设备策略限制 Windows 命名管道或运行目录，请按返回的错误码核对权限。

## 从 Git 进入

```powershell
git clone https://github.com/guoyifan0711/polaris-ontology-mcp.git
cd polaris-ontology-mcp
node polaris.mjs install
```

已检出该仓库时，运行 `node polaris.mjs update`，它会将干净的官方 main 检出快进到当前 main，并打开同一接入页。Node.js 需要 20 或更高版本。也可以直接使用页首链接。终端环境可追加 `--print` 输出网址。

## 客户端调用

- Codex 使用上面安装的 Git 插件，在聊天里选中 **polaris ontology MCP**。
- Claude Code、WorkBuddy 等独立 stdio 客户端首次接入时，在检出目录运行 `node polaris.mjs pair`，在浏览器确认账号并保留连接页。按 `node polaris.mjs config` 输出的路径注册服务。空闲或短暂断网后，页面恢复时会自动核对原账号。主动断开或换账号后重新配对。
- 未配对时，Windows 客户端先显示来源、指南和查询三个只读入口。配对成功后，客户端通过 `notifications/tools/list_changed` 提醒宿主重新读取 `tools/list`。即使聊天早于配对进程启动，也会自动检测本机已有连接。检测只读取目录，不会打开页面或重放查询。工具数量按 Site 账号权限决定。若来源可读且重新发现的目录完整，旧聊天仍只显示三个入口，请保留配对页，刷新宿主工具目录或新开聊天。
- 通过 Windows Git 插件接入的 Codex 用户按上面的插件升级步骤更新，原有插件 ID 和输入框中的显示名继续可用。

## 维护

站点负责业务工具、数据和权限。Git 只分发本机传输和统一入口。历史安装可继续按既有版本连接。运行 `node scripts/test-entry.mjs`、`node scripts/test-session-relay.mjs`、`node scripts/test-stdio.mjs` 核验入口、配对和协议。
