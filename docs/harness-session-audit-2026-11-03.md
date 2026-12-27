# HogAgent 提示词、Harness 与会话审计

Web2 运行中干预补充复审：未调用 Harness 队列前的媒体准备错误明确返回 `INVALID_INPUT`；Session/Run 变化继续返回 `CONFLICT`。队列调用开始后的其他错误保持结果未知，不能据此自动重发。Gateway 保留原生分类，前端分别恢复可编辑的暂停消息或保留待确认保护。新增两项边界回归，与 RPC 集成测试共 80 项通过，`npm run check` 通过；控制指令的交付状态和错误分类见 [RPC 协议](orchestrator-integration.md#steer)。

日期：2026-11-03。审计基于当前工作区，保留审计开始前已有的未提交改动。P0–P3 均纳入修复范围；采用局部重构与有明确失败边界的修复，不修改 `src/vendor/` 或 `local-docs/`。

## 范围与判断依据

- 提示词：`SYSTEM.md`、`STANDALONE.md`、动态 `system-prompt.ts`、指令快照/调用 scope，以及 Gateway `runtime/hogagent.md` 1.4.5。核对 Quick 排除研究流程、主会话与规划/分组/审计/子 Agent 的格式隔离、冻结规则继承与当前工具目录。未发现需要改写上述模板的新增冲突。
- 会话与状态：RPC 队列及即时控制、Session 替换、Prompt Run 所有权、模式切换、Long Task 澄清/恢复/最终交付、自动压缩和异常清理。
- 事件：`message_end`、`thinking_end`、`turn_end`、`agent_end`、`orchestration_completed`、`abort_completed` 的结果与归属；区别内部 Harness 回合和外层 Prompt 生命周期。
- 权限：实际激活工具、动态注册事务、审计只读代理、项目根/路径校验及 Shell 生命周期。沿用现有沙箱和授权模型，不把提示词当作 OS 权限隔离。
- Token：主模型历史/事件、分类重试、评分及子 Agent 用量；区分历史展示快照、增量消费、上下文估算与账单事实。
- Windows：drive/UNC 路径、PowerShell/Git Bash 选择、UTF-8、`windowsHide` 与取消进程树调用。没有 Windows 主机，不宣称完成 Windows 真机验收。

## 已修复问题

| 级别 | 触发条件与影响 | 修复与证据 |
| --- | --- | --- |
| P1 | steer/follow_up 在异步准备媒体期间原 Run 结束，随后可能进入新 Run；follow_up 未核对 expected_run_id | 合并为一个控制入口，冻结 Harness/Run 所有者，在异步边界后复核再入队；陈旧控制、非法文本回归 |
| P1 | Shell 取消/超时只杀外壳，Node/Python 子进程仍可能执行写入 | POSIX 独立进程组终止；Windows 原生 taskkill `/F /T`；真实子进程延迟写入的取消和超时回归 |
| P2 | Quick/Standard 在首个模型请求前取消，直接返回而没有 agent_end | 统一进入外层取消终态；两种模式分别验证模型未启动且只产生一个 cancelled 终态 |
| P2 | 会话准备后重置状态抹去取消；旧取消钩子未结束时新 Prompt 已开始 | 保留取消 epoch；新 Prompt 等待前次取消钩子 settle；发布期间取消和延迟扩展清理回归 |
| P2 | Harness 异步准备时尚未安装内部 AbortController，取消或子调用超时后仍可能启动模型 | 主/子 Harness 在 provider dispatch 前复核取消；审计额外核对已超时/已结算；真实 Harness 准备竞态及审计超时回归 |
| P2 | Standard/Quick 忽略交付钩子的 false 结果，可能报告成功；异常钩子还会触发 Harness 二次错误路径 | 消费 false/异常，在事件桥内发出唯一 error 终态；交付失败回归 |
| P2 | Long Task 在异步交付期间取消，仍报 completed 并删除恢复记录 | 交付后复核取消，把终态交回外层 Prompt，保留恢复状态；取消交付回归 |
| P2 | 初始化 automation/search Run 失败发生在清理边界之外，遗留 current_run 阻塞后续消息 | 将初始化纳入拥有该 Prompt Run 的 try/finally；初始化故障回归 |
| P2 | 并发工具注册失败回滚可能覆盖另一个已经提交的注册 | 注册/移除事务串行化；移除排在注册之后执行；并发回滚及同名移除回归 |
| P2 | 分类重试/子 Agent 对缺失 totalTokens 的调用少计总量，聚合后才归一化还会丢失混合统计 | 公用逐调用归一化，保留 provider-only total 与 component-only 调用；主事件和历史使用同一口径 |
| P2 | 自动压缩缓存只绑定历史分支，不包含下一条消息大小，较长消息可复用旧容量结果 | 缓存键加入待发送文本 token 估算；相同历史、增大文本的超限回归 |
| P3 | Quick 仅首次进入时清空能力及关闭缓存，连续消息可能继承两轮之间刷新的设置 | 每次 Quick Prompt 重申工具/Skill 空集与缓存设置，思考偏好仍只在进入时保存 |
| P3 | 合法 `..notes` 子目录被误判为父目录穿越 | 按完整 `..` 路径段判断；POSIX、Windows drive、UNC 正反例 |
| P3 | 已结束 Shell 仍保留 abort listener；取消后启动及异步 fallback 构造异常未收敛 | 启动前拒绝取消、完成清理 listener、关闭 stdin、同步构造失败返回工具错误；相关回归 |
| P3 | 子 Agent 把父任务取消/关闭也记录为 timeout，误导事件和历史状态 | 单独保留截止时间原因；主动取消返回 cancelled，只有实际截止时间到达返回 timeout；两类结果分别回归 |
| P3 | 主 Harness 最后一个允许回合已经给出最终回复，仍被硬上限判为失败；无工具最终回复还可能收到强制收尾 steering | 仅仍需处理工具结果时提醒/终止；边界最终回复和未完工具循环分别回归 |

取消的 fire-and-forget Harness abort 调用也补齐拒绝处理，避免扩展钩子失败演变为未处理 Promise rejection。控制消息仍沿用原 RPC/事件协议，没有新增业务接口或旁路。

## 复审过程

第一轮确认并修复跨 Run 控制、终态和初始化清理，48 项定向回归通过。第二轮扩展到统计、压缩缓存、路径与 Shell，首轮全量 113 个文件、1228 项通过、21 项跳过。第三轮沿取消链复审 Session 准备、Harness 准备、子 Agent/审计准备和动态工具事务，补齐新的竞态回归；随后重跑全量与类型/契约检查。

最终结果见下方验证记录。当前已确认的问题均有对应修复；未发现必须改动整体架构才能收敛的阻塞项。该结论限于本次代码路径和验证范围，不等同于证明所有运行环境没有缺陷。

## 验证记录与边界

- 最终全量 Vitest：**113 个测试文件通过；1242 项通过，21 项跳过**。
- TypeScript、生成契约与静态资源一致性检查通过；最终 `npm run build` 通过。
- 构建产物启动冒烟全部通过：CLI help/version、程序入口、真实 Harness 媒体 hooks、RPC、interactive、认证 WebSocket、工作区规则升级，以及 basic-chat/mode-switching/tool-usage/delivery/workflow 示例。
- `git diff --check` 通过；本次未修改 Pi vendor 与 `local-docs/`。最后补充的 timeout 非法参数检查纳入最终全量和构建。

- 测试使用模拟 provider、真实 Harness/临时会话与文件，以及本地 HTTP/stdio MCP fixtures；POSIX Shell 取消/超时使用真实子进程。
- 没有调用真实付费模型，没有做线上部署或安装包发布；Windows、Linux 真机及主动脱离进程组的守护进程不在本机实测范围。
- Windows Shell 原有 UNSANDBOXED 边界保持不变；本次进程树终止修复不构成 Windows 文件沙箱。
- 首次沙箱内全量运行因本地监听限制出现测试启动超时，已中止；后续获准在沙箱外完成本地集成回归。没有以这些超时判定产品缺陷。
- 代码与文档保留为工作区改动，未提交；没有覆盖原有改动。


## 追加复审：本次修复的竞态、状态泄漏与兼容性

按用户追加要求复审上一轮变更，确认并修复 4 项 P3 及以上问题：

| 级别 | 问题 | 修复与回归 |
| --- | --- | --- |
| P2 | 工具事务入队时捕获旧 Harness；会话准备也可能读到尚未完成或稍后回滚的工具目录，导致新会话丢工具或保留失败注册 | 执行事务时获取当前 Harness；异步写入期间工具快照只暴露已提交目录；会话发布与注册共用队列，发布前重新同步已提交目录。覆盖排队注册跨替换、准备期间注册提交/回滚、目标写入失败保持旧会话 |
| P2 | 注册 setTools 与 Quick/规划/最终回复 setActiveTools 各自异步写入，后完成的注册可能重新激活已禁用工具；恢复时还可能引用已移除工具 | 主会话工具范围切换统一进入注册队列，恢复范围过滤已移除工具。覆盖延迟注册与空工具范围交错、范围生效后的新增注册、已移除工具恢复 |
| P3 | 超时之后取消、但 shell 尚未关闭时重复启动进程树终止；Windows taskkill 为异步子进程，重复终止会扩大进程竞态 | 终止入口加一次性状态锁；覆盖 timeout 与 abort 交错，确认只终止一次并等待 close |
| P3 | Long Task 在等待交付前已发 orchestration_completed，交付期间取消后外层再次发送相同结束事件 | 交付结算后再发编排结束事件；取消时把编排和 Run 终态一起交给外层。保留审核 Key 失败降级 Standard 的原有结束语义 |

会话切换的 abort 等待及扩展替换通知均放在注册队列之外，避免执行中工具或 onHarnessReplaced 再次注册造成死锁；单独回归覆盖两个阶段的注册。没有增加 RPC 接口或修改 vendor；所有修复均为局部边界调整，没有发现必须整体重构的阻塞项。

追加验证结果：

- 最终全量：**113 个测试文件通过，1250 项通过、21 项跳过**。
- 新增/强化的交错场景及兼容性定向回归通过；最后一次定向运行 4 个文件、48 项通过；提交前快照断言另纳入最终全量。
- 类型/契约检查、最终构建通过。
- 最终构建的 README 冒烟全部通过（含 full-session）；使用本地模拟模型，未调用真实付费 provider。
- 中间一次全量的原有 web-fetch `.invalid` 域名参数用例超过 5 秒；单独复跑 10 项通过，随后最终全量通过。未据此修改网络实现或放宽测试断言。
- `git diff --check -- hogagent` 通过。README、architecture、extensions、tools、orchestrator-integration 与本报告同步更新。

本轮范围内未再发现未修复的 P0–P3 问题。Windows 仍限协议/调用测试，未做真机验收；未修改 vendor、未提交代码。


## 再次复审：工具队列、会话切换、取消与扩展回调

本轮确认并修复 3 项 P2；均先补充回归并确认旧实现失败，再应用局部修复：

| 级别 | 问题与复现 | 修复边界 |
| --- | --- | --- |
| P2 | 真实 Harness 的 awaited `tools_update` 订阅器再次 await 注册，内层任务排在正在等待它的外层事务之后；旧实现确定性超时 | 使用 Node AsyncLocalStorage 标记正在运行的队列事务，拒绝同一活动事务的异步后代重入；回滚及独立排队保持可用。事务结束后继承上下文的回调仍可正常入队，不使用超时或并行执行绕过锁 |
| P2 | 旧 Prompt 已停止，但即时 abort 的扩展清理仍挂起时，新建/恢复/可写切换先发布新会话，随后旧回调修改新状态、abort_completed 也被标到新会话 | 共享取消完成屏障；会话发布前等待旧取消，等待期间不占工具队列。覆盖 new/resume/同会话快速 resume/可写 switch、取消回调移除工具、失败后释放；终态输出失败也在 finally 释放屏障 |
| P2 | notifyAgentAbort 在遍历时直接调用 hook().catch；某个扩展同步抛错使遍历中断，后续 hook 不执行，已经启动的 hook 也不再被整体等待 | 每个扩展在独立 async try/catch 内调用，等待所有回调；故障注入验证后续回调仍运行、先前挂起回调结束前不结算 |

兼容性边界：没有变更 RPC 事件名或字段；onHarnessReplaced 与取消回调仍能 await 工具注册/移除。仅禁止 awaited 工具更新回调重入其所属队列；这条原有文档限制现在由运行时执行。只读历史不进入取消等待。没有修改 vendor、引入新依赖或增加业务接口，也没有需要整体重构的阻塞项。

验证：

- 最终定向回归：4 个文件、61 项通过。
- 最终全量：**114 个文件通过，1258 项通过、21 项跳过**。
- 最终类型/契约检查及构建通过。早期检查发现新增测试 fixture 的类型字段不完整，已补齐。
- 构建产物冒烟全部通过：CLI、RPC、交互式输入、WebSocket、模式切换、工具/交付/工作流及 full-session。
- `git diff --check -- hogagent` 通过；README、architecture、extensions、orchestrator-integration 与接口注释同步更新。

本轮范围内未再发现未修复的 P0–P3 问题。

本轮仍使用本地模拟模型与临时会话；Windows 未做真机验证。修改保持在工作区，未提交。
