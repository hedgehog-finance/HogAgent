# HogAgent

[English](README.md) · [简体中文](README-CN.md) · [日本語](README-JA.md)

HogAgent is a general-purpose AI agent. Use it to answer questions, write and edit documents, analyze data, create presentations or automate tasks. Run it in a terminal or browser, or integrate it into an application through JSONL RPC.

- **Website:** [ciweiai.com/hogagent.html](https://ciweiai.com/hogagent.html)
- **Version:** `1.2.8` · **License:** [GPL-3.0](LICENSE)

## Capabilities

- **Task execution:** Quick answers from prior knowledge and supplied conversation content, without tool/Skill discovery or default report sections; external verification/actions require switching to Standard. Standard uses available tools; Long Task adds planning, checkpoints, audit and resumption. Audit availability and results are reported separately from task completion. See [mode boundaries](docs/configuration.md#conversation-mode-boundaries).
- **Tools and Skills:** File operations, shell commands, calculations, web search and page retrieval are available through tools. Five [built-in Skills](docs/skills.md#bundled-skills) cover Skill creation, charts, presentations, document conversion and spreadsheet conversion.
- **Extensions:** Five bundled modules. Sub-agent and file-delivery tools default on; artifact tracking is an always-on internal protocol with no tool. Compression is opt-in; external MCP tools require their own configuration. See the [current capability inventory](docs/capability-inventory.md).
- **Models:** Multiple model providers and custom OpenAI-compatible endpoints, with separate main-model and audit-model settings.
- **Response channels:** Shared instructions keep internal drafting out of ordinary answers; native thinking streams remain separate. See [channel controls and diagnostic limits](docs/configuration.md#thinking-level).
- **Web UI:** Streaming conversations, session history with [custom groups](docs/web-ui.md#session-management), user/workspace selection, model settings, Skills, tools, themes and file previews.
- **Integration:** stdin/stdout JSONL commands and events, session persistence, automatic context compaction and process/session/run context. Gateway supplies authenticated project bindings and owns its project metadata.
- **Mid-turn steering:** RPC advertises `supports_steering`; session/run guards and correlated acknowledgements let clients correct the active task safely. Unconsumed control messages are cleared when their Prompt Run ends, including model failures. See [RPC steering](docs/orchestrator-integration.md#steer).

The Pi Agent Harness is included in `src/vendor/`. HogAgent runs independently or as a subprocess of HedgehogGateway, an IDE plugin or another application.

Gateway development runs share the existing HogAgent user directory. Data Skills and models follow the selected service by default. See [configuration](docs/configuration.md) for explicit overrides and legacy Skill restrictions.

## Install and run

Requires **Node.js >= 22.19.0** on macOS, Linux or Windows. Shell-based Python workflows require a usable Python interpreter with `venv`.

```bash
git clone https://github.com/hedgehog-finance/HogAgent.git
cd HogAgent
npm install
npm run build

# Browser interface: http://localhost:9108
node dist/bin/hogagent-web.js --port 9108 --workspace /absolute/path/to/workspace

# Terminal conversation
node dist/bin/hogagent.js --mode interactive --user default --workspace /absolute/path/to/workspace

# Application integration
node dist/bin/hogagent.js --mode rpc --user default --session example --workspace /absolute/path/to/workspace
```

Run the launch commands separately from the repository root. Replace `/absolute/path/to/workspace` with your own absolute directory (quote paths containing spaces). Configure a valid API key before sending prompts; Web UI startup does not require one. Stop the Web UI with Ctrl+C and leave terminal chat with `/exit`. For an existing monorepo checkout, start in `hogagent/` and skip cloning.

Configure an LLM provider in the Web UI or `~/.hogagent/llm-settings.json`:

```json
{
  "provider": "hedgehog",
  "apiKey": "your-api-key",
  "baseUrl": "https://api.ciweiai.com/api/llm/v1",
  "modelId": "qwen3.8-flash"
}
```

Use the model available from your provider. Search settings live in `~/.hogagent/search_settings.json`; Skill credentials live in the corresponding Skill's `api-key` entry in `~/.hogagent/skills_config.json`. Standalone and Gateway-managed HogAgent share this configuration directory.

When a main-run `web_search` call finds missing provider configuration, HogAgent opens the existing on-demand settings guide in Web2 or its WebUI. If no search tool is exposed, the model directs the user to manual settings. URL fetching does not count as search. This adds no startup scans, extra model checks or test searches; the user saves credentials in settings and explicitly continues the task. See [web search setup](docs/web-search-setup.md).

Gateway synchronizes managed Hedgehog keys with their service endpoints and preserves model preferences and other providers. After editing a provider URL manually, supply the key for that address if required. See [configuration](docs/configuration.md).

## Workspace and runtime

`--workspace` selects the user's workspace; user mappings are stored in `~/.hogagent/user_settings.json`. Session history is stored in `~/.hogagent/sessions/<user-directory>/`. Workspace instructions come from `AGENTS.md` followed by `.hogagent/hogagent.md`; workspace Skills live in `.hogagent/skills/`.

Managed Quick conversations and stateless calls use [scope-specific workspace rules](docs/configuration.md#conversation-mode-boundaries) only when the Gateway section matches the reviewed template. Older or modified sections pass through in full. Personal text and standalone workspaces retain their instructions. Managed Work planning keeps the full workspace rules and requests only workflow_def JSON. The current run determines the response scope.

Sub-agents are limited to simple, bounded, independent subtasks; complex planning, investigation and integration remain with the main agent. Final reports must include eligible image companions: temporary screenshots need formal delivery copies and updated relative references before selection. See [artifact delivery rules](docs/artifact-manifest.md).

Standalone CLI and Web UI provision a fresh `default` user in `~/.hogagent/workspace/` (or `<HOGAGENT_USER_DIR>/workspace/`) when no workspace is supplied; existing mappings are reused. HogAgent creates `AGENTS.md` from its own versioned template, with no Gateway build or runtime dependency. Startup or workspace selection after an upgrade replaces older template sections. Add personal rules under the trailing `User Rules` heading: those rules, and any pre-existing unmarked file, are preserved. See [workspace instructions and upgrades](docs/configuration.md#workspace-instructions-and-upgrades).

Shell isolation is controlled by `sandboxMode` in `~/.hogagent/hogagent.json`. On macOS/Linux, `enabled` requires the OS sandbox, `fallback` permits an unsandboxed fallback, and the default `disabled` runs without OS isolation. Windows shell execution is unsandboxed. See [tool permissions](docs/tools.md) before choosing a deployment configuration.

## Development and evaluation

```bash
npm run check
npm test -- --run
npm run build
npm run test:readme
```

`npm run test:readme` exercises the built launch modes and RPC examples without an API key. See the [release validation record](docs/release-validation.md) for tested environments, live-provider coverage and limitations.

[RPC examples](examples/README.md) demonstrate application integration.

## Documentation

| Guide | Contents |
|---|---|
| [Current capability inventory](docs/capability-inventory.md) | 5 Skills, 5 extensions, exact tools and exposure conditions |
| [Architecture](docs/architecture.md) | Runtime, task orchestration and component boundaries |
| [Deployment](docs/deployment.md) | Installation and deployment |
| [Configuration](docs/configuration.md) | Models, search, shared settings and workspaces |
| [RPC protocol](docs/orchestrator-integration.md) | Commands, events and runtime context |
| [Tools](docs/tools.md) / [Skills](docs/skills.md) | Tool parameters and Skill development |
| [Extensions](docs/extensions.md) / [External MCP](docs/external-mcp.md) | Extension API and external services |
| [Artifacts](docs/artifact-manifest.md) | File classification and delivery |
| [Web UI](docs/web-ui.md) | Conversations, settings and file previews |
| [Development](docs/development.md) / [Troubleshooting](docs/troubleshooting.md) | Build, tests and diagnostics |

## Implementation notes

[Artifact source notes](docs/artifact-manifest.md#来源注释) use 20-character hash filenames. Full content verification and support for earlier paths are preserved.

The bundled chart parser includes the shared Markdown helper for numeric ranges, including amounts with thousands separators, and reference definitions. See [parser verification](docs/troubleshooting.md#shared-chart-parser-is-stale) for the standalone and monorepo checks.

Long Task permits saving evidence needed by later steps; classification only requires requested file deliverables. Gateway-managed tasks use concise material handoffs and on-demand source reads. See [context-efficient handoff](docs/long-task-prompt-audit.md#2026-11-04-材料与阶段交接优化).

2026-11-04: Automation now uses conversational authorization and runtime-driven setup/recovery, with seven dedicated tools removed. Explicit `[ASK_USER]` requests pause the task for a reply. MCP tools and exposure are unchanged. See [automation](docs/computer-automation.md).

Web2 mid-run intervention review distinguishes pre-enqueue media validation failures (`INVALID_INPUT`) from stale ownership (`CONFLICT`) and failures after queue dispatch (unknown delivery). Correlated errors leave the original Prompt Run running; clients must not replay unknown deliveries. See the [control protocol](docs/orchestrator-integration.md#steer) and [session audit](docs/harness-session-audit-2026-11-03.md).

Harness/session audit hardens Run-owned controls, cancellation and delivery boundaries, per-call token accounting, and shell process-tree termination. Quick reapplies its empty capability set on every prompt. Follow-up review puts live tool registration, mode scopes and session publication on one queue, delays orchestration completion until delivery settles, and makes overlapping shell cancellation idempotent. Queue callback reentry now fails explicitly; session publication waits for all prior cancellation hooks, including synchronous hook failures. See the [2026-11-03 audit and validation limits](docs/harness-session-audit-2026-11-03.md).

Prompt explanations for workspace customization and visual themes are shorter; capability, authorization and mode boundaries are unchanged. See [prompt composition and mode boundaries](docs/configuration.md#conversation-mode-boundaries).

The WebUI composer uses Hedgehog model catalog `name` values, falling back to `id`; selection and inference still use IDs. See [configuration](docs/configuration.md).

In development mode with the production API, data Skill credentials synchronize when the current Gateway account signs in, renews its credentials, or switches accounts, and all three legacy data Skills load normally. Restrictions remain in place for local and test APIs. The HogAgent configuration API saves preference overrides and retains managed credentials with their endpoints. It resolves the default Hedgehog model when loading a saved account. Gateway also syncs credentials for newly installed Skills before the first prompt when the agent pool is idle. See [configuration](docs/configuration.md).

Standalone builds validate bundled contracts and use committed chart-parser modules without requiring sibling frontends. In the monorepo, run `npm run web:parser` from `hogagent/` after changing the shared parser or Markdown fence helper, and include both generated modules in the change. Build/check run the parser freshness check separately after `contracts:check`; if it reports `Shared chart parser is stale`, follow the [snapshot recovery steps](docs/troubleshooting.md#shared-chart-parser-is-stale). Deployment packages, including Gateway payloads, retain the complete built WebUI asset directory; see [deployment](docs/deployment.md). For partial Gateway tests, explicit `--skills=off` disables Skills only in development mode (same original directory and ports); production shared credentials and default behavior are unchanged. See [development](docs/development.md) and [configuration](docs/configuration.md).

Windows checkouts preserve LF line endings for reproducible builds. Python setup accepts validated framework interpreter symlinks; downloads remain bounded to their announced size if a file grows during transfer.

Image/video input is distinct from ordinary file upload. Media references retain their original message through queued delivery, retries, audits and compaction. Native clipboard paste works with Ctrl+V on Windows and Cmd+V on macOS. See [multimodal input](docs/multimodal-input.md).

WebUI media audit: upload batches retain their intent before I/O, late events cannot restore an old Session input into a new Session, and video preview errors preserve the media attachment. See [Web UI](docs/web-ui.md).

Computer Use in Standard and Long Task requires host enablement. Desktop and browser availability are checked separately. Quick disables all tools, including read-only observation. See [computer automation](docs/computer-automation.md) for setup, recovery limits, and the distinction between automated tests and real-device validation.

When controls are ready, the Agent carries out the requested steps without asking separately to use the computer. If user action is necessary, it first asks for a reply or points to the setup card in chat. Only local steps require the Gateway computer or the standalone HogAgent host. Reply in the same conversation after completing them. The Agent verifies the original target before resuming.

Setup uses animated installation feedback and illustrated Mac/Windows host instructions, with the full risk notice collapsed by default. After completing the desktop steps, click the completion/check button to run the actual environment check; clicking it does not grant OS permissions or resume a task automatically.

The standalone WebUI (default port 9108) uses the same compact, step-based card: host and capability status, illustrated desktop instructions, collapsed diagnostics/consent, and a persistent action footer inside the settings dialog. Only changed browser settings show the Enable action; automation actions take effect through their own buttons, independently of the dialog's general Save. See [WebUI layout and checks](docs/computer-automation.md#9108-webui-设置卡片).

Desktop checks on macOS/Windows pass an explicit empty JSON object to the Driver CLI. This avoids waiting for piped stdin and incorrectly timing out after valid OS permissions; it does not loosen permission or capture validation.

Cua 0.38.0 catalog discovery tolerates only the optional resource-template endpoint's explicit method-not-found response. Managed automation rejects retired or unknown tool names before native dispatch, preventing new uncertain-action locks from guessed calls such as `screenshot`. Existing recovery locks remain subject to the normal recovery procedure. See [MCP diagnostics](docs/computer-automation.md#mcp-已连接但能力发现失败).

Managed native calls also release desktop ownership on explicit protocol rejection (`METHOD_NOT_FOUND`, `INVALID_REQUEST`, `INVALID_PARAMS`), while keeping the action outcome pending observation and reconciliation. Timeout, disconnect, asynchronous work, and unclassified server errors retain the uncertain lock. Finishing a Run, reconciling its business result, or waiting for owner/controller exit does not clear an existing uncertain lock; see [recovery](docs/computer-automation.md#中断与保守恢复).

Native completion is persisted before post-action observation, while ownership remains held through observation. Argument serialization happens before acquiring ownership. Lease initialization failures clean up their partial directory, concurrent release paths share one cleanup, and confirmed settlement clears uncertainty only on the same unreleased lease. Released or replaced owners cannot settle or modify a successor's lock.

Computer-use checks reject incomplete/asynchronous observations, bind Cua observations to the Driver session, and preserve the original target on mismatched post-action observation. Installation/repair acquires the existing desktop lease before changing shared runtimes. Checked arguments remain bound through dispatch, and linked recovery journals/control directories are rejected. See [recovery](docs/computer-automation.md#中断与保守恢复).

Cua session/cursor/display status, explicit `check_permissions {prompt:false}`, `health_report`, `verify_state`, `zoom`, and `clipboard_read` remain read-only. If a close/quit removes the original window, recovery can collect absence evidence from a fresh same-PID window listing including off-screen windows. A fresh observation permits deciding the next step; the action remains unknown, and absence alone never proves payment success. Model judgment and conversational authorization replace the retired payment tools and classifier.

Onboarding recovers from missing responses: the WebUI releases timed-out requests, offers installation-state refresh and session synchronization, and ignores late replies. Checks wait up to 90 seconds, installation/repair up to 16 minutes, and progress reads up to 15 seconds. A timeout does not claim that the host operation stopped; refresh or check before retrying. See [flow validation](docs/release-validation.md).

First-use and in-chat setup guidance now identifies the execution host and OS permission steps. The terminal can request the official macOS permission UI, but the user must enable CuaDriver in System Settings on the execution Mac (or an existing remote desktop), then recheck. Opening the guide never grants access or resumes an action automatically.

Automation audit: failures before native dispatch release desktop ownership; opaque suspended inputs cannot resume, and a damaged WebUI recovery entry does not block other sessions; payment authorization now follows the conversational rules. See [validation](docs/release-validation.md) for regression results.

Follow-up fixes recheck unknown outcomes after waiting for desktop ownership and invalidate prepared actions and Cua element references across native reconnects or session changes.

Setup-state audit: installation replies do not synchronize session state; stale replies are discarded. New Runs revoke old continuation requests, and an accepted continuation is consumed once.

The configuration model catalog exposes supported thinking levels using the same capability rules as the runtime. Web2 can save model and thinking depth together through the existing settings API; new or changed unsupported selections fail before persistence. A full settings form can retain an unchanged preference previously preserved by a model-only save. See [configuration API](docs/configuration-api.md).

In chat, [search setup](docs/web-search-setup.md) takes two steps. If loading or saving fails, you can retry without losing your input. After saving, sync the settings and choose whether to resume the task. In the standalone WebUI (port 9108), select a search provider and expand the advanced options as needed. Leave the API key blank to keep the saved key for that provider.

Web2 and the standalone WebUI show the Computer Use setup guide when a task needs it. You can also open the guide or return to a deferred task from the **…** menu in the message box under computer and browser controls. Once setup is complete, a short prompt lets you resume the task. It disappears when the message is sent. If sending fails, the standalone WebUI keeps your draft, attachments, and the option to resume.

Opening Computer Use settings starts an environment check and shows its progress and results. The standalone WebUI also runs the check when you open the **System** panel or reconnect while it is open. You can check and repair the host even when viewing a read-only conversation. Resuming a task still requires permission to send messages. Automatic checks never install software, enable controls, or request system permissions. If the check request fails to send, you can retry immediately.

When all three steps pass, both interfaces show three green check marks and remove the blue highlight from the completed steps.

### Agent long-term memory

Native memory extension / 59101 settings are retired. Gateway synchronizes the optional `hog-gateway-tools` Skill into the workspace for memory and knowledge access via General MCP. Content is distilled knowledge, at most 1800 cl100k_base tokens. Gateway captures successful business Work and explicitly enabled Chat; ordinary Chat does not authorize persistent writes. See [memory contract](docs/orchestrator-integration.md#full-history-for-agent-memory) and [Skill routing](docs/skills.md#unified-long-term-memory-skill).

HogAgent WebUI and Gateway Agent settings no longer offer a native-memory switch/URL; stale clients receive a retired-setting error before any settings are saved. Standalone users can configure the Gateway Skill as an external client or connect another memory provider through [External MCP](docs/external-mcp.md), with no required Gateway database schema. No local native-memory fallback is bundled. Builds remove stale compiled memory-extension files; restart an older process after upgrading to replace its tool inventory.

Full-history capture reads persisted conversation pages without rebinding the running Harness or appending an unfinished clarification from display state. Known failed turns retain an empty-content terminal marker so Gateway discards earlier partial replies without losing consecutive user inputs or the original question on a successful native retry; ordinary display history is unchanged. See [Web UI history](docs/web-ui.md).

Gateway memory capture uses background LlmRequest batching, without maintenance Work. Follow-up capture sends the previous memory and newly completed turns; the read-only full-history API remains necessary for local prefix validation. See [the integration contract](docs/orchestrator-integration.md#full-history-for-agent-memory).

## Optional financial Skills

For financial applications, install [financial Skills from Hedgehog Skills](https://github.com/hedgehog-finance/hedgehog-skills/tree/main/hogagent) as needed. `company-valuation`, `fin-calc` and `tech-indicators` are available separately. Copy each selected Skill into `<workspace>/.hogagent/skills/`, install its dependencies and restart HogAgent.
