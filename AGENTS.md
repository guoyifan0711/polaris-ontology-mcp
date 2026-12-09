# Polaris Ontology MCP 分发维护

- 默认分支为 `main`。本站 `/workspace#/agents` 和 Git 启动器提供接入指引。Windows Codex 在输入框用 `@polaris` 选择 Git 插件「polaris ontology MCP」，其 ID 为 `polaris-ontology-mcp@polaris-ontology-mcp`，与 stdio 客户端共用此仓库的同一份传输代码。
- 云端接口是 `https://polaris-ontology.guoyifan2014.chatgpt.site/mcp`；v0.3.0 的 Windows 本地 stdio 通过 `/mcp-connect` 页的用户 Site 会话调用它。
- 保留 Sites 原有认证及访问策略；本机传输不读取或分发 Cookie、OAuth 令牌、导入密钥和服务凭据。安装不代表获得业务权限，当前页面账号须经 Site 校验。
- 凭据由每位使用者在自己的客户端维护。业务数据库、个人令牌、导入密钥和凭据文件均留在分发包之外。
- 业务定义和当前数据从云端工具获取；更新本仓库无需同步数据库或部署 Site。
- 修改时核对启动器、README 和站点接入页。正式版本的 Git 标签、插件清单与 MCP initialize 回报的版本须一致。发布后从远端回装，并用原插件 ID 验证旧版升级。
- 发布标签对应已提交的源码；校验配置、归档内容并回读 GitHub。
- 分别记录分发配置校验、OAuth 发现检查和跨账号端到端验收；后者未验证时明确说明。
- 2026-11-03：v0.3.0 标准入口为 Windows Codex 本地 stdio 与 Site 会话连接页；独立 HTTP 默认 OAuth 已确认 DCR 不支持，不能作为本地入口的修复流程。Codex 的插件入口按当前用户的已启用清单和输入框实际可选的 @ 候选验收。独立注册客户端须另行验证，不能猜测或复用其它用途 client ID。

- 本地监听只绑定127.0.0.1，固定Site Origin、准确Host、临时配对值、工具白名单、大小/并发/超时及401/403断开必须保持。业务结果原样传输，业务规则不复制到客户端。连接页需保持打开。
- 分发前运行scripts/test-session-relay.mjs与scripts/test-stdio.mjs；分发包仅保留公开工具名与通用Schema，完整字段通过获授权的Site会话取得，不将业务目录复制到公开包。Windows启动器仅使用系统cmd启动现有Node，不更改系统执行策略。旧HTTP条目只有名称及URL均匹配本站时才可在用户升级流程移除。
