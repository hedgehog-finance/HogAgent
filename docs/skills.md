# HogAgent Skill System Documentation

Current inventory and default exposure: [Skills, extensions and tools](capability-inventory.md). This guide describes the current loader and five bundled Skills; [unified workspace](unified-workspace.md) defines artifact and instruction paths.

## What is a Skill?

A **Skill** is a self-contained capability package that provides context and instructions to the agent. Each skill is a directory containing a `SKILL.md` file that describes what the skill does, which tools it relies on, and how to use them.

Skills are the **knowledge layer** — they tell the agent _what it can do_ and _how to do it_. Tools are the **execution layer** — they actually perform the operations.

### Installation boundaries

Workspace installations use `.hogagent/skills/<name>/`. RPC Git installation and Web Git/ZIP installation share name validation: only letters, digits, underscores, hyphens and dots are accepted; `..` and trailing dots are rejected so a name cannot select the parent/current directory or a Windows trailing-dot alias. This also applies to Web management operations. RPC installation refuses disk changes during an active instruction snapshot.

HogAgent and Gateway reserve hidden `.<name>.tmp-<suffix>` and `.<name>.bak-<suffix>` directories for staging and backup. Ordinary Skills named `<name>.tmp` or `<name>.bak` remain valid. ZIP uploads use unique hidden temporary files. ZIP extraction rejects links and special filesystem entries in addition to path traversal, accepting only regular files and directories. No legacy workspace-root Skill discovery is added.

RPC Git and Web Git/ZIP share `installSkillDirectory`: both first installs and updates populate a hidden candidate and require a regular `SKILL.md` with loader-compatible name/description frontmatter before publication. Version comparison is unchanged. A failed candidate is removed; failed replacement attempts restore the old directory. After successful publication, old-backup and upload-ZIP cleanup are best effort and logs retained paths without reporting the installed version as failed. This is local synchronous publication with rollback on an ordinary error, not a promise of crash recovery between every filesystem operation.

### Skill Dependencies

Node-based skills declare their dependencies in a per-skill `package.json`. All bundled Skill dependencies are also aggregated into HogAgent's root `package.json`, so a single `npm install` at the HogAgent root covers every built-in skill (skill scripts resolve modules via the upward `node_modules` search from the HogAgent tree). When packaging for distribution, `hedgehog-gateway/scripts/bundle-skills.sh` additionally runs `npm install --omit=dev` inside each skill directory so the shipped bundle is self-contained and does not depend on the packaging machine's local state.

Every `SKILL.md` whose directory contains a `package.json` must include a dependency reminder. The official package may describe modules as pre-installed, but source checkouts and independently copied Skills must run `npm install --omit=dev --prefix '<skill_dir>'` before first use. Declaring a module in `package.json` does not install it, and `ERR_MODULE_NOT_FOUND` should be treated as an incomplete dependency installation rather than a shell-quoting failure.

### Skill vs. Tool vs. Extension

| Concept | Location | Purpose | Naming |
|---------|----------|---------|--------|
| **Skill** | `skills/<name>/SKILL.md` | Contextual knowledge and usage instructions | kebab-case (`gen-chart`) |
| **Tool** | Registered in agent state | Executable function the LLM can call | snake_case (`math_calc`) |
| **Extension** | `extensions/<name>/index.js` | Runtime plugin with lifecycle hooks | kebab-case (`content-compressor`) |

---

## SKILL.md Format

Frontmatter accepts both LF and Windows CRLF line endings in the runtime loader and WebUI metadata display. The instruction body retains its original line endings.

Every skill **must** include a YAML frontmatter block with `name` and `description` fields. Skills without frontmatter are not loaded.

```markdown
---
name: my-skill
description: >
    Brief description of what this skill does.
    Applicable: scenario A, scenario B.
    Triggers: keyword1, keyword2.
    Blocking: what this skill does NOT handle.
version: 1.0.0
---

# <Skill Display Name>

## Scripts
...
```

### Frontmatter Fields

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Unique skill identifier (kebab-case) |
| `description` | Yes | Multi-line description with triggers, applicable scenarios, and blocking scenarios. Use YAML `>` folded syntax. |
| `version` | No | Semantic version of the skill |

> The system prompt catalog shows `name`, `description` and the Skill file path. The full SKILL.md body is loaded on-demand when the LLM reads the file.

### Unified long-term memory Skill

When `hog-gateway-tools` is installed and read/bash are available, the prompt directs relevant retrieval and explicitly authorized single-memory writes through that Skill. Quick never enables this segment. The retired hog-memory and hog-kb-tools names are excluded from the model-visible catalog. Gateway owns automatic Work/business/opted-in Chat capture, so Agent writes must not duplicate them. Distilled knowledge is limited to 1800 cl100k_base tokens. Updates use `expected_revision` and uncertain writes require read-back verification. No native memory tools or extension fallback remain.

Gateway removes old memory/KB Skill directories only when their contents match an official fingerprint or an unchanged managed manifest. Customized, unknown and symbolic-link copies are preserved and logged for manual migration, without blocking synchronization of `hog-gateway-tools` from the configured workspace Skill source. Preserving a custom directory does not re-enable HogAgent's retired native tools or expose those old Skill names to the model.

Gateway synchronizes [`hog-gateway-tools`](https://github.com/hedgehog-finance/hedgehog-skills/tree/main/hogagent/hog-gateway-tools) into the workspace from its configured Skill source. See [history access for memory capture](orchestrator-integration.md#full-history-for-agent-memory).

The Skill exposes save/search/recall/update/list/delete through authenticated General MCP. Native `memory_save`/`memory_search` tools and the WebUI memory toggle are not prerequisites. Standalone clients may install this Skill and configure Gateway URL/Token without being managed by Gateway. For a different provider, use the existing External MCP client and that provider's tool definitions; changing this Skill's URL alone does not make it provider-neutral.

### Naming Conventions

- **Skill directory name**: `kebab-case` (e.g., `gen-chart`, `doc-convert`, `table-convert`)
- **Tool names**: `snake_case` (e.g., `math_calc`, `web_search`, `deliver_files`)
- **Relationship**: A skill named `my-skill` typically provides a tool named `my_skill`

---

## Tools used by Skills

HogAgent includes six always-registered Pi-style file tools plus a conditional, legacy-named Bash tool. They do not require a skill. On macOS/Linux, `hogagent.json.sandboxMode` selects strict isolation (`enabled`), isolation with a warning-marked bare-shell fallback (`fallback`), or the default direct shell (`disabled`). Windows does not support the sandbox, ignores the setting, and exposes a platform-marked `UNSANDBOXED` Windows PowerShell or verified Git Bash in every mode; `cmd.exe` is unsupported:

| Tool | Description |
|------|-------------|
| `read` | Read file contents (supports pagination, section extraction, raw mode) |
| `write` | Write content to a file |
| `edit` | Edit a file using search/replace blocks |
| `bash` | Execute commands using the selected platform shell; on macOS/Linux, `enabled` fails closed while `fallback` and `disabled` may run clearly marked `UNSANDBOXED` shells. Windows always runs `UNSANDBOXED` with Windows PowerShell or verified Git Bash. |
| `grep` | Search file contents using regex |
| `find` | Find files by name pattern |
| `ls` | List directory contents |

Additional tools: `math_calc`, `web_search`, `web_fetch`; explicitly enabled content compression may add `get_tool_details` and `query_tool_result`; other extensions may add `spawn_sub_agent`, `deliver_files`.

Built-in Skills keep commands on one line and use one cross-platform parameter protocol. A top-level object containing only safe non-empty single-line strings, finite numbers, and booleans is passed as named arguments. Any object/array/`null`, multiline or quoting-sensitive value, or numeric/boolean-looking string that must retain string type goes in UTF-8 JSON created with the file tool. Agent-created parameter files use a unique `tmp-<skill-name>-<id>.json` basename, never the reserved `.hedgehog/` protocol directory, and are deleted after use. The CLI receives only the path through its documented file option; nested JSON and mixed payload sources are forbidden. macOS/Linux sandbox boundaries still apply, while Windows is explicitly `UNSANDBOXED`.

---

## Bundled Skills

The repository ships five instruction packages listed below. Each linked `SKILL.md` and its scripts define the current CLI contract. Additional workspace Skills are discovered separately and do not become model tools.

### doc-convert

Source: [doc-convert/SKILL.md](../skills/doc-convert/SKILL.md).

Version 2.1.3 adds style-led PDF typography and Markdown element guidance, including table readability, code wrapping, captions and page breaks. Use task-specific CSS or styled HTML and inspect the rendered result.

**Description:** Convert between document formats (Markdown/HTML to PDF, PDF to Markdown, DOCX to HTML/Markdown). Supports optional LLM-based high-fidelity parsing.

**Scripts provided:**
- `md-to-pdf.mjs` — Convert Markdown to PDF
- `html-to-pdf.mjs` — Convert HTML to PDF
- `pdf-to-markdown.mjs` — Convert PDF to Markdown (unpdf or LLM)
- `docx-to-html.mjs` — Convert DOCX to HTML
- `html-to-markdown.mjs` — Convert HTML to Markdown
- `docx-to-markdown.mjs` — Convert DOCX to Markdown (chain or LLM)

**Requirements:** `md-to-pdf`, `convert-html-to-pdf`, `mammoth`, `turndown`, `turndown-plugin-gfm`, `unpdf` npm packages.

---

### gen-chart

Source: [gen-chart/SKILL.md](../skills/gen-chart/SKILL.md).

**Description:** Generate charts and diagrams using Vega-Lite or Mermaid.

**Scripts provided:**
- `vega-chart.mjs` — Generate charts from Vega-Lite specifications (PNG output)
- `mermaid-chart.mjs` — Generate diagrams from Mermaid syntax (PNG output)

**References:**
- `references/vega-lite-examples.md` — Vega-Lite specification examples

**Requirements:** Vega 6, Vega-Lite 6, and `@mermaid-js/mermaid-cli`. Generated specifications use the Vega-Lite v6 schema when an explicit `$schema` is included.

**Headless text measurement:** `vega-chart.mjs` runs without node-canvas, so it installs a CJK-aware text-width estimator into `vega.textMetrics.width` (Vega's built-in 0.8em/char fallback underestimates full-width CJK glyphs and overlaps horizontal Chinese legend labels).

**Layout margins:** theme presets set `legend.offset: 16` / `title.offset: 14` so the legend stays clear of the x-axis labels/title and the chart title row; `echarts-config.mjs` reserves `grid.bottom: 56` when a bottom legend is shown.

---

### gen-ppt

Source: [gen-ppt/SKILL.md](../skills/gen-ppt/SKILL.md).

Version 2.4.4 adds concise guidance for style-led slide composition, backgrounds, whitespace and visual review, with layout and slide count driven by content.

Version 2.4.3 fixes HTML slide image resolution for Windows drive paths. Local images may use native absolute paths or paths relative to the Markdown input; use forward slashes in Markdown/HTML image attributes on Windows. Paths containing spaces and Chinese characters are supported.

**Description:** Generate presentations in two modes — defaults to native .pptx (editable in PowerPoint/Keynote/Google Slides) from JSON configuration; opt-in HTML web slides (.html, self-contained, plays in browser) from Markdown. Supports 9 layout types (title, section, content, two-column, image-text, chart, table, closing, blank), 10 color themes, charts (native types or pre-rendered image via `chart.type: "image"`), tables, images, and custom positioned elements (PPTX mode). Text fields support inline formatting: Markdown (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``) and HTML tags (`<strong>`, `<em>`, `<u>`, `<sub>`, `<sup>`, `<br>`, `<center>`). Images should be PNG/JPG — SVG paths are auto-substituted with a same-name .png when available. HTML mode supports standard Markdown syntax with keyboard/touch/button navigation and overview mode.

**Scripts provided:**
- `scripts/gen-ppt.mjs` — Convert JSON configuration to native PPTX file (default mode)
- `scripts/md-to-slides.mjs` — Convert Markdown to self-contained HTML slides (on-demand mode)

**References:**
- `references/json-schema.md` — Full JSON configuration specification (PPTX mode)
- `references/examples.md` — Complete example presentations (5 scenarios, PPTX mode)

**Usage:**
```bash
# Default: native PPTX
node scripts/gen-ppt.mjs <workspace>/tmp-gen-ppt-<id>.json <output.pptx> [--theme=<name>]

# On-demand: HTML web slides
node scripts/md-to-slides.mjs <input.md> <output.html> [--theme=<name>] [--title="Title"]
```

**Requirements:** `pptxgenjs` (PPTX mode), `marked` + `highlight.js` (HTML mode) npm packages.

---

### table-convert

Source: [table-convert/SKILL.md](../skills/table-convert/SKILL.md).

**Description:** Convert spreadsheet files (.xlsx, .xls, .csv) to JSON arrays or Markdown tables.

**Scripts provided:**
- `scripts/convert.mjs` — Main converter script

**Usage:**
```bash
node scripts/convert.mjs <input> <output> [--format=json|markdown] [--sheet=<name|index>]
```

**Options:**

| Option | Default | Description |
|--------|---------|-------------|
| `--format` | `json` | Output format: `json` or `markdown` |
| `--sheet` | first sheet | Sheet name, 0-based index, or `list` to print all sheet names |

**Examples:**

```bash
# CSV to JSON (default)
node scripts/convert.mjs data.csv output.json

# Excel to Markdown table
node scripts/convert.mjs report.xlsx output.md --format=markdown

# Convert specific sheet by name
node scripts/convert.mjs multi.xlsx output.json --sheet=Sales

# List all sheet names
node scripts/convert.mjs multi.xlsx dummy --sheet=list
```

**Requirements:** `xlsx` and `markdown-table` npm packages.

---

### skill-creator

Source: [skill-creator/SKILL.md](../skills/skill-creator/SKILL.md).

**Description:** Create or update focused HogAgent skills, organize optional scripts/references/assets, and validate the result against HogAgent's loading conventions.

**Scripts provided:**
- `scripts/init-skill.mjs` — Create a minimal skill scaffold without overwriting an existing directory
- `scripts/validate-skill.mjs` — Validate frontmatter, kebab-case naming, directory/name consistency, semantic version, unfinished scaffold markers, and local resource links

**Usage:**

```bash
# Create under the workspace scope by default
node <skill-creator-dir>/scripts/init-skill.mjs my-skill \
  --path <workspace>/.hogagent/skills \
  --resources scripts,references

# Add --examples only when placeholders are useful, then replace or delete them
node <skill-creator-dir>/scripts/init-skill.mjs my-skill \
  --path <workspace>/.hogagent/skills \
  --resources scripts,references,assets \
  --examples

node <skill-creator-dir>/scripts/validate-skill.mjs <workspace>/.hogagent/skills/my-skill
```

The skill defaults to workspace scope unless the user requests a bundled system skill. It does not generate Codex-specific `agents/openai.yaml` because HogAgent does not consume that metadata.

When an authored skill requires an API key, its `SKILL.md` must include an `API configuration` section covering the exact `skills_config.json` entry and fields, supported configuration entry point, endpoint/permissions, any environment fallback and precedence, missing-key behavior, and authentication scheme. Use only placeholders; never store a real key in skill files, examples, tests, logs, or artifacts.

---

## Skill Installation

### Optional financial Skills

Starting with 1.2.8, [Hedgehog Skills](https://github.com/hedgehog-finance/hedgehog-skills/tree/main/hogagent) distributes `company-valuation`, `fin-calc` and `tech-indicators` separately. A standalone installation includes only the five [bundled Skills](#bundled-skills). Existing workspace copies remain available.

Copy each selected directory from the repository's `hogagent/` subdirectory into `<workspace>/.hogagent/skills/`. Run `npm install --omit=dev --prefix '<skill_dir>'` with the installed Skill directory as `<skill_dir>`, then [reload and verify](#step-4-reload-and-verify). The repository contains multiple Skills, so its catalogue URL is for browsing. Single-Skill Git installation expects a repository with a root `SKILL.md`. Gateway can synchronize workspace Skills and install dependencies through its configured source.

### Via RPC Command

```json
{"type": "install_skill", "name": "link-checker"}
```

`install_skill` refreshes files already on disk. It emits `skill_installed` only when the requested frontmatter name appears in the refreshed inventory. A missing or unloadable name returns `error`. Inspect `capabilities.installed_skills` with `get_state` to verify loading. To download a single Skill from Git, use this command.

```json
{"type":"install_skill_from_git","url":"https://example.com/my-skill.git"}
```

The repository must contain a valid root `SKILL.md`. This installs into `<workspace>/.hogagent/skills/<repository-name>/` and refreshes the inventory. The URL above is a placeholder. The [WebUI](web-ui.md#skill-installation) accepts Git and ZIP packages through the same validation and publication logic.

### Manual File Copy

Copy the skill directory to either scope:

```bash
# Project scope (bundled with HogAgent)
cp -r my-skill/ <project_root>/skills/my-skill/

# Workspace scope (project-specific, overrides project scope by name)
cp -r my-skill/ <workspace>/.hogagent/skills/my-skill/
```

### Project vs Workspace Scope

| Scope | Directory | Use Case |
|-------|-----------|----------|
| Project | `<project_root>/skills/` | Built-in skills bundled with HogAgent |
| Workspace | `<workspace>/.hogagent/skills/` | Project-specific skills |

**Override rule:** Workspace skills override project skills with the same name.

---

## Skill Discovery and Loading

### Discovery Process

On startup (and on `reload_config`), HogAgent scans:

1. `<project_root>/skills/` — Project skills (bundled with HogAgent)
2. `<workspace>/.hogagent/skills/` — Workspace skills

Discovery requires a regular `SKILL.md` file. A leftover `node_modules/` directory or a hidden installer staging or backup copy cannot override an installed Skill. Discovery leaves these files untouched.

The Web management list uses the selected directory name and scope for updates and removal. Only readable Skills with valid `name` and `description` frontmatter load into the runtime. Web and RPC report the declared `name` in `installed_skills`. Keep the directory and declared names aligned.

### Two-Level Priority

```
Workspace skills  >  Project skills
```

If both `<project_root>/skills/web-search/` and `<workspace>/.hogagent/skills/web-search/` contain a regular `SKILL.md`, the **workspace** version takes precedence.

### Auto-Discovery on Startup

Skills are automatically discovered during `createHogAgent()` initialization and reported in the `ready` event's `capabilities.installed_skills` array.

### Reporting

```json
{
  "type": "ready",
  "capabilities": {
    "installed_skills": ["doc-convert", "gen-chart", "gen-ppt", "skill-creator", "table-convert"]
  }
}
```

---

## How to Write a Custom Skill

### Step 1: Create the Directory

```bash
node <skill-creator-dir>/scripts/init-skill.mjs my-custom-skill \
  --path <workspace>/.hogagent/skills
```

Use `<project_root>/skills` only when intentionally authoring a bundled system skill. Manual directory creation is also supported.

### Step 2: Write SKILL.md

```markdown
---
name: my-custom-skill
description: >
    Check Markdown documents for missing local links and images.
    Applicable: documentation reviews and release checks.
    Triggers: broken links, missing images.
    Blocking: external URL verification.
version: 1.0.0
---

# My Custom Skill

## Scripts
...
```

If the skill calls an authenticated API, add an `API configuration` section. At minimum, document the on-disk `"api-key"` field, the skill name used as the config entry, how the key is configured, any endpoint and environment fallback, and what happens when configuration is missing. Never place a real credential in the skill.

### Step 3: Validate

```bash
node <skill-creator-dir>/scripts/validate-skill.mjs <workspace>/.hogagent/skills/my-custom-skill
```

### Step 4: Reload and Verify

Restart HogAgent or send `reload_config`:
```json
{"type": "reload_config"}
```

Check the capabilities:
```json
{"type": "get_state"}
```

The Skill should appear in `state.capabilities.installed_skills`. The model-visible `available_skills` prompt catalog is separately filtered by conversation mode and retired Skill filtering.

---

## Skill + Tool Relationship

A skill provides **context** (instructions, examples, documentation) while a tool provides **function** (executable code).

```
┌─────────────────────────────────────────────────┐
│                    SKILL                          │
│  SKILL.md                                        │
│  - What the tool does                            │
│  - How to use it                                 │
│  - Parameter descriptions                        │
│  - Usage examples                                │
│  - Constraints and notes                         │
└────────────────────────┬────────────────────────┘
                         │ references
                         ▼
┌─────────────────────────────────────────────────┐
│                    TOOL                           │
│  Registered via AgentTool interface              │
│  - name: "my_tool"                               │
│  - parameters: TypeBox schema                    │
│  - execute(): actual implementation              │
└─────────────────────────────────────────────────┘
```

The model-visible catalog contains Skill metadata and file paths. Full instructions enter context when the model reads the relevant `SKILL.md`; scripts normally execute through the existing `bash` tool. Loading a Skill does not register its script as a separate callable tool.

---

## Hot-Reload via reload_config

The Skill inventory can be refreshed without restarting the process:

```json
{"type": "reload_config"}
```

**What happens:**
1. Skills are re-discovered from the existing system/workspace discovery sources.
2. The shared Skill inventory and the existing `skillsConfig` object are refreshed in place for future prompts and session rebuilds; the active Harness receives the current mode's newly filtered skills (Quick remains empty).
3. A `config_reloaded` event is emitted.

The WebUI saves Skill configuration first, then broadcasts this same existing command only to its managed child processes. A stale child's write failure is isolated so the remaining managed sessions still receive the refresh. Gateway retains the same request-correlated FIFO command and acknowledgement boundary. The RPC installation paths use the same refresh operation. `reload_config` also resets cached search settings, notifies the search setup UI, applies configuration to already-loaded extensions that support runtime updates, and refreshes automation availability/MCP servers when the automation runtime exists. It does not load a previously disabled extension or rebuild the model/sandbox; those use their dedicated settings/restart paths.

This allows:
- Adding new skills at runtime
- Updating existing skill instructions
- Removing skills (delete directory, then reload)

---

## skills_config.json

`<HOGAGENT_USER_DIR>/skills_config.json`（默认 `~/.hogagent/skills_config.json`）存储所有技能配置。Gateway 登录、续期、Key 更新和切换用户通过 [HogAgent 配置 API](configuration-api.md)，由 HogAgent 同步已配置及已安装的 hedgehog-* Skill 的 api-key；托管与独立实例必须读取同一环境的持久化配置。同步保留模式标志和其他字段，新安装 Skill 在连接/热加载时补齐。开发隔离以 `development-skill-policy.ts` 为准：非生产且启用隔离开发时，显式 `--skills=off` 关闭全部 Skills；非正式 API 环境排除 `hedgehog-company-index-data`、`hedgehog-macro-industry-data`、`hedgehog-news-reports`，正式 API 环境允许它们正常加载。具体凭据同步见[配置说明](configuration.md)。不修改外部技能库、不删除文件。

托管与独立 Bash 沙箱均允许只读访问这一份共享 Skill 文件，仍拒绝链接文件和写入；其他 HogAgent 凭据文件保持不可读。Bash 环境会移除启动器的 `HEDGEHOG_DEV_LLM_API_KEY` / `HEDGEHOG_DEV_DATA_API_KEY` 临时别名，模型密钥不泄露给脚本；不影响 HogAgent 的正常落盘、数据 Skill 配置和既有 `CIWEIAI_API_KEY` 数据凭据通路。

### 格式

```json
{
  "link-checker": {
    "api-key": "your-api-key"
  },
  "report-builder": {
    "isLongTaskSpecific": true
  },
  "data-fetcher": {
    "api-key": "your-api-key",
    "isLongTaskSpecific": true
  }
}
```

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `api-key` | string | — | 技能专属 API 密钥；`configure_skill` RPC 的输入字段名仍为 `apiKey` |
| `isLongTaskSpecific` | boolean | `false` | `true` 时仅 Long Task 模式可见，Standard 模式隐藏 |

WebUI/API writes require a JSON boolean for `isLongTaskSpecific`. Legacy persisted strings `"true"` and `"false"` are converted only in memory when read; invalid values are ignored with a warning, and no automatic migration rewrites the configuration file.

### 模式过滤

mode 由 RPC `prompt` 命令的 `mode` 参数指定：

| Mode | Filter Rule |
|------|-------------|
| `quick` | No skills loaded (always empty) |
| `standard` | Skills with `isLongTaskSpecific: true` are **excluded** |
| `long_task` | All skills loaded (no filtering) |

未列出的技能默认 `isLongTaskSpecific: false`，在 `standard` 和 `long_task` 模式下均可用。

### 技能脚本读取 API Key

需要 API Key 的技能必须在自己的 `SKILL.md` 中写明配置入口、字段、服务端点/权限、环境变量回退优先级、缺失配置时行为和认证方式。若服务并非 Bearer 认证，应按实际协议说明，不能假设所有远程 API 都使用 Bearer。

`configure_skill` RPC 使用 camelCase 输入并写入标准的连字符字段：

```json
{"type": "configure_skill", "name": "my-skill", "apiKey": "your-api-key"}
```

技能脚本读取 `$HOGAGENT_USER_DIR/skills_config.json`（设置该变量时）或默认的 `~/.hogagent/skills_config.json` 中自己的条目：

```javascript
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const SKILL_NAME = "my-skill";

function getSkillApiKey() {
  const systemDir = process.env.HOGAGENT_USER_DIR || join(homedir(), ".hogagent");
  const configPath = join(systemDir, "skills_config.json");
  const envApiKey = process.env.MY_SKILL_API_KEY || "";
  try {
    const config = JSON.parse(readFileSync(configPath, "utf-8"));
    return config[SKILL_NAME]?.["api-key"] || envApiKey;
  } catch { return envApiKey; }
}

const apiKey = getSkillApiKey();
if (!apiKey) throw new Error("my-skill API key is not configured");
const response = await fetch(url, {
  headers: { "Authorization": `Bearer ${apiKey}` }
});
```

不得读取其他技能的配置条目，不得静默复用主 LLM Key，也不得输出或记录密钥。Gateway 只会为有意采用 `hedgehog-*` 命名的技能自动播种 `"api-key"`；不应仅为了取得凭据而使用此前缀。

---

## Tool Naming Convention

| Type | Convention | Example |
|------|-----------|---------|
| Skill directory | kebab-case | `link-checker` |
| Tool name | snake_case | `check_links` |
| Extension name | kebab-case | `content-compressor` |
| Extension-provided tool | snake_case | `query_tool_result` |

**Rationale:**
- kebab-case for filesystem directories (Unix convention)
- snake_case for tool identifiers (LLM function calling convention)

---

## External MCP Client

HogAgent independently loads external MCP server configurations from:

- `~/.hogagent/mcp-servers.json` (system level)
- `<workspace>/.hogagent/mcp-servers.json` (workspace level)

The files use a strict versioned schema, capability allowlists and environment-variable credential references. When at least one effective server is enabled, HogAgent exposes allowlisted Tools, Resources and Prompts to the top-level Agent in Standard/Long modes through meta-tools, with an optional small direct-tool subset; an unconfigured installation, Quick mode and Sub-Agents do not receive these tools. HogAgent also exposes its own configuration/probe/reload RPC commands to its WebUI. The Client has no Gateway dependency or automatic service discovery. See [External MCP Client](./external-mcp.md).

### MCP vs Native Tools

| Aspect | Native Tool | MCP Server Tool |
|--------|-------------|-----------------|
| Location | In-process | External service |
| Language | TypeScript/JavaScript | Any (Go, Python, etc.) |
| Latency | Low (in-process) | Higher (network) |
| Isolation | Shares process | Full isolation |
| Deployment | Bundled with agent | Independent service |

### When to Use MCP

- Tool requires heavy dependencies (Python ML libraries, etc.)
- Tool needs to be shared across multiple agents
- Tool needs independent scaling
- Tool wraps an existing service

---

## Best Practices for Skill Design

### 1. One Skill, One Concern

Each skill should focus on a single domain or capability. Don't combine unrelated functionality.

```
✓ link-checker   — Check local links and images
✓ table-convert  — Convert spreadsheets
✗ everything     — Too broad
```

### 2. Clear, Actionable Descriptions

The LLM reads the skill description to decide when to use it. Be specific:

```markdown
✓ "Convert XLSX, XLS and CSV files to JSON or Markdown tables."
✗ "Does spreadsheet stuff."
```

### 3. Provide Realistic Examples

Include examples that match real usage patterns. Show both simple and complex cases.

### 4. Document Requirements

Clearly state environment variables, API keys, or other dependencies.

### 5. Match Tool Capabilities

The SKILL.md should accurately reflect what the tool can do. Don't promise functionality the tool doesn't implement.

### 6. Use Consistent Parameter Naming

Follow existing conventions:
- `query` for search inputs
- `limit` for result counts
- `type` or `filter` for narrowing
- `format` for output format preferences

### 7. Keep Skills Focused and Short

The description is always available for discovery, while the full SKILL.md is loaded on demand. Keep the entrypoint as short as the task permits and move substantial conditional detail into linked references.

---

## Cross-References

- [Architecture Overview](./architecture.md) — Two-level directory system, design principles
- [Extension APIs](./extensions.md) — How tools are registered by extensions
- [RPC Protocol](./orchestrator-integration.md) — `install_skill`, `reload_config` commands
