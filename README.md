# Polaris Ontology MCP

**[接入 Polaris Agent](https://polaris-ontology.guoyifan2014.chatgpt.site/workspace#/agents)** 是所有账号的安装、更新和首次调用入口。选择正在使用的客户端，按自己的站点账号验证。业务工具随站点发布，授权目录以该账号实际发现的工具为准。

## Windows Codex 插件升级

已安装官方 Git 插件的同事继续用 `@polaris` 选择 **polaris ontology MCP**。云端业务工具和匹配规则随站点发布，重新读取目录和指南即可。需要升级本机连接程序时，将下面这段话复制给 Codex。

> 请更新我的 Windows Git 插件 `polaris-ontology-mcp@polaris-ontology-mcp`。先运行 `codex plugin marketplace list --json`，核对同名市场是否来自 `https://github.com/guoyifan0711/polaris-ontology-mcp.git`。若是以前固定的旧标签，先运行 `codex plugin marketplace remove polaris-ontology-mcp`，再运行 `codex plugin marketplace add guoyifan0711/polaris-ontology-mcp --ref main --json`。若已跟踪 main，先运行 `codex plugin marketplace upgrade polaris-ontology-mcp`。如果同名市场来自其他来源，请保留并告诉我。确认官方来源后执行 `codex plugin add polaris-ontology-mcp@polaris-ontology-mcp --json`，用 `codex plugin list --json` 核对 0.7.3 或更高版本已启用，提醒我完全退出并重新打开 Codex。在新聊天用原插件读取来源状态、工具指南和一条有权查看的记录，验证通过后再回复「Windows MCP 更新成功」。

首次安装或移除旧市场后，运行以下两条命令。

```powershell
codex plugin marketplace add guoyifan0711/polaris-ontology-mcp --ref main --json
codex plugin add polaris-ontology-mcp@polaris-ontology-mcp --json
```

确认插件 ID 是 `polaris-ontology-mcp@polaris-ontology-mcp`、版本为 `0.7.3` 或更高。重启 Codex，在新聊天输入 `@polaris` 选中 **polaris ontology MCP**。

Agent 先用原插件调用 `polaris_source_status`。首次连接如返回 `pair_command`，Agent 在当前 Windows 用户的本机终端执行一次。保留打开的 Polaris 连接页。页面提示时，由用户核对账号并点击「连接本机 Agent」。配对命令读回云端来源快照后才报告成功。Agent 随后在原聊天读取 `polaris_catalog(section="guide")` 和一笔可见记录，回复实际版本、配对回报的授权工具数和记录单号。

### 在这台电脑上自动连接

从 0.7.1 起，可以在支持此功能的连接页自愿开启自动连接。只有用户明确选择后，插件才会在当前 Windows 用户的密钥存储区创建专用的不可导出签名密钥。插件更新可沿用同一份密钥。后续打开配对页时，页面会用新的一次性随机值核验设备。原浏览器配置、Site 账号和本机配置仍匹配且授权有效时，无需再次点击。

Site 仍按当前登录账号检查访问权限。插件不读取浏览器 Cookie 或 Site 令牌。若已退出登录、换了账号或设备、授权失效，或 Windows 策略不允许签名，请按页面提示手动连接。连接页仍需保持打开。

打开聊天、列出工具和普通业务请求都不会打开浏览器。多个聊天共用配对页。提示等待或恢复时，请切回原页，再读来源状态。重复运行 `pair` 会复用活动连接或等待已经打开的页面。若刷新后配对信息丢失，连接页提供「复制给 Agent 的重连请求」。用户明确要求重开后，Agent 可执行当前插件返回的 `reopen_command`。原页已关闭时也可在同一安装目录运行 `node polaris.mjs pair --reopen`。写入已发出却未收到结果时，先回读原记录。若设备策略限制 Windows 命名管道或运行目录，请按返回的错误码核对权限。

### 定时任务自动唤醒

Windows 0.7.3 起，先在默认浏览器的连接页勾选「记住这台电脑」，连接后再勾选「允许定时任务自动唤醒连接」。两项都由本人选择。已记住设备的用户只需确认第二项。升级到新的插件安装目录后，请重新核对自动唤醒设置。

每次定时任务先调用 `polaris_source_status`。能用原页就继续用，原页失效或本机中继已退出时，已开启此选项的插件可以打开一次默认浏览器。只有原浏览器配置、Site 账号、Windows 设备签名和当前工具权限全部有效，才能接回请求。打开聊天、列出工具、业务查询、写入和付费请求均不触发开页。不保存 Cookie、Site 令牌、配对密钥或业务参数。

主动断开、忘记设备或取消勾选会关闭自动唤醒。若提示 `wake_unconfirmed`，来源检查未派发，请先检查登录账号、网络和浏览器的本机网络权限。重新连接成功后按需重新勾选。电脑离线、Windows 未登录或站点需要本人重新登录时，定时任务不能自行完成验证。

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

## 调用等待和耗时

Windows 0.7.2 修复了作品文案含 Unicode 行分隔符、段落分隔符时的回传中断。旧版有时会在数秒内报 `waiting_for_result`，缩小到单个账号也可能重现。更新版会保留文案原文。遇到已送达但结果未知的调用，先回读记录再决定下一步，避免重复提交付费或写入请求。

0.7.0 在同一配对下最多接收 4 个未完成请求。支持并发的连接页须先取得本机的领取确认，再按站点规则调度工具。旧连接页仍可用，每次轮询领取一项。连接程序不会自动重放调用。

- `waiting_for_poll` 表示原页未领取。本机没有其他已发出的请求时，约 6 秒就会提示。切回原页让它恢复后再读来源状态。
- `waiting_for_capacity` 表示达到并发上限或等待领取超过 30 秒。此次未执行，等已有请求完成即可，无需重新配对。
- `waiting_for_result` 表示请求已发出，结果待确认。领取后普通请求最多等待 55 秒，付费达人请求最多等待 130 秒。进度回报不会延长期限。写入或付费操作先核实原记录和回执，避免重复提交。宿主可能另有超时设置。

需要定位耗时，可查看工具结果的 `_meta.polaris_timing`。时间单位为毫秒，诊断字段仅包含耗时和最后收到的阶段。`total_ms` 覆盖本机 stdio 处理，`local_queue_ms` 记录中继交给页面前的等待，`browser_ms` 覆盖派发到收到结果，`result_receive_ms` 记录本机读取和解析结果请求的耗时。新版页面还可提供排队、远端往返、序列化耗时，站点提供计时时包含 `server_ms`。各项存在包含关系，请勿直接相加。未提供的项留空。

## 核对 Windows Codex 的工具目录

配对或权限变化后，插件会通知支持动态刷新的宿主。账号的授权工具数可以不同。要确认工具真的能用，还需检查当前聊天里能调用的函数。

在**当前启用版本的插件安装目录**运行以下只读命令。第一条列出插件版本、目录来源、工具数和名称。第二条只查看指定工具的原始参数和说明。两条命令都不会发起业务请求、重新配对或打开网页。

```powershell
node polaris.mjs catalog --json
node polaris.mjs catalog --json polaris_query
```

- `bootstrap_fallback` 表示本机暂时未读到连接进程。`bootstrap_relay` 表示连接进程只返回三个基础入口。请先检查原配对页。
- `relay` 表示读到了连接进程提供的目录。请用 `polaris_source_status` 确认当前账号能访问站点。若目录完整、聊天仍缺工具，保留原配对页，完全退出并重启 Codex，在新聊天重新选择插件。不要反复配对或删除全局缓存。
- 若某个复杂字段显示为 `unknown`，从上面的单工具命令核对 `inputSchema`。只按当前授权执行，先核对写入条件。请勿把完整业务目录发到公开问题区。

## 维护

站点负责业务工具、数据和权限。Git 只分发本机传输和统一入口。历史安装可继续按既有版本连接。运行 `node scripts/test-catalog.mjs`、`node scripts/test-entry.mjs`、`node scripts/test-session-relay.mjs`、`node scripts/test-stdio.mjs` 核验入口、配对和协议。`node scripts/test-device-proof.mjs` 使用隔离的模拟连接页，在 Windows 上还会创建随机命名的专用测试密钥，验证后删除并核对。
