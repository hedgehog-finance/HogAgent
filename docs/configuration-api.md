# HogAgent 配置管理接口

HogAgent 拥有 LLM 配置持久化、Skill 配置持久化与 Provider 模型目录查询。Gateway 管理账号登录和 Key 生命周期，通过此接口同步，不直接读写 HogAgent 的两份凭据文件。Gateway 自己的内部服务仍使用账号 `keys.json`。

## 传输与生命周期

入口为 `node dist/bin/hogagent-config.js`。标准输入接收一条 JSON 请求，读到 EOF 后执行；标准输出只返回一条 `{ "success": true, "data": ... }` 或 `{ "success": false, "error": "..." }`。日志走 stderr，不输出 Key。请求上限 1 MiB。

这是同一系统用户启动的本地子进程接口，无需 HTTP 端口、WebUI、Agent Session 或 LLM 推理。凭据只经 stdin 传递，不放入命令行参数。`HOGAGENT_USER_DIR` 由 Gateway 和独立 HogAgent 共用，必须为绝对路径；未设置时使用当前系统用户的 `~/.hogagent`。`HOGAGENT_PROJECT_ROOT` 指向安装目录。Windows 路径和权限要求见 [配置文档](configuration.md#windows-paths-and-permissions)。源码检出可在 Node 22.19+ 上执行 `bin/hogagent-config.ts`；发布包使用编译入口。

传输使用 UTF-8，接受 UTF-8 BOM 和 CRLF；流式解码保留跨数据块的中文和 emoji。Gateway 直接以 Node 可执行文件加参数数组启动入口，不经 shell 拼接，因此安装目录和配置目录中的空格、中文、`&` 等不会被解释为命令。Windows 子进程环境按变量名忽略大小写合并，显式的目录和空 Key 覆盖继承值。

Gateway 对配置请求串行调用，模型查询独立异步执行；配置请求超时 10 秒，模型查询超时 45 秒。接口缺失需升级 HogAgent，禁止回退直接写文件或拿 `keys.json` 代替模型认证。未安装 HogAgent 时不影响其他 Agent 的登录，安装后的首次连接补做凭据同步。

## 请求

| type | 其他字段 | 返回 data |
|---|---|---|
| `get_settings` | 无 | `{ settings }`：完整 LLM 配置 |
| `save_settings` | `settings`：配置补丁 | `{ settings }`：合并后的配置 |
| `refresh_models` | 可选 `provider`、`baseUrl`、`apiKey` | `{ provider, baseUrl, modelId, models, error? }` |
| `sync_credentials` | 可选 `llm: { apiKey, provider?, model?, baseUrl? }`、`apiKey`、`workspace` | `{ settings }` |
| `get_skill_config` | `name` | `{ config }` |
| `configure_skill` | `name`、`config` | `{ ok: true }` |
| `get_search_settings` | 无 | `{ search }`：服务商、配置完整性及脱敏表单，不返回 Key |
| `save_search_settings` | `search: { provider, fields }` | `{ search }`：保存当前搜索服务商与字段，省略 Key 保留原值 |
| `get_automation` | 无 | `{ automation, status }`：持久配置及安装快照 |
| `save_automation` | `automation: { enabled, headless?, consentVersion? }`、宿主提供的 `userId` | `{ automation, status }`：首次启用自动安装 |
| `check_automation` | 无 | `{ automation, status }`：重新检测桌面及权限 |
| `repair_automation` | 无 | `{ automation, status }`：重试固定版本安装 |
| `request_automation_permissions` | 无 | `{ automation, status }`：可信终端点击触发 macOS 官方权限引导；不自动授予权限，完成后重新检查 |

快照新增可选 `setup: {host, platform, consentVersion, steps, canRequestPermissions}`，统一描述执行主机与系统步骤；可选 `setupRequest: {requestId, sessionId, runId, target}` 为当前会话的引导请求，不是授权。静态管理 GET 不包含会话请求，也不代替环境检测。Gateway 的只读 `get_automation` 不等待安装写队列；写操作继续串行。

搜索配置复用 `search_settings.json`；`get_search_settings` 不等待写队列、不触发网络探测。`fields` 仅接受 `api_key` 及所选服务商的既有参数，空值清除该字段，省略保持原值；切换服务商不借用旧 Key。返回的 `providers[].fields` 不含 `api_key`。Gateway 在显式读取／保存后只通知 `reset_search_cache`，不重载 Skill/MCP；其终端响应附带 `runtimeSynced`，通知失败不把已保存配置误报为保存失败，显式读取可重试通知。任务按需引导、会话快照和继续规则见[网络搜索设置](web-search-setup.md)。

电脑自动操作配置仍存储在 `hogagent.json` 的 `automation` 字段。首次启用或重新启用必须携带告知版本 `2026-11-02`；HogAgent记录启用用户、主机和时间，不接受客户端自行填写同意记录。默认关闭，已有手工 MCP 配置不迁移。安装与修复需要较长超时，Gateway 对这两类操作单独延长配置子进程超时，其他配置操作保持既有期限。安装错误保留启用意图并返回 `status.installation.error`，能力不因启用开关自动变为可用。

运行状态沿用 `capabilities.automation`，包含 `enabled/preferred/paymentPolicy/desktop/browser/installation/pending/recovery`。`desktop` 与 `browser` 独立报告实际状态，未知默认不可用。Hog WebUI的管理响应为 `automation_status { automation: status, config: automation, request_id, pending }`，进度期间 `pending: true`，完成后为 `false`；错误为 `automation_error`。`paymentPolicy` 为 `conversation`，会话 `pending` 为空；旧 `respond_interaction` 返回确认已失效。付款授权改由用户对话软约束实现，不从旧日志或旧卡片恢复。

`refresh_models` 复用 `model-updater.ts`，同会话内 `refresh_models` RPC 共用 `listConfiguredModels`。显式请求 Key 优先（空字符串表示无凭据，不回退）；省略时优先使用共享配置的当前主 Key，再使用对应 `providerApiKeys`。Hedgehog 缺少 LLM Key 时直接返回配置错误，不发送无认证的模型请求。Hedgehog `/api/llm/**`（包括模型 ID 列表）使用 LLM Key；数据 API Key 不参与该请求。显式 Base URL 优先，保持自定义代理的路由。

`save_settings` 保留同 provider 的未指定字段并同步主 Key 与 provider Key 缓存。切换 provider 时，省略 Key 只使用目标 provider 缓存，没有缓存则清空；省略地址和模型时清空旧值，不沿用另一 provider 的端点。audit 局部更新保留同 provider 的配置，切换 provider 遵循同样的隔离规则，`audit: {}` 清除审核配置。`sync_credentials` 由 Gateway 登录、续期、更新及切换账号调用：LLM Key 写入 `llm-settings.json`，API Key 写入 `skills_config.json` 相应 `hedgehog-*` Skill 的 `api-key`。Skill 名称由 HogAgent 自行扫描系统、安装目录和给定 workspace 下的 `.hogagent/skills`，并合并已有配置项。

同步保留模型、思考级别、第三方 Key/端点、Skill 标志及明确关闭的审核模型。托管 Hedgehog Key 与其签发环境的 Base URL 一起同步，包含 `providerBaseUrls.hedgehog` 缓存；非活动 provider 的模型查询、切回主模型或审核模型时可复用同一缓存端点，不将测试 Key 发送到正式默认地址。数据 Skill 仍只同步 `api-key`，不增加接口切换字段；开发模式使用正式数据端点与正式用户 Key，正式 API 开发模式跟随当前账号更新三个外部数据技能的共享 Key；local/test 仍跳过[受限外部技能](configuration.md)，不删除或重写其已有配置。

空 Key 清除旧值，省略字段保持不变；损坏 JSON 不覆盖，写入使用同目录唯一临时文件及原子替换。POSIX 文件权限为 `0600`，Windows 继承目录 ACL，不能把 `0600` 视为 Windows 用户隔离。读取和写入权限失败、只读文件或文件锁导致的替换失败会返回 `success: false`，包含文件路径和错误码，不回退直接写目标文件，也不改变系统权限。两份文件不是跨文件事务；任一失败都使同步失败，修复权限后重试完整同步。Gateway 账号元数据中的历史第三方配置不覆盖 HogAgent 的个人配置。

连接状态和主模型的 provider 都不限制账号同步：即使 HogAgent 未连接、主模型使用 OpenAI 等第三方，也必须更新 `providerApiKeys.hedgehog`；主模型使用 Hedgehog 时更新主 `apiKey`；audit 使用 Hedgehog 时无条件一并更新 `audit.apiKey`。未使用 Hedgehog 的主模型和审核模型保持原有 Key。

## 已运行进程

运行时保存完成的 `settings_saved` 携带已保存的 `thinkingLevel`（有配置值时），经 Gateway 映射为 `config_reloaded` 后供 web2 校正底栏；使用持久化偏好，不把 quick 临时覆盖作为用户设置回传。

模型目录 `refresh_models` 的每个模型项提供 `thinkingLevels`，由运行时相同的模型转换和 `getSupportedThinkingLevels` 计算，供 Gateway／web2 的思考深度滑杆使用。`save_settings` 收到显式 `thinkingLevel` 且合并后的 Provider、模型或深度发生变化时，先验证目标模型支持该值，再一起原子保存；不支持时拒绝整次保存。只修改模型而不传深度时保留原偏好；随后全量回传相同 Provider、模型与深度时也保留该值，避免切到未知模型后，重新打开设置保存搜索／系统等无关配置被旧偏好阻断。改变模型、Provider 或深度并显式传入不支持的档位仍会被拒绝。Gateway 含深度的快捷设置复用 `apply_llm_settings`，在下一轮前一起更新模型和深度，quick 的临时覆盖保持原规则。

此接口负责持久化。Gateway 对已连接的 HogAgent 仍发送现有 `save_settings` / `set_model` / `reload_config` RPC，由 FIFO 在安全边界应用。Gateway 的 `save_settings` 带 `reloadPersistedLlm: true`，在命令实际执行时读取最新共享文件并只更新内存，不再把排队的旧快照写回文件。若通知中的凭据与文件已不同则报错，要求重新应用或重启，避免旧账号进程读入新账号的 Key。配置子进程启动前还会核对同步请求所属账号，拒绝切换账号后才执行的旧账号写入；连接阶段显式传入本次解析出的安装目录，Skill 同步必须等待写入完成后才返回。API Key 更新还同步连接池和后续进程环境；不重放结果不确定的调用。跨账号切换及自动替换 LLM Key 沿用 Gateway 重启边界。

独立 WebUI 与托管 HogAgent 共享文件；已运行的独立 WebUI 在账号或 Key 改变后需重启。文件共享不提供多个账号并发写同一配置目录的隔离，也不自动热切换无关进程。

## 多模态附件（1.2.6）

模型能力、两个上传入口、原生图片／视频、队列及审核协议见[多模态输入](multimodal-input.md)。旧附件默认普通文件；只有显式媒体用途才将内容传入模型。

Hedgehog 的 `/model/info` 是部署能力依据：请求失败时将此次目录中的模型收敛为文本输入，不保留 `/models` 中未经核实的媒体声明。同名部署取能力交集；配置及 OpenRouter 的模态字段必须是数组，异常字符串不能开启图片或视频。

WebUI 按 request_id 区分配置响应与会话快照；仅接收当前操作或当前查询的响应。管理回复不会设置会话已同步，也不提供支付批准依据。新的 Run 撤销 setupRequest 时通过原 automation_status 发布空请求状态，消费端据此撤销继续入口。

Long-term memory no longer uses a bundled extension or legacy memory URL/toggle configuration. Gateway owns the unified hog-gateway-tools/General MCP route and durable automatic capture; see [memory contract](skills.md#unified-long-term-memory-skill).

`getSystemConfigSnapshot` omits legacy native-memory fields even if they remain on disk. `save_settings.systemConfig` rejects `memoryEnabled`, `memoryMcpKbUrl`, and `memory` before any persistence; an outdated WebUI must refresh rather than report a successful no-op. Other system and LLM patches retain their existing behavior.
