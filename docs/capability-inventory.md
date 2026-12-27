# Current Skills, extensions and tools

This inventory describes the repository implementation for HogAgent 1.2.8. Installed packages, configuration and the current invocation scope determine the live capabilities. A Skill is an instruction package, an extension is runtime code, and a tool is a callable schema; their counts must not be added together.

## Bundled Skills: 5 instruction packages

| Skill | Actual purpose | Boundary |
| --- | --- | --- |
| [skill-creator](../skills/skill-creator/SKILL.md) | Scaffold, revise and validate HogAgent Skills | Does not install remote Skills or register tools/extensions |
| [gen-chart](../skills/gen-chart/SKILL.md) | PNG/SVG with Vega-Lite or Mermaid; ECharts configuration when explicitly requested | ECharts output is JSON, not an image file |
| [gen-ppt](../skills/gen-ppt/SKILL.md) | Editable PPTX by default; self-contained HTML slides on explicit request | No native `.key`, Google Slides-only export or video |
| [doc-convert](../skills/doc-convert/SKILL.md) | Markdown/HTML to PDF; PDF/DOCX content extraction and conversion | No scanned-PDF OCR, password-protected documents or interactive PDF forms |
| [table-convert](../skills/table-convert/SKILL.md) | XLSX/XLS/CSV to JSON or Markdown | Not a spreadsheet editor or database importer |

[Discovery](skills.md#discovery-process) scans `<hogagent-root>/skills/` and `<workspace>/.hogagent/skills/`. A workspace Skill with a regular `SKILL.md` takes precedence over a bundled Skill with the same directory name. The loader requires valid `name` and `description` frontmatter and uses that declared name in the catalog. The [optional financial Skills](skills.md#optional-financial-skills), `hedgehog-*` data packages and `hog-gateway-tools` are installed separately in the workspace.

The prompt receives available Skill metadata and paths, not every full instruction body. The model reads the relevant `SKILL.md` with `read` and follows its documented CLI through `bash`. Installing a Skill does not register a tool. Script dependencies and any required credentials must also be available. Quick exposes no Skills; Standard excludes `isLongTaskSpecific` Skills; Long Task includes the available inventory. See [Skills](skills.md) for installation, configuration and reload behavior.

## Built-in extensions: 5 runtime modules

| Extension | Default / prerequisites | Tools registered |
| --- | --- | --- |
| `content-compressor` | Off; explicit enablement required | `get_tool_details`, `query_tool_result` |
| `sub-agent` | On unless disabled | `spawn_sub_agent` |
| `artifact-manifest` | Always loaded; internal completion protocol | None |
| `delivery-manager` | On unless disabled | `deliver_files` compatibility tool |
| `external-mcp` | Module enabled by default; exposure requires at least one effective enabled server | Five MCP meta tools and configured direct tools |

Extension configuration is `extensions` inside `<HOGAGENT_USER_DIR>/hogagent.json` (default `~/.hogagent/hogagent.json`), not a separate `extensions.json`. External modules are discovered in `<HOGAGENT_USER_DIR>/extensions/` and `<workspace>/extensions/`. The latter path is intentionally different from the workspace Skill path. A loaded extension may have zero usable tools; initialization alone does not establish remote-service readiness. See [extensions](extensions.md).

## Callable tool inventory

| Source | Registered names | Exposure condition |
| --- | --- | --- |
| File tools, 6 | `read`, `write`, `edit`, `grep`, `find`, `ls` | Base registration |
| Shell, 0–1 | `bash` | Platform/runtime initialization; see [sandbox modes](tools.md#bash--execute-shell-command) |
| Custom, 3 | `math_calc`, `web_search`, `web_fetch` | Base registration; search requires usable provider configuration |
| Default extension tools, 2 | `spawn_sub_agent`, `deliver_files` | Respective extensions enabled |
| Optional compression, 2 | `get_tool_details`, `query_tool_result` | Compressor enabled |
| MCP meta tools, 5 | `mcp_discover`, `mcp_call_tool`, `mcp_read_resource`, `mcp_get_prompt`, `mcp_operation` | Enabled external server; top-level Agent only |
| MCP direct tools, variable | `mcp__<server>__<tool>` | Existing allowlist/direct-exposure configuration; top-level Agent only |
| External extension tools, variable | Defined by installed extension | Successful registration and extension configuration |

With default extensions, no configured external MCP and no external extensions, the top-level registry has **11 tools without Bash or 12 with Bash**. This is a conditional baseline, not a promise of tools active in every model call. `deliver_files` is counted once, under extensions. Bundled Skills add no function schemas.

| Invocation | Model-visible tools |
| --- | --- |
| Quick | None |
| Standard | Current registered top-level tools |
| Long Task planning | `read` only, when present; plan-format repair has no tools |
| Long Task execution groups | Current execution tool scope; file delivery remains restricted until finalization |
| Long Task final summary | None |
| Sub-Agent | Parent tool snapshot excluding recursive `spawn_sub_agent`, `deliver_files` and registrations marked top-level-only, including external MCP |

`ready.capabilities.builtin_tools` is a historical field name for the **full registered tool inventory**, not only the six file tools or the active per-invocation subset. `installed_skills` reports the loaded Skill inventory; `extensions` reports loaded modules. Configuration events/tool updates and the actual model request scope may subsequently change what is available.

## Behavior implemented without model tools

- Payment authorization uses explicit conversation instructions and soft constraints. No payment-specific tool, classifier or approval state machine is registered.
- A main-run `web_search` configuration failure raises the existing setup guide. Managed automation capability failures similarly use the existing settings flow. These are runtime/UI actions, not model setup tools.
- Unknown native actions retain their journal evidence. A fresh observation of the original target informs the model's next decision; uncertain native locks remain enforced.
- An explicit `[ASK_USER]` suspends the current task. Long Task persists its question and continuation checkpoint before releasing the Run; reply resumes the original task/session without adding retry quota. Final-summary questions also suspend completion.

The retired payment/recovery/setup names are listed in [tools](tools.md#computer-and-browser-automation). The five MCP meta tools and direct exposure are unchanged. There is no additional generic authorization tool or spare-toolset loader in this implementation. Settings RPC commands are host/UI APIs, not automatically model-callable functions.

## Source of truth and maintenance

- Base tool registration: [src/index.ts](../src/index.ts), [builtin-tools.ts](../src/tools/builtin-tools.ts).
- Tool ownership and scopes: [tool-registry.ts](../src/tool-registry.ts), [long-task-orchestrator.ts](../src/long-task-orchestrator.ts).
- Skill discovery/loading: [config.ts](../src/config.ts), [skill-loader.ts](../src/skill-loader.ts), [skills-filter.ts](../src/skills-filter.ts).
- Extension defaults/registration: [extensions/index.ts](../src/extensions/index.ts); each extension's implementation defines its actual tool prerequisites.
- MCP exposure: [external-mcp/index.ts](../src/extensions/external-mcp/index.ts).

When these registrations or prerequisites change, update this inventory, the affected detailed guide and all three READMEs together. Historical release/audit entries describe their dated versions and do not override this current inventory.
