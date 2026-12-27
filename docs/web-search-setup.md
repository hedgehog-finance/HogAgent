# 按需网络搜索设置

实际调用内置 `web_search` 返回 `not_configured` 时，主 Harness 的工具结果处理触发已有设置卡；主执行组可触发，规划、审核和子 Agent 不直接触发。Agent 优先使用已有可用搜索 Skill／工具，fetch 只读取已知 URL。没有执行入口时通过对话引导用户打开已有搜索设置页，不再提供设置专用模型工具。

没有启动扫描、全量 MCP 扫描、额外 LLM 请求或网络配置探测。同一 Run 只发布一次请求；已配置服务的鉴权、额度和网络错误不触发缺配置卡。

## 配置与继续任务

- Web2 卡片按需读取服务商、Key 是否已保存及额外参数；不返回 Key 正文。空白 Key 保留已有值，切换服务商不会复制上一服务商的 Key。保存只写本地设置，不发测试搜索或模型请求。
- Hog WebUI 引导打开已有“搜索设置”页，复用原有保存流程。两条入口统一由 HogAgent 写 `search_settings.json`，默认位于 `~/.hogagent/`，支持 `HOGAGENT_USER_DIR`。
- `configured` 只表示当前服务商的本地必需配置完整：Google 还需 `cx`，自定义服务还需 `endpoint`；不代表上游已验证可用。配置不完整可以保存，但不能据此继续搜索。
- API Key 不放入聊天、模型上下文或能力事件。配置操作通过既有配置接口与可信终端的 `agent_command`；MCP／Agent 来源不能代替用户保存。写入使用同目录临时文件原子替换，损坏 JSON 明确报错并保留。Windows 使用 Node 路径 API，继承目录 ACL，不通过 shell 传递 Key。
- 配置完成后点击“继续原任务”发送新一轮普通任务消息，不自动续跑。请求绑定 Session／Run；新 Run 撤销旧请求，断线期间不能继续，同一客户端只消费一次。活跃进程重连可重读快照；进程重启不从历史恢复旧引导，任务需要时重新触发。
- 9108 以 WebSocket 接受本次发送作为消费本地继续入口的边界；连接关闭或发送抛错时保留入口和草稿，不显示虚假的已发送消息。发送已交给连接但服务端结果未确认时，先同步会话核对，不自动重发。

## 既有协议扩展

配置子进程请求见[配置接口](configuration-api.md)：`get_search_settings`，以及 `save_search_settings { search: { provider, fields } }`。返回 `{ search: { provider, configured, providers: [{ id, apiKeyConfigured, fields }] } }`，`fields` 不含 Key。

会话快照 `capabilities.search` 包含 `{ provider, configured, setupRequest?: { requestId, sessionId, runId } }`；`search_setup_status { session_id, run_id, search }` 通过原生事件通道发布。Gateway 原样转入既有事件／`agent_runtime_info.provider.search`，请求只向所属会话开放。保存后仅发送现有 `reset_search_cache` 刷新进程缓存，不重载 Skill／MCP，不新增 Relay 协议或 HTTP 端点。

## 验证边界

单元测试使用临时配置与假 Key，覆盖当前服务商检查、损坏配置保护、脱敏、重复触发及会话撤销。Web2 浏览器回归使用真实组件和模拟 Gateway，覆盖无请求不读配置、保存失败重试、显式继续、离线及响应式主题；Hog WebUI 回归覆盖已有设置页入口和重连。均不验证真实搜索服务商可用性，也不消耗真实搜索／LLM 配额。

## 表单反馈与恢复

Web2 在当前会话内保存各服务商的内存草稿，断线／收起／切换服务商不会清空输入，切换账号或会话仍隔离。只显示服务商、Key 与必要参数，其他字段折叠。读取上限 15 秒、保存 30 秒；保存失败可重试，已保存但会话未同步时另设“同步会话”。Gateway 读取／保存响应附带 `runtimeSynced`，显式读取可重试现有缓存刷新命令，不重新写 Key。

配置就绪后完整表单退场，留下继续任务的简短提示；修改配置可重新展开。未保存修改、断线、任务处理中或会话未同步时不能继续，且显示原因。继续成功后引导消失，新 Run 会撤销旧请求。自动操作采用同样的按需展示；Web2 输入框“…”菜单保留手动入口。

9108 复用原搜索设置页，取消重复的“当前／编辑服务商”选择器；保存所选服务商即作为当前配置。GET/POST `/api/search-settings` 保留已有 `settings` 响应供兼容，并增加配置接口同形的脱敏 `search` 字段，新界面仅使用后者，密码输入不回填已有 Key。保存失败保留草稿，成功后清空密码；空白 Key 省略发送以保留原凭据。“返回任务”回到对话，再显式继续。对话卡片可收起并重新打开，断线后可重试会话同步，不将设置读取当作会话已同步。
