# HogAgent

[English](README.md) · [简体中文](README-CN.md) · [日本語](README-JA.md)

HogAgent 是通用 AI 智能体，可以回答问题、编写和修改文档、分析数据、制作演示文稿和自动执行任务。你可以在终端或浏览器中直接使用，也可以通过 JSONL RPC 接入自己的应用。

- **官网：**[ciweiai.com/hogagent.html](https://ciweiai.com/hogagent.html)
- **版本：**`1.2.8` · **许可证：**[GPL-3.0](LICENSE)

## 主要能力

- **任务执行：**Quick 基于先验知识和已提供的对话内容回答，不查找 Skill/工具、不默认追加报告尾注；需要外部核实或执行操作时提示切换 Standard。Standard 使用可用工具，Long Task 支持规划、检查点、审核和恢复。审核状态与任务完成状态分别记录。见[模式边界](docs/configuration.md#conversation-mode-boundaries)。
- **工具与 Skills：**支持文件操作、Shell 命令、数学计算、网页搜索和内容抓取。默认内置[五个技能](docs/skills.md#bundled-skills)，用于创建技能、生成图表、制作演示文稿、转换文档和转换电子表格。
- **扩展：**内置五个模块。子 Agent、文件交付默认启用；产物追踪始终启用且不提供工具。内容压缩默认关闭，外部 MCP 需配置后才提供对应工具；原生记忆扩展已移除。完整名称、默认状态和调用范围见[当前能力清单](docs/capability-inventory.md)。
- **模型：**支持多家模型提供商及自定义 OpenAI 兼容接口，主模型与审核模型分别配置。
- **输出通道：**公共指令约束正文不包含内部草稿，原生思考流独立传输。见[通道控制与排障边界](docs/configuration.md#thinking-level)。
- **Web UI：**流式对话、会话历史、用户与工作区选择、模型设置、Skills、工具、主题和文件预览。
- **应用集成：**通过 stdin/stdout 交换 JSONL 命令与事件，支持会话持久化、自动上下文压缩及进程、会话、当轮运行上下文。Gateway 提供经过认证的项目绑定并管理项目元数据。
- **运行中修正：**RPC 声明 `supports_steering`，支持 session/run 校验及关联回执，让客户端向正在执行的任务发送修正。原回合结束时清理未消费的干预/跟进，避免模型失败后带入下一轮。见 [RPC steer](docs/orchestrator-integration.md#steer)。

Pi Agent Harness 内置于 `src/vendor/`。HogAgent 可独立运行，也可作为 HedgehogGateway、IDE 插件或其他应用的子进程。

## 安装与运行

支持 macOS、Linux、Windows，要求 **Node.js >= 22.19.0**。通过 Shell 使用 Python 时，需要可用的 Python 解释器及 `venv`。

```bash
git clone https://github.com/hedgehog-finance/HogAgent.git
cd HogAgent
npm install
npm run build

# 浏览器界面：http://localhost:9108
node dist/bin/hogagent-web.js --port 9108 --workspace /absolute/path/to/workspace

# 终端对话
node dist/bin/hogagent.js --mode interactive --user default --workspace /absolute/path/to/workspace

# 应用集成
node dist/bin/hogagent.js --mode rpc --user default --session example --workspace /absolute/path/to/workspace
```

启动命令应在仓库根目录分别运行。请将 `/absolute/path/to/workspace` 替换为自己的绝对目录，含空格时加引号。发送消息前需配置有效的 API Key；仅启动 Web UI 不需要。Web UI 用 Ctrl+C 停止，终端对话输入 `/exit` 退出。已有主仓库时直接进入 `hogagent/`，无需重新克隆。

在 Web UI 或 `~/.hogagent/llm-settings.json` 中配置模型：

```json
{
  "provider": "hedgehog",
  "apiKey": "your-api-key",
  "baseUrl": "https://api.ciweiai.com/api/llm/v1",
  "modelId": "qwen3.8-flash"
}
```

模型名称以提供商实际可用模型为准。搜索配置位于 `~/.hogagent/search_settings.json`；技能凭据保存在 `~/.hogagent/skills_config.json` 对应 Skill 的 `api-key` 中。独立运行与 Gateway 托管运行共用这一配置目录。

## 工作区与运行环境

`--workspace` 指定用户工作区，用户映射保存在 `~/.hogagent/user_settings.json`。会话历史位于 `~/.hogagent/sessions/<用户目录>/`。工作区指令依次加载 `AGENTS.md` 和 `.hogagent/hogagent.md`，工作区 Skills 位于 `.hogagent/skills/`。

托管 Quick 对话和无状态调用仅在 Gateway 受管章节与已审核模板匹配时按[调用范围](docs/configuration.md#conversation-mode-boundaries)选取规则。旧版或改动过的章节、自定义内容和独立工作区规则均保留全文。托管 Work 内部编排保留完整工作区规则，按本次运行标记只返回 workflow_def JSON。

独立运行时，首次使用的 `default` 用户无需指定工作区，默认在 `~/.hogagent/workspace/`（或 `<HOGAGENT_USER_DIR>/workspace/`）自动创建 `AGENTS.md`；已有映射则沿用。HogAgent 自带独立的版本化模板，构建和运行均不依赖 Gateway。升级后首次启动或重新选择工作区时自动更新较旧的模板区；个人规则请写在末尾的 `User Rules / 用户自定义规则` 下，升级会原样保留。旧的无标记文件也会完整保留在模板后面。详见[工作区规则与升级](docs/configuration.md#workspace-instructions-and-upgrades)。

Shell 隔离由 `~/.hogagent/hogagent.json` 中的 `sandboxMode` 控制。在 macOS/Linux 上，`enabled` 要求系统沙箱可用，`fallback` 允许失败后无沙箱运行，默认值 `disabled` 不启用系统隔离。Windows Shell 无沙箱隔离。部署配置请参阅[工具权限说明](docs/tools.md)。

## 开发与评测

```bash
npm run check
npm test -- --run
npm run build
npm run test:readme
```

`npm run test:readme` 无需 API Key，可验证构建后的启动方式与 RPC 示例。测试环境、真实模型覆盖范围和限制见[发布验证记录](docs/release-validation.md)。

[RPC 示例](examples/README-CN.md)介绍应用集成。

## 文档

| 文档 | 内容 |
|---|---|
| [当前能力清单](docs/capability-inventory.md) | 5 个 Skills、5 个扩展、实际工具与可见条件 |
| [架构](docs/architecture.md) | 运行时、任务编排和组件边界 |
| [部署](docs/deployment.md) | 安装与部署 |
| [配置](docs/configuration.md) | 模型、搜索、共享设置和工作区 |
| [RPC 协议](docs/orchestrator-integration.md) | 命令、事件和运行上下文 |
| [工具](docs/tools.md) / [Skills](docs/skills.md) | 工具参数与技能开发 |
| [扩展](docs/extensions.md) / [外部 MCP](docs/external-mcp.md) | 扩展接口与外部服务 |
| [产物](docs/artifact-manifest.md) | 文件分类与交付 |
| [Web UI](docs/web-ui.md) | 对话、设置和文件预览 |
| [开发](docs/development.md) / [故障排除](docs/troubleshooting.md) | 构建、测试和诊断 |

## 实现说明

2026-11-04：自动化已改为对话授权与代码驱动的设置／恢复流程，不再提供支付、恢复、设置专用模型工具。支付采用软约束，不再使用专用付款卡或额外支付审核模型。显式用户输入通过 `[ASK_USER]` 暂停，回复后继续原任务。MCP 工具及暴露机制不变。 相关行为见 [自动化说明](docs/computer-automation.md)。

WebUI 输入框的 Hedgehog 模型选项使用目录中的 `name`，缺失时回退 `id`；选择和调用仍使用 ID。见[配置说明](docs/configuration.md)。

独立构建使用本目录协议，不要求 frontend；Gateway 局部测试可显式 `--skills=off`，仅在开发模式关闭 Skills。正式共享凭据及默认行为不变，见 [开发](docs/development.md)与[配置](docs/configuration.md)。

Gateway托管的Hedgehog凭据同步时，Key与服务端点一同更新，避免本地/测试/正式环境混用；保留模型偏好、关闭的审计及其他Provider配置。详见[配置说明](docs/configuration.md)。

Windows 检出保留 LF 换行以保证构建一致。Python 环境支持经过验证的框架解释器符号链接；下载期间文件增长不会突破已声明的响应长度。

多模态对话：文件上传与图片／视频输入使用不同入口，Windows Ctrl+V 与 macOS Cmd+V 均使用原生粘贴事件。详见[多模态输入](docs/multimodal-input.md)。

Standard 和 Long Task 按主机授权和实际能力操作桌面与浏览器。Quick 禁用所有工具，包括只读观察和截图。启用、对话支付授权及恢复边界见[使用指南](docs/computer-automation.md)。桌面系统权限和真实支付仍需各平台实机验收。

目标可操作时直接执行用户要求的步骤，无需单独确认使用电脑。确需用户介入时优先在对话中回复或使用设置卡。必须本机操作时才提示到 Gateway 所在电脑（独立模式为运行 HogAgent 的电脑）完成操作并返回对话回复。Agent 核对原目标后继续。

Cua 0.38.0 的可选资源模板目录未实现时，仅将结构化「方法不存在」响应处理为空模板列表，不再误报整体能力发现失败；受管自动化在派发前拒绝目录中不存在的工具（如已移除的 `screenshot`）。旧恢复锁仍按原流程核验，不自动清除。见[MCP 排障](docs/computer-automation.md#mcp-已连接但能力发现失败)。

自动操作保留未发送动作清理、原生调用生命周期和恢复索引隔离；旧支付卡与批准已退出执行链路。历史版本的[回归记录](docs/release-validation.md)仅用于追溯。

后续审计补齐取得桌面控制权后的未知结果复查，并阻断原生重连或会话切换后复用旧动作及 Cua 元素引用；付款采用当前对话中的明确授权。

### Agent long-term memory

原生 memory 扩展及 59101 配置已退役。Gateway 将可选技能 `hog-gateway-tools` 同步到工作区，供 HogAgent 通过 General MCP 访问记忆与知识库。记忆正文为精炼知识，最多 1800 个 cl100k_base token。Gateway 自动沉淀成功业务 Work 和用户明确开启的 Chat，普通 Chat 不默认授权保存。详见[长期记忆契约](docs/orchestrator-integration.md#full-history-for-agent-memory)及 [Skill 通路](docs/skills.md#unified-long-term-memory-skill)。

HogAgent WebUI 和 Gateway Agent 设置不再提供原生记忆开关或 URL；旧客户端提交退役字段会在任何保存前明确报错。独立使用时，可配置 Skill 的 Gateway 地址和授权 Token，或通过[通用 External MCP](docs/external-mcp.md)连接第三方记忆服务，第三方不必使用 Gateway 数据库结构。不内置本地记忆回退。构建会清理旧扩展编译产物；升级后需重启旧进程，才能替换其工具清单。

记忆完整历史分页读取不切换运行中的 Harness，也不补入界面层的未完成澄清问题；已知失败回合保留空正文的终态标记，使 Gateway 能排除该轮已产生的片段，同时保留连续用户输入和成功重试对应的原问题。普通历史展示仍保留澄清交互，不新增空错误消息。见 [Web 历史说明](docs/web-ui.md)。

Gateway 记忆提炼改用后台 LlmRequest 分批合并，不派发维护 Work；续聊仅向模型发送上次记忆与新增成功回合。HogAgent 保持原生只读完整历史供 Gateway 校验增量游标，无需恢复 memory 扩展。见 [集成说明](docs/orchestrator-integration.md#full-history-for-agent-memory)。

## 可选的金融技能

金融应用可以按需安装[金融能力增强技能](https://github.com/hedgehog-finance/hedgehog-skills/tree/main/hogagent)。公司估值（`company-valuation`）、金融计算（`fin-calc`）和技术指标（`tech-indicators`）均不随 HogAgent 默认安装。将所需技能目录复制到 `<workspace>/.hogagent/skills/`，安装各自的依赖后重启 HogAgent。
