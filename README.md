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

确认返回的插件 ID 是 `polaris-ontology-mcp@polaris-ontology-mcp`、版本为 `0.6.0` 或更高。重启 Codex，在新聊天输入 `@polaris` 选中 **polaris ontology MCP**。首次按提示点击「连接本机 Agent」并保留该页。同一账号的页面从后台恢复或网络恢复后，将自动续连。手动断开、关闭连接页或切换账号后需要重新配对。

在新聊天用已启用的 `@polaris ontology MCP` 调用 `polaris_source_status`，按插件打开的页面配对，再读取 `polaris_catalog(section="guide")` 和一条有权限的业务记录。成功后回复用户「Windows MCP 更新成功」，附实际加载的版本、可见工具数和已读取的记录单号。

若重启后提示连接中断，先将原页切回前台，从同一插件再调用 `polaris_source_status`。从 v0.6.1 起，若原页未领取上次请求且已失联，插件会打开新的配对页，确认后再查询。请求已发出却未收到结果时，先核对原记录再决定是否重试写入。旧版仍超时时，从当前注册的实际安装目录运行 `node polaris.mjs pair`。若设备策略阻止访问 Windows 命名管道或运行目录，请按错误码核对该项权限。

## 从 Git 进入

```powershell
git clone https://github.com/guoyifan0711/polaris-ontology-mcp.git
cd polaris-ontology-mcp
node polaris.mjs install
```

已检出该仓库时，运行 `node polaris.mjs update`，它会将干净的官方 main 检出快进到当前 main，并打开同一接入页。Node.js 需要 20 或更高版本。也可以直接使用页首链接。终端环境可追加 `--print` 输出网址。

## 客户端调用

- Codex 使用上面安装的 Git 插件。在聊天里选中 **polaris ontology MCP**，由该插件打开配对页。
- Claude Code、WorkBuddy 等独立 stdio 客户端首次接入时，在检出目录运行 `node polaris.mjs pair`，在浏览器确认账号并保留连接页。按 `node polaris.mjs config` 输出的路径注册服务。空闲或短暂断网后，页面恢复时会自动核对原账号。主动断开或换账号后重新配对。
- 在原聊天读取 `polaris_source_status`、`polaris_catalog(section="guide")`，再查一条当前账号可见的业务记录。首次列出的工具数量应与该账号在站点看到的目录一致。
- 通过 Windows Git 插件接入的 Codex 用户按上面的插件升级步骤更新，原有插件 ID 和输入框中的显示名继续可用。

## 维护

站点负责业务工具、数据和权限。Git 只分发本机传输和统一入口。历史安装可继续按既有版本连接。运行 `node scripts/test-entry.mjs`、`node scripts/test-session-relay.mjs`、`node scripts/test-stdio.mjs` 核验入口、配对和协议。
