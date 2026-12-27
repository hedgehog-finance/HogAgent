# HogAgent Configuration Reference

Gateway development launchers share the original ~/.hedgehoggateway and ~/.hogagent directories and ports. Only one configuration runs at a time. Stop Gateway and standalone HogAgent before changing services, then log in again; HogAgent persists the selected endpoint/key pair through its existing configuration API. Projects and business data are not moved or removed. See the [configuration API](configuration-api.md).

Development data Skills and models default to the selected service and account. Gateway pairs the data key with that service’s `/api/data` URL. Only an explicit `--skills=prod` for local or preproduction uses a borrowed production data key. Production sign-in ignores stale copies. The three legacy data Skills remain disabled on local and preproduction. Use `--skills=off` to disable all Skills and skip seeding. Only `--llm=prod` borrows a production model key. Gateway uses the HogAgent configuration API to persist credentials in the shared user directory. Restart and sign in again after switching services.

With `HEDGEHOG_DEV_ENDPOINTS=1` and non-production `NODE_ENV`, `hedgehog-company-index-data`, `hedgehog-macro-industry-data`, and `hedgehog-news-reports` are excluded during startup/reload and skipped by credential seeding only when the selected API is not `https://api.ciweiai.com/api`. Production-API development loads them and synchronizes their shared `api-key` on login, renewal and account changes. Their external scripts still read production HOME; the user chose to leave that repository unchanged. Files and saved entries are retained, and production still loads them. This is Skill availability policy, not an OS sandbox against arbitrary manually invoked scripts. Standalone test instances need the same development marker as managed instances.

LLM `providerBaseUrls.hedgehog` retains the managed endpoint even when a third-party provider is active, so model discovery and switching back cannot send a test key to the production default. Existing model preferences and disabled audit remain unchanged. Main and audit models inherit environment credentials only for the same provider and service address. Changing the address in Gateway clears the key in the edited field before model discovery. Cached keys retain their associated addresses, and the client cannot overwrite those associations directly. User sk-/api- keys never enter Web2/App bundles.

## Configuration Priority

```
CLI args  >  --config file  >  llm-settings.json  >  workspace config  >  user config (~/.hogagent)  >  env vars  >  defaults
```

> **Note:** The `--config` file is a config source that provides values but does NOT override CLI arguments. It takes precedence over llm-settings.json.

---

HogAgent compares editable preferences with the current defaults on save. Missing fields are resolved at load time and during live updates. Resetting an override removes it from disk. This covers model and thinking preferences, compaction, audit limits, system options, supported search options, theme and Skill task flags. The standalone process uses the environment supplied by its launcher. It does not read the Gateway or Web2 dotenv files.

For a configured Hedgehog account, model selection, configuration reads and live reload all resolve the same omitted default model ID. Credential renewal preserves this behavior. An empty configuration does not select a provider, and an explicit model or a third-party provider keeps its own selection.

An explicit audit shutdown (`provider: "close"`), credentials, their endpoint bindings, automation consent and unknown settings survive preference saves. Zero audit retries is an override whenever the environment default differs. Session-free system updates and the running agent share the same save routine. Only the separate automation action may change consent.

## Default Directories

| Directory | Path | Override |
|-----------|------|----------|
| User config | `~/.hogagent/` | `HOGAGENT_USER_DIR` env var |
| Default workspace | Registered user mapping; `<HOGAGENT_USER_DIR>/workspace` on first use | `--workspace` CLI flag |
| Project root | Auto-detected from HogAgent installation | `HOGAGENT_PROJECT_ROOT` env var |

## Workspace Instructions and Upgrades

Standalone workspace selection (CLI/RPC or Web UI) and `createHogAgent()` initialize `<workspace>/AGENTS.md` before reading instructions. A fresh `default` CLI/Web user is automatically registered at `<HOGAGENT_USER_DIR>/workspace`, normally `~/.hogagent/workspace`; `default` is a user key, not a required directory name. An explicit workspace or existing user mapping takes precedence. Other unknown named users still require `--workspace`. The programmatic default also honors `HOGAGENT_USER_DIR`.

HogAgent ships its own template, currently **1.0.2**, compiled from `src/standalone-agents-template.ts`. The template covers objective task execution, Skill use, files, delegation and delivery. Upgrading from 1.0.1 removes the financial role from the managed section and preserves personal instructions. Neither generation, build nor runtime reads Gateway templates. Native execution/protocol rules remain in `SYSTEM.md` and `STANDALONE.md`. Sub-agents may execute only simple, bounded, independent subtasks; complex tasks stay with the main agent. Native instructions also require eligible delivery copies for temporary report images, updated references and complete companion selections.

The generated file has this structure (the full template replaces the abbreviated content below):

```markdown
<!-- hogagent:managed-agents:start -->
# HogAgent Workspace Rules
version: 1.0.2

...HogAgent-maintained rules...
<!-- hogagent:managed-agents:end -->

# User Rules / 用户自定义规则

Always answer in Chinese unless I request another language.
```

Add personal rules **after the end marker**, under the final user heading. On startup or workspace selection, a newer bundled template replaces only the marked section; text outside it is preserved, including whitespace and line endings. Same-version files are not rewritten, and opening the workspace with an older HogAgent never downgrades its rules. An existing file without markers is preserved in full after the new template and user heading. Edits inside the managed section survive only until a template upgrade.

Upgrade the installed code and rebuild, then restart CLI/Web UI (or recreate the programmatic instance). Template versions are independent of the package version; a package update with the same template version leaves the file untouched. Personal rule edits become visible at the next top-level execution boundary, while active executions and their children retain their existing instruction snapshot.

Malformed markers or versions, unreadable files and non-regular files (including symlinks) cause an explicit startup error instead of replacement. Restore the markers/version or back up the file and remove both markers to import it as personal rules. Writes use a temporary file and atomic replacement; a failed replacement leaves the original intact. Under `HOGAGENT_GATEWAY_MANAGED=1`, this initializer does nothing: the host continues to own its instructions. Standalone access to a previously shared workspace treats an unmarked existing file as preserved user content.

### Windows paths and permissions

Gateway and standalone HogAgent use the same `HOGAGENT_USER_DIR`, defaulting to the current OS user's `.hogagent` directory (`%USERPROFILE%\.hogagent` on Windows). The override must be an absolute native path. Drive paths, spaces, Chinese characters and UNC syntax are supported; `D:relative`, root-relative paths, `~`, literal `%USERPROFILE%` and surrounding quote characters are rejected. Expand variables in the launching shell first, and give both applications the same environment:

```powershell
$env:HOGAGENT_USER_DIR = Join-Path $env:USERPROFILE '.hogagent'
# Or an absolute directory with the current user's access permissions:
$env:HOGAGENT_USER_DIR = 'D:\刺猬数据\HogAgent 配置'
```

The PowerShell quote delimiters above are shell syntax, not part of the environment value. In JSON, escape backslashes (`"D:\\刺猬数据\\HogAgent 配置"`) or use forward slashes. Installation paths and user configuration paths have separate roles; configuration is not written into the installation directory. Different Windows service accounts have different profiles and do not share credentials automatically.

Configuration files use UTF-8; readers accept a UTF-8 BOM and CRLF. UTF-16 output from Windows PowerShell 5's default redirection is not accepted. Save as UTF-8 explicitly.

Windows uses directory/file ACLs, not POSIX `0600`, to control access. The current OS user needs permission to read existing files, create temporary files, and replace files in the configuration directory (normally **Modify** inherited by child files). New temporary files inherit the directory ACL; atomic replacement does not preserve special ACLs applied only to the old file. Protect the directory itself, especially when overriding the default profile path. The application does not elevate privileges, grant Everyone access, or remove read-only attributes. On POSIX, new configuration directories use `0700` and new configuration files use `0600`.

Only `ENOENT` means no saved file. Permission/lock failures are reported with the operation, filename and OS error code instead of falling back to missing Keys or stale environment values. Failed replacement keeps the original file and attempts to remove its temporary file. If Windows also denies cleanup, the error still propagates; resolve the directory permissions/lock before retrying. Local regression coverage is in `test/unit/config-permissions.test.ts` and `test/unit/config-persistence.test.ts`; native Windows validation is tracked by the Gateway project.

## Process Runtime Context

An orchestrator may initialize process-scoped, model-visible attributes from a strict JSON file:

```bash
hogagent --mode rpc --workspace /absolute/workspace \
  --runtime-context-file /absolute/config/process-runtime-context.json
```

```json
{
  "schema_version": "1.0",
  "attributes": {
    "deployment": "gateway-pool-a"
  }
}
```

The file path must be absolute. The file and the accepted process-context JSON value are each limited to 32 KiB, and the JSON root has a maximum object/array depth of 16. Programmatic consumers can pass the same object as `CliArgs.processRuntimeContext`; they must not provide both inputs. Runtime context is not part of the configuration priority chain and is never persisted. HogAgent derives workspace, user, mode, process ID, platform, and architecture instead of accepting overrides for them.

Session and current-run values use the existing JSONL RPC commands. See [RPC Protocol](./orchestrator-integration.md#native-runtime-context).

---

## Configuration Files

All located in `~/.hogagent/`:

### `llm-settings.json` (Recommended for LLM config)

Automatically saved by the WebUI settings panel, can also be manually edited:

```json
{
  "provider": "hedgehog",
  "apiKey": "your-api-key",
  "baseUrl": "https://api.ciweiai.com/api/llm/v1",
  "modelId": "qwen3.8-flash",
  "thinkingLevel": "high",
  "compaction": {
    "autoCompactThreshold": 0.75
  },
  "audit": {
    "provider": "openai",
    "apiKey": "sk-...",
    "baseUrl": "",
    "modelId": "gpt-4.1",
    "minPassScore": 70,
    "maxIterations": 2
  }
}
```

`artifact-manifest` is an always-on internal protocol extension and does not need a configuration entry. A legacy entry with `enabled: false` is ignored so every completed task still receives a validated Manifest snapshot.

| Field | Type | Description |
|-------|------|-------------|
| `provider` | string | LLM provider name |
| `apiKey` | string | API key |
| `baseUrl` | string | API base URL |
| `modelId` | string | Default model ID to use |
| `thinkingLevel` | string | Thinking depth (`low`/`medium`/`high`) |
| `compaction.autoCompactThreshold` | number | Auto-compaction trigger threshold (`0 < value < 1`, default: 0.75) |
| `audit` | object | Audit model configuration (optional) |
| `audit.minPassScore` | number | Minimum passing audit score (default: 70). Pass/fail is decided by `score >= minPassScore`; the audit LLM's `passed` field is record-only. Timeout / turn-cap / model-unavailable fallbacks are skipped, not passed, regardless of this threshold. Invalid values (non-numeric / out of 0-100) are clamped to `[0, 100]` or fall back to `70` |
| `audit.maxIterations` | number | Maximum retry count. Must be a non-negative safe integer; `0` disables audit-driven retries, default is `2`, and no separate product maximum is imposed. `save_settings` rejects an invalid supplied value before persistence. Invalid environment or historical persisted values are warned and read as `2` |

> Intent classification and its optional JSON-format repair share one fixed **60-second total budget**. Each audit run is separately bounded by a fixed **3-minute timeout** and a **100-turn cap** (not configurable). A skipped audit returns `skipped: true, passed: false`; `score: 0` is a placeholder, not a verified grade. Execution can continue, but the final reply must disclose the verification limitation.

Model discovery is optional. When `baseUrl` is supplied it takes precedence over provider presets; HogAgent accepts an API root, a versioned root, a complete `/chat/completions`/`responses` URL, or `/models` itself and derives model-list candidates. For an unversioned root it tries both `<base>/models` and `<base>/v1/models`. Custom providers may be queried without an API key. If discovery fails, the Web UI keeps direct model-ID input available for both the main and audit models.

Hedgehog discovery preserves LiteLLM catalog `name` values alongside `id`. The WebUI composer displays `name` for Hedgehog options, falling back to `id` when the name is missing or blank. Option values, saved settings and inference requests continue to use the original ID; other providers retain their existing composer labels.

Gateway-managed Hedgehog credential synchronization updates the issuing service's `baseUrl` together with its nonempty key, for both Hedgehog main and audit models. Switching local/test/production must not leave a new key pointing at the previous environment. Model IDs, thinking preferences, disabled audit and non-Hedgehog provider settings remain unchanged. Use a separate Custom provider for a user-managed proxy endpoint; the managed Hedgehog endpoint follows Gateway's credential source.

Missing, invalid, too-small, or legacy 200,000-token windows use the product default of 500,000 tokens; other explicit valid windows are preserved. Unknown model IDs may be selected and are validated by the provider on the next call. Before inference, a pasted terminal `/models`, `/chat/completions`, `/responses`, or `/messages` path is reduced to the SDK API root, so successful discovery cannot leave a duplicated runtime path. An explicitly empty custom-provider API key overrides inherited environment credentials; HogAgent supplies only an in-memory placeholder required by the OpenAI client and does not persist it. When WebUI intentionally omits a non-custom Key that came from the environment, `save_settings` preserves that live credential instead of writing an empty replacement. Gateway-managed and standalone HogAgent share persisted credentials: LLM keys in `llm-settings.json`, and data API keys in each corresponding Skill entry of `skills_config.json`. Gateway calls the [HogAgent configuration API](configuration-api.md) on login, renewal, key updates and account switches, even without a connected Agent. HogAgent owns file persistence and model discovery; Gateway internal services continue using its account keys.json. Managed mode neither strips these keys nor prevents saving them; omitted keys preserve existing credentials. MCP credentials retain their separate process-environment contract. Existing `set_model`, `set_llm_provider`, and `save_settings` request shapes remain supported, and queued changes apply before the next turn.

Provider changes never inherit a different provider’s Key, URL or model: omitted keys use only the destination provider cache, otherwise clear; omitted URL/model fields clear. This merge policy is shared by the management API and runtime settings, including partial audit updates. Gateway runtime notifications use `save_settings` with `reloadPersistedLlm: true` to read the latest persisted configuration at execution time without writing a stale snapshot back.

An explicit empty Key clears a credential; omitting it preserves the saved value. Key updates through `save_settings` keep the active provider cache and live configuration consistent. Merge writes refuse to overwrite malformed shared JSON and use atomic replacement with POSIX mode `0600` or inherited directory ACLs on Windows. Restart an already-running standalone WebUI after Gateway switches accounts or replaces credentials; sharing files does not hot-switch an unrelated process.

### `search_settings.json` (Recommended for search config)

```json
{
  "provider": "brave",
  "active_provider": "brave",
  "api_key": "your-api-key",
  "providers": {
    "brave": { "api_key": "..." },
    "tavily": { "api_key": "..." },
    "bocha": { "api_key": "...", "freshness": "noLimit", "categories": ["technology"] },
    "metaso": { "api_key": "...", "mode": "simple" },
    "zhipu": { "api_key": "...", "model": "glm-4-flash" },
    "volcengine": { "api_key": "...", "model": "doubao-pro-latest" },
    "google": { "api_key": "...", "cx": "..." }
  }
}
```

| Field | Description |
|-------|-------------|
| `provider` | Selected search provider, falling back to `HOGAGENT_SEARCH_PROVIDER` and then `custom` |
| `active_provider` | Compatibility field that mirrors the saved provider selection |
| `api_key` | Legacy key for the selected provider only |
| `providers` | Per-provider independent configuration (overrides top-level `api_key`) |

The settings form and search tool resolve the same provider options. Saved keys retain their destination. Changing that destination without supplying a replacement key clears the previous key. Environment keys apply only to the corresponding provider and its configured default destination. Options matching their defaults are omitted unless needed to bind a credential.

### `user_settings.json`

Per-user workspace mappings and UI theme selection:

```json
{
  "user-id": {
    "workspace_dir": "/path/to/workspace",
    "theme": "fintech"
  }
}
```

For `hogagent-web`, an explicit `--workspace` or `--default-workspace` updates the `default` user's mapping while preserving its other fields. If neither option is supplied, the existing mapping is reused. A connection-level WebSocket `workspace` query overrides the server default for that user and persists the new mapping.

Gateway starts HogAgent with `--user <raw-user-id> --workspace <workspaceRoot>`. HogAgent registers this explicit workspace even when `HOGAGENT_GATEWAY_MANAGED=1`, updating only that user's `workspace_dir` and preserving its theme and other users' entries. The file belongs to HogAgent under `HOGAGENT_USER_DIR` (default `~/.hogagent`); Gateway does not write it directly. Subsequent standalone CLI/WebUI connections for the same user resolve the updated workspace and its `.hogagent/skills/`. Existing processes and saved session CWDs are not changed; reconnect WebUI and create a new session after switching workspaces.

WebUI validates a user restored from its URL or browser storage before connecting. A user missing from this file is treated as stale browser state and automatically replaced with `default`. This stale-user fallback is WebUI-only; standalone CLI and RPC automatically provision `default` but must still register other unknown users by supplying a workspace.

### `hogagent.json` (System-level settings)

`save_settings` validates a supplied `sandboxMode` before writing either the LLM settings or system settings. A mixed request with an invalid mode is rejected without partially saving its LLM fields.

```json
{
  "sandboxMode": "disabled",
  "explicitCache": false,
  "showCacheStats": false,
  "pythonPath": "/absolute/path/to/python3",
  "extensions": [
    { "name": "content-compressor", "enabled": false, "config": { "textThreshold": 5000 } },
    { "name": "sub-agent", "enabled": true, "config": { "maxTurns": 50 } },
    { "name": "delivery-manager", "enabled": true }
  ]
}
```

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `sandboxMode`（Windows 不支持沙箱） | `enabled` \| `fallback` \| `disabled` | `disabled` | On macOS/Linux, `enabled` requires the OS sandbox and disables Bash if initialization fails; `fallback` prefers isolation but uses an unrestricted bare shell if any sandbox dependency or validation fails; `disabled` always runs a shell directly with the HogAgent process account's filesystem permissions. Applies after reconnect/restart. Windows ignores every value and always uses an `UNSANDBOXED` Windows PowerShell or verified Git Bash; `cmd.exe` is unsupported. |
| `explicitCache` | boolean | `false` | Enable Anthropic-style cache_control for Qwen models |
| `showCacheStats` | boolean | `false` | Display cache_read/cache_write token counts |
| `pythonPath` | string | auto-detect | Preferred absolute interpreter used to create `python-venv` under the HogAgent configuration directory; if unusable, HogAgent continues through working `python3`/`python` candidates (`.exe` on Windows). Windows requires a verifiable standard CPython installation and creates the venv at its final path. On macOS/Linux the result follows `sandboxMode`; on Windows the direct shell remains available and reports that managed Python is unavailable. |
| `extensions` | array | `[]` | Extension enable/config overrides |
| `extensions[].enabled` | boolean | `false` for `content-compressor`; otherwise `true` | Requested extension state; enabling content compression requires restart |
| `extensions[].config` | object | `{}` | Extension-specific config |

Legacy `sandboxEnabled` values remain readable for upgrades: `true` maps to `fallback`, `false` maps to `disabled`, and the field is removed the next time either UI saves `sandboxMode`.
An explicitly present but unrecognized `sandboxMode` normalizes to fail-closed `enabled`; only a missing value receives the default `disabled`. This normalization is persisted and reported on every platform, but Windows execution still ignores the value because Windows does not support the sandbox.

HogAgent and Gateway replace `hogagent.json` atomically when saving system settings. If persistence fails, the save request fails instead of reporting a sandbox mode that was not written.

**Runtime effect of system settings:** Content compression is off by default. Disabling takes effect at the next idle RPC boundary after the current top-level task finishes: both retrieval tools and their model-visible definitions are removed, the hook is detached, and cached Entry IDs expire. Enabling always requires a process restart. Threshold changes apply only to an already active compressor. Both save_settings and Gateway reload_config await the same extension configuration application; failures are reported rather than acknowledged as applied. Sub-agent settings retain their existing hot-update behavior; sandboxMode still requires a new process/tool runtime. Both settings entry points reject non-boolean `compressorEnabled` values before persistence. WebUI initial/reconnect/settings replies use one persisted-settings snapshot; a saved enabling intent remains separate from the live tool list. Explicitly enabled existing user configurations are preserved; changing only the compression threshold never implicitly enables it.

### `skills_config.json`

See [Development Guide](./development.md#skills_configjson) for details.

### `mcp-servers.json` (External MCP Client)

The system file is `<HOGAGENT_USER_DIR>/mcp-servers.json`; the optional manual workspace override is `<workspace>/.hogagent/mcp-servers.json`. Workspace entries replace system entries by server name. Both require `{ "schemaVersion": 1, "servers": [...] }`; legacy arrays are rejected.

Server entries select Streamable HTTP or stdio, reference credentials only through host environment-variable names, define Tool/Resource/Prompt allowlists and optional direct tools, and may override connection/call/Task timeouts plus per-server concurrency. The WebUI edits only the system file and writes it atomically with mode `0600`. See [External MCP Client](./external-mcp.md) for the schema and lifecycle details.

---

## LLM Providers

| Provider | Env Var Name | Base URL | API Type | Recommended Model |
|----------|-------------|----------|----------|-------------------|
| **Hedgehog** | `hedgehog` | `https://api.ciweiai.com/api/llm/v1` | openai-completions | qwen3.8-flash |
| **OpenAI** | `openai` | `https://api.openai.com/v1` | openai-completions | gpt-5.6-terra |
| **Anthropic** | `anthropic` | `https://api.anthropic.com` | anthropic-messages | claude-sonnet-5 |
| **Google** | `google` | `https://generativelanguage.googleapis.com/v1beta` | google-generative-ai | gemini-2.5-flash, gemini-2.5-pro |
| **DeepSeek** | `deepseek` | `https://api.deepseek.com` | openai-completions | deepseek-v4-flash |
| **Mistral** | `mistral` | `https://api.mistral.ai/v1` | mistral-conversations | mistral-medium-3-5 |
| **xAI (Grok)** | `xai` | `https://api.x.ai/v1` | openai-completions | grok-4.5 |
| **Groq** | `groq` | `https://api.groq.com/openai/v1` | openai-completions | llama-3.3-70b-versatile |
| **OpenRouter** | `openrouter` | `https://openrouter.ai/api/v1` | openai-completions | anthropic/claude-sonnet-5 |

> Other providers using OpenAI-compatible APIs can directly use the `openai-completions` type.

---

## Environment Variables

### LLM Variables

| Variable | Description |
|----------|-------------|
| `HOGAGENT_LLM_API_KEY` | LLM API Key (overridden by llm-settings.json) |
| `HOGAGENT_LLM_PROVIDER` | LLM provider name (default: `hedgehog`) |
| `HOGAGENT_LLM_BASE_URL` | LLM API base URL |
| `HOGAGENT_USER_DIR` | Absolute user config directory, shared with Gateway (default: `~/.hogagent`) |
| `HOGAGENT_PROJECT_ROOT` | HogAgent project root (auto-detected) |
| `HOGAGENT_PYTHON` | Preferred absolute Python interpreter for the shared Bash venv; `hogagent.json.pythonPath` takes precedence, then automatic candidates are attempted |
| `HOGAGENT_GATEWAY_PROCESS_INSTRUCTIONS` | Gateway-managed JSON string array appended to main/sub-agent system prompts in every mode; invalid JSON or non-array values are ignored |

### Search Variables

| Variable | Description |
|----------|-------------|
| `HOGAGENT_SEARCH_PROVIDER` | Search provider (11 options) |
| `HOGAGENT_SEARCH_API_KEY` | Web search API Key (international providers) |
| `HOGAGENT_SEARCH_ENDPOINT` | Custom search API URL |
| `HOGAGENT_SEARCH_CX` | Google Custom Search Engine ID |
| `HOGAGENT_BOCHA_API_KEY` | Bocha AI search API Key |
| `HOGAGENT_BOCHA_FRESHNESS` | Bocha freshness: `noLimit`/`oneDay`/`oneWeek`/`oneMonth`/`oneYear` |
| `HOGAGENT_BOCHA_CATEGORIES` | Bocha category filter (comma-separated) |
| `HOGAGENT_METASO_API_KEY` | Metaso AI search API Key |
| `HOGAGENT_METASO_MODE` | Metaso mode: `simple`/`deep`/`research` |
| `HOGAGENT_METASO_RANGE` | Metaso range: `all_web`/`academic` |
| `HOGAGENT_ZHIPU_API_KEY` | Zhipu AI API Key |
| `HOGAGENT_ZHIPU_MODEL` | Zhipu model (default: `glm-4-flash`) |
| `HOGAGENT_VOLCENGINE_API_KEY` | Volcengine/Doubao API Key |
| `HOGAGENT_VOLCENGINE_MODEL` | Volcengine model (default: `doubao-pro-latest`) |

### Audit Model Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `HOGAGENT_AUDIT_PROVIDER` | Audit model provider | None |
| `HOGAGENT_AUDIT_API_KEY` | Audit model API Key | None |
| `HOGAGENT_AUDIT_BASE_URL` | Audit model Base URL | None |
| `HOGAGENT_AUDIT_MODEL_ID` | Audit model ID | None |
| `HOGAGENT_AUDIT_MIN_PASS_SCORE` | Minimum passing score | 70 |
| `HOGAGENT_AUDIT_MAX_ITERATIONS` | Maximum retry count | 2 |

---

## Conversation Mode Boundaries

Quick is fast conversation from prior model knowledge and content already supplied in the conversation. Its actual tool and Skill catalogues are empty. It must not search for capabilities, read a referenced file/style snapshot, retrieve external data, or perform actions. A URL or path alone is not its contents. When the request needs current verification, a file, reliable tool-based computation or an action, the response briefly asks the user to switch to Standard (标准模式); it can still answer an independent knowledge-only part. It does not switch automatically or claim unavailable execution.

Every Quick prompt reapplies the empty tool/Skill set and disables explicit caching, including after an idle settings or capability refresh. The main thinking level is saved only on entry and restored on exit; this does not change persisted preferences.

Quick uses natural conversation and the requested output format, without automatically appending report sections, empty citations or long tool/environment explanations. Relevant uncertainty remains concise. Internal structured requests keep their schema; the top-level delivery control object remains separate from visible text.

HogAgent freezes the complete workspace, supplemental and process instructions for the execution. In Gateway-managed mode only, `buildInstructionPrompt` can select a smaller workspace view for a Quick main conversation or a stateless `llm_chat`. Both keep financial compliance, style precedence, current run authority and access limits. Quick retains the text-only delivery decision and Standard handoff. Stateless calls use only the requested response format. Standard, Long Task phases, children, Work/Task conversations, locked file delivery and standalone workspaces retain full rules.

The selector checks the single Gateway-managed section against the SHA-256 of the reviewed 1.4.29 template after normalizing line endings. The Quick view explicitly forbids Computer Use. Neither shortened view includes the desktop and browser execution guide. Personal text outside the section always survives. Older, edited, unknown, incomplete or ambiguous sections pass through intact. Update the selector at its Gateway source and distribute it with `node shared/sync-distributions.mjs` from the combined repository. The standalone build uses its local snapshot.

The Quick mode segment, appended after those inherited layers, scopes research workflows and report defaults out of this mode. Dynamic execution, Skill, memory, visual-theme and file-path guidance is omitted. Standard/Long Task business execution retains its capability-dependent instructions. For missing input use the active Gateway task driver or project protocol when applicable. Report blockers as required for assigned Tasks. The native `[ASK_USER]` pause is available to the main conversation and Long Task planning and execution groups when their protocol allows it. Children report missing input in their handoff.

A managed Standard main turn with a current `work_id`, no `task_id` and `current_run.attributes.request_kind=soft_orchestration` receives the full workspace rules and a dedicated `soft_orchestration` response scope. The model must return the requested `workflow_def` JSON alone. The builder omits dynamic execution, question and Skill guidance on this turn. This limits prompt instructions only. Tool registration and permissions are unchanged. Session attributes, history and user messages cannot activate this scope. Mode is independent of thinking depth: enabling thinking for Quick does not enable tools or research workflows.

Gateway synchronizes the same semantics through its common AGENTS template and HogAgent supplemental template. Template synchronization preserves user text outside managed sections. Build/restart HogAgent for prompt-builder changes; Gateway build plus Agent reconnection refreshes the workspace templates, which are read at the next top-level prompt boundary. Mock prompt/stream tests verify instruction assembly, tool parameters and template upgrades, not live-model compliance.

The 2026-11-03 prompt compression shortens workspace-customization and visual-theme explanations without changing capability gates, override rules or authorization. Skill-relative paths still resolve from SKILL.md; the HogAgent root is supplied later in the prompt. Gateway’s 1.4.7 supplement applies its financial research rules to the available workspace Skills and preserves the credential, checkpoint and audit rules. Native SYSTEM.md, standalone defaults and the final dynamic Quick boundary remain independent of that optional supplement.

## Thinking Level

Quick overrides are temporary. Creating or resuming another session uses the main thinking level. Changing the main level through `set_thinking_level` or `save_settings` during Quick also updates the value restored when leaving Quick.

The management configuration API validates an explicit depth when the merged provider, model or depth changes. A model-only save preserves the previous preference, and a later full settings form may echo that unchanged selection without blocking unrelated settings. New unsupported selections are rejected before persistence; see the [configuration API](configuration-api.md).

`SYSTEM.md` requires internal deliberation to stay in the provider's native reasoning channel; ordinary text contains the requested answer/result and concise user-facing progress. With thinking disabled, the model must answer directly. This instruction also applies when prior assistant messages incorrectly included internal drafting. It is a model instruction, not a deterministic content filter.

For OpenAI-compatible streams, `reasoning_content` / `reasoning` / `reasoning_text` are stored as `thinking` blocks and emitted separately from `content` text. Qwen's `enable_thinking` is explicit (`false` for `off`, `true` for enabled levels), including after Quick disables explicit caching. Main Harness logs under `llm-channels` record the requested level, Qwen switch, response ID and text/thinking character counts; they exclude prompts, response bodies and credentials. These logs require the updated runtime to be built and restarted; instruction-file changes take effect at the next top-level prompt snapshot.

If an upstream response puts internal drafting into unmarked `content`, downstream clients cannot reliably recover the missing boundary. Do not split historical text using phrases such as “I need to” or “final answer”; retain the original evidence and use the response ID to investigate the provider/proxy. A mock stream verifies channel transport, not real-model compliance.

| Level | Description | Use Case |
|-------|-------------|----------|
| `off` | No reasoning output, lowest latency | Simple Q&A |
| `minimal` | Minimal reasoning, internal decisions only | Lightweight tasks |
| `low` | Light reasoning | General conversation |
| `medium` | Medium reasoning depth | Tasks requiring analysis |
| `high` | Deep reasoning | Complex multi-angle analysis |
| `xhigh` | Maximum reasoning depth | Difficult reasoning, mathematical proofs |

---

## Default Pre-configured Models (hedgehog provider)

| Model ID | Name | Context Window |
|----------|------|----------------|
| `qwen3.8-flash` | Qwen 3.8 Flash (default) | 500K |
| `claude-sonnet-4-20250514` | Claude Sonnet 4 | 200K |
| `claude-3-5-haiku-20241022` | Claude 3.5 Haiku | 200K |
| `gpt-4.1` | GPT-4.1 | 1M |
| `gemini-2.5-pro` | Gemini 2.5 Pro | 1M |
| `gemini-2.5-flash` | Gemini 2.5 Flash | 1M |
| `deepseek-r1` | DeepSeek R1 | 64K |

---

## Related Documentation

- [Architecture](./architecture.md)
- [RPC Protocol](./orchestrator-integration.md)
- [Deployment](./deployment.md)
- [Tool System](./tools.md)
- [Web UI Guide](./web-ui.md)

## Computer and browser automation

WebUI System settings and Gateway HogAgent runtime settings share `system.automation` (`enabled`, `consentVersion`, `headless`). Use the explicit enable action to accept the notice and install prerequisites. Runtime availability and installation progress are separate from saved configuration; payment authorization comes from explicit conversation context; browser readiness does not establish desktop permission. See [the automation guide](computer-automation.md).

The legacy `memory` settings, `memoryEnabled` and `memoryMcpKbUrl` UI/API fields are retired. Existing JSON fields are ignored; new configuration does not register memory tools. Long-term memory uses the Gateway-provided hog-gateway-tools Skill.

WebUI System settings no longer render or submit a native-memory switch or URL. `save_settings.systemConfig` rejects `memoryEnabled`, `memoryMcpKbUrl`, or `memory` before persisting any LLM/system settings, with an instruction to refresh the client. Gateway Agent runtime settings use the same retirement rule. Existing saved JSON is not rewritten on read; other preferences and credentials are preserved. A running old binary requires an upgrade/restart before its old tool registrations disappear.

Standalone use requires either the Gateway Skill plus a reachable General MCP endpoint and authorized Token, or an independently configured external memory MCP service. There is no local native-memory fallback. Third-party services do not need Gateway's database schema; only clients deliberately reusing the Gateway Skill must implement its tool/API contract.
