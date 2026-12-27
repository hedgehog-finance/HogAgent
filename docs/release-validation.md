# Standalone release validation

Target: https://github.com/hedgehog-finance/HogAgent.git, version `1.2.8`.

## 1.2.8 standalone defaults

The [README smoke test](../test/smoke/readme.mjs) checks the five bundled Skills reported by a fresh RPC process, then adds and removes a workspace fixture through `reload_config` while leaving its dependency directory in place. [Prompt tests](../test/unit/system-prompt-memory.test.ts) exercise Quick, Standard and Long Task with a generated workspace. [Upgrade tests](../test/unit/workspace-instructions.test.ts) cover replacement of the 1.0.1 managed section and preservation of user text. Calculation tests for the [optional Skills](skills.md#optional-financial-skills) now run in the Skills repository. Earlier validation entries describe their original releases.

The standalone checkout passed `npm ci`, `npm run check` and `npm run build` on macOS with Node.js 22.23.1 and npm 10.9.8. The compiled CLI reported `hogagent v1.2.8`. The package dry run contained the five [bundled Skills](capability-inventory.md) and no retired calculation Skill directories.

Vitest passed 1,298 tests across 114 files and skipped 21 conditional tests. `npm run test:readme -- --media-ui` exercised the CLI, RPC, authenticated WebSocket, Chromium uploads and documented examples using temporary settings and a local model fixture. This run used an existing browser installation and did not exercise a live provider.

## 2026-11-04 memory history and migration follow-up

- P2: capture previously kept only the last consecutive user input, and could retain partial output from an earlier failed turn after a later success. Gateway now accumulates the current turn across history pages, invalidates its partial replies on a failed terminal, and retains the original question when an in-place native retry succeeds. HogAgent full-history reads preserve empty `error`/`aborted` boundaries while excluding internal orchestration failures; the ordinary display path and running Harness remain unchanged. Claude Code, Codex and Qoder full-history projections preserve corresponding native boundaries, and WorkBuddy keeps failure terminals when supplied by native replay, including cached reads.
- P2: legacy Skill cleanup removed customized directories solely by name. It now requires a matching official fingerprint or unchanged managed manifest. Customized, unknown and symbolic-link copies are preserved and logged for manual migration; installation of `hog-gateway-tools` and other Skills continues. This restores the agreed preservation rule without re-enabling native memory tools.
- Reproduced the consecutive-input and failed-fragment bugs before the fixes. Final regression: Gateway **573 passed** in 13 files and HogAgent **56 passed** in 3 files (**629 total**). Follow-up review narrowed display filtering to assistant failure boundaries and added a regression preserving textless user media messages. A WorkBuddy loopback-listening test first hit sandbox `EPERM`; the full targeted suite passed with permission for local listening. Both projects' type/protocol checks and diff whitespace checks passed.
- Re-reviewed CRUD/concurrency/deletion, capture recovery, periodic notes, Chat-only injection and retirement configuration. No further confirmed P0–P3 findings remain within this audit scope. Native-history tests use persisted fixtures and mocked providers; they do not establish live five-Agent, network or UI acceptance. No dependencies, API/schema additions, deployment or user-service restart; no vendor or `local-docs/` changes.

## 2026-11-04 native memory retirement audit

Follow-up audit fixed three Gateway distribution issues: local bundled-Skill migration failures now reach sync status (including the throttled path), byte-identical manual copies receive a managed fingerprint for future upgrades, and Finder `.DS_Store` changes no longer invalidate ownership (including earlier manifests containing that metadata). Other remote Skills still sync, modified copies are preserved, and symbolic-link manifests are never written through. Gateway's sub-agent setting also now defaults to HogAgent's actual 50 turns instead of 20, preventing an unrelated full-form save from reducing the runtime limit; explicit values remain intact. These are local fixes with no new interface, dependency, background job or user-data migration.

The follow-up also replaced a non-erasable TypeScript constructor parameter property in Gateway file transfer with an equivalent explicit field/assignment so the aggregate type check can run; transfer behavior is unchanged. Targeted validation: Gateway migration/connection/workspace **107 passed**, runtime settings **17 passed**, HogAgent retirement/configuration **73 passed**, and file transfer **19 passed** (**216 total**). Gateway type/contract/capability checks and Gateway Web build passed. This follow-up did not rerun the unrelated obsolete payment-card cases below, nor perform a live Agent acceptance run or deployment.

- Native `memory` registration, its save/search tools, legacy URL/config projection and WebUI controls are retired. The five remaining extension factories and generic External MCP client are preserved. Gateway memory remains accessible through `hog-gateway-tools`; the official bundled and manual Skill copies now consistently document list/delete as well as save/search/recall/update.
- P2: HogAgent `save_settings` and Gateway Agent runtime settings previously accepted removed memory fields as successful no-ops. Both now reject those fields before any LLM/system persistence, so stale clients must refresh and unrelated settings cannot be partially applied. Existing on-disk legacy fields are ignored without rewriting user files on read.
- P2: incremental `tsc` leaves outputs for deleted sources. The scoped prebuild cleanup removes only the compiled native memory extension and its old tests; user configuration, custom extensions and all memory data are retained. The cleanup is idempotent and verified in a standalone fixture.
- P3: removed obsolete Gateway translations, corrected architecture diagrams/module counts and contradictory Skill documentation. No alternate memory interface or global third-party tool-name blacklist was introduced.
- Focused HogAgent regression: **6 files / 73 tests passed**, including actual loader/registry/provider serialization with legacy memory enabled on disk, settings atomicity, standalone build cleanup and external MCP independence. Gateway configuration/Skill/connection regression: **3 files / 22 tests passed**. General MCP/memory/protocol regression: **3 files / 67 tests passed**.
- Actual WebUI Chrome test `test/browser/memory-retirement.mjs` passed with simulated API/RPC in Chinese, English, Japanese and Traditional Chinese; removed controls stay absent after a legacy ready snapshot, and Save retains supported settings. This is browser verification, not a live Agent/model acceptance test.
- The full WebUI interaction suite also exposed **3 existing payment-card failures** against the already-retired payment UI. The remaining **69 tests passed** when those three were explicitly excluded. They were not changed or counted as passing in this memory-only audit; see the tool-reduction entry below for that independent migration.
- HogAgent check/build, Gateway check/build and Gateway Web build passed. No deployment, installed-process restart, real model call, or user config/data mutation was performed.

## 2026-11-04 tool reduction and conversational continuation

- Removed seven payment/recovery/setup tools; kept the five MCP tools and direct exposure. Current behavior is documented in [tools](tools.md) and [automation](computer-automation.md). Older entries below describe their historical versions, including the retired payment cards and approval state machine.
- HogAgent/Gateway contract and TypeScript checks, Web2 typecheck and Gateway Web TypeScript checks passed. Targeted regression suites cover managed MCP admission, unknown-action observation, native leases, legacy payment rejection, setup events, Standard/Long Task waiting, checkpoint recovery, original-session continuation and project writer release.
- Five local browser suites passed with simulated services: Web2 search setup, automation setup, actual ChatTerminal automation layout and Task replies (`chat-composer/run.mjs --task-reply`), plus standalone WebUI automation settings. Task replies use `continue_task` exactly once without an independent Prompt; paused report sessions retain their original execution mode.
- No deployment, process restart, live payment, or real OS-permission acceptance test was performed in this change.

## 2026-11-04 continuation audit and current capability documentation

- Three audit passes repaired the waiting boundary in Gateway SessionPool and standalone WebUI, replies to a waiting Task while a sibling is already running, lost clarification context after restart, and final-summary questions incorrectly completing a Long Task. The existing Run/Task APIs are reused; no new tool or service interface was added.
- Clarification checkpoint publication now reports failure before declaring a wait. The pending question is retained for history reload, and explicit replies keep their original audit retry budget. Memory and restart continuation both retain completed groups; a resumed final summary does not repeat successful groups in the passing-audit case.
- Regression: HogAgent focused **11 files / 233 tests**, with the final expanded checkpoint tests **2 files / 33 tests**; standalone WebUI lifecycle **22 tests**; Gateway lifecycle/work engine **3 files / 438 tests**; Web2 **3 files / 38 tests**. The actual ChatTerminal browser fixture passed paused/running Task replies, no independent Prompt, and rejected-message queue retention. WebSocket/browser checks used loopback services and simulated subprocesses.
- HogAgent/Gateway contract and TypeScript checks and Web2 typecheck passed. At memory retirement there were five extension factories and five unchanged MCP meta tools. See the [current inventory](capability-inventory.md) for the active Skill set. Source links and all README entry points were checked. Detailed Skills/extension/tool/architecture docs now match current loading, defaults and scope rules; historical release entries below remain historical.
- No deployment, live LLM/provider/payment request, native permission change, or production service restart was performed. Local tests do not establish real-device automation acceptance.

## 2026-11-03 Cua MCP catalog discovery and retired tool admission

- Read-only live diagnostics confirmed CuaDriver 0.38.0 daemon PID 32414 was running and reported Accessibility and Screen Recording granted under its own `com.trycua.driver` identity. MCP negotiated `2026-07-28`; `tools/list` returned 62 tools and `resources/list` returned 11 resources. The failing request was `resources/templates/list`, with structured code `-32601`, not the handshake or permission status query.
- Only optional template-list `METHOD_NOT_FOUND` is treated as empty; other errors remain failures. Managed tools are checked against the catalog after guard preparation and before native dispatch. A retired `screenshot` request now fails locally with `NOT_FOUND`, using the existing prepared-action cleanup rather than creating a dispatched unknown action. Existing unknown journals/leases are retained.
- **74 targeted tests** passed across legacy/modern stdio catalogs, managed guard dispatch, external operations and automation runtime; `npm run check` passed. Tests cover unsupported templates, other template failures, retired tools, cancelled preparations and existing guard/reconnect behavior.
- Using the repaired source with temporary isolated configuration, the real Driver catalog returned connected, 62 tools, 11 resources and zero templates; `get_desktop_state` existed and `screenshot` did not. Independent Playwright MCP catalog negotiation returned 25 tools using isolated/headless launch settings. These checks made zero tool calls and did not operate the desktop or browser, change OS permissions, restart installed services, overwrite the active build or remove recovery locks.

## 2026-11-03 completed setup step styling

- Web2 and 9108 show a green check and green label for each completed setup step. A completed connection check no longer keeps the blue current-step style; rechecking temporarily restores the active third step.
- Existing Web2 chat/menu and 9108 settings browser suites passed with simulated services. Web2 production build and JavaScript syntax/whitespace checks passed.

## 2026-11-03 automatic checks when opening settings

- Separated host automation settings from historical chat write access. Web2 read-only history can open, check and configure the host; original-message, continuation and payment guards remain unchanged. No extra conversation needs to be created for host configuration.
- Web2 expanded cards and the 9108 System panel now run the existing environment check immediately and again after reconnecting while open. Installation progress remains a read-only refresh. Automatic checks keep their result visible; a failed transport send releases the busy state for retry. No model call, installation, enable action or OS permission approval is performed automatically.
- **90 focused tests passed**: Web2 setup/state 20 and HogAgent WebUI 70. Four local Chrome suites passed: Web2 onboarding, actual chat automation layout, actual read-only chat/menu/search flow, and 9108 settings. Web2 TypeScript and production build, HogAgent typecheck, and whitespace checks passed. Browser fixtures simulate provider and OS responses; they do not constitute Windows/Linux/Safari acceptance.
- On macOS, Chrome displayed the automatic environment check and enabled the available controls in a read-only conversation. The standalone WebUI also detected desktop and browser readiness. No model request or desktop action was submitted.

## 2026-11-03 follow-up UI and continuation audit

- Removed the persistent computer-settings button from the 9108 chat area. The composer More menu now opens the existing System settings and restores a deferred task's continuation entry. Idle and ready-without-task states show neither setup nor the runtime summary. Escape returns focus to More; outside clicks and selection close the menu.
- Fixed premature continuation consumption in 9108. Computer/search continuation now requires an accepted socket send; closed/throwing sockets retain requests, drafts and attachments without phantom user messages. New-session transitions block continuation. This is local transport acceptance, not a server execution acknowledgement; uncertain delivery is not automatically retried.
- Fixed the two Gateway aggregate-check failures: credential fixtures use the existing `KeyData.relay.token` contract; UI tests share hoisted API mocks instead of importing browser globals into the server TypeScript project. Production authentication and compiler boundaries are unchanged.
- **124 focused tests passed**: Web2 setup/state 20; Gateway setup, credentials and settings 29; HogAgent search/WebUI 74; authenticated server 1. HogAgent and Gateway full `npm run check`, Web2 TypeScript, JavaScript syntax and whitespace checks passed.
- **Six local Chrome browser suites passed** again: Web2 search flow, actual chat search/menu flow, automation onboarding and chat automation layout; 9108 search and automation settings. Added desktop/mobile menu hit tests, keyboard dismissal and idle-hidden assertions. Existing installation, manual permission guides, check/retry, save/sync, offline recovery and light/dark layout coverage remains passing. OS/service responses are simulated; no search/LLM quota is consumed. Windows/Edge/Safari real-device acceptance remains unverified.
- Source and documentation only; no additional deployment or restart. The running 9108 service must load the updated static assets before this UI appears.

## 2026-11-03 search setup recovery and on-demand controls

- Web2 search setup now separates configuration/save, session synchronization and explicit continuation. Required fields fail locally; provider drafts survive switching, collapsing and same-session disconnection. Reads and saves have bounded waits. A persisted configuration remains successful when Gateway cache delivery fails; explicit reads retry cache delivery without rewriting credentials or invoking a model. Ready cards become compact continuation prompts and disappear after accepted submission.
- Standalone WebUI uses one provider selector, redacted configuration metadata, optional fields in a disclosure, visible read/save feedback, retry and return-to-task controls. Blank password input preserves existing credentials. The original authenticated HTTP routes remain in place; their legacy settings response remains compatible and a redacted search field supports the new form. No new protocol or Relay change.
- Computer setup no longer occupies idle chats. Web2's composer More menu opens Computer and Browser Operations manually; bound task requests still open setup when needed. Manual successful enable/check closes settings; task success leaves only explicit continuation. The button reads Enable, with down/up disclosure icons for expanded/collapsed states.
- **102 focused tests passed**: Web2 setup/state 20, Gateway configuration/auth-origin/cache-retry 12, HogAgent search configuration/WebUI 69 plus authenticated HTTP/WS server 1. HogAgent version/contracts/parser/TypeScript, Web2 TypeScript, Gateway production TypeScript and Gateway settings TypeScript passed. JavaScript syntax and diff whitespace checks passed.
- **Six local Chrome browser suites passed**: Web2 search-card flow, actual ChatTerminal search/menu flow (1280×720, 1000×560, 390×640, 844×480), automation onboarding, actual ChatTerminal automation recovery/layout, standalone search settings (1280×900, 844×480, 390×640), and standalone automation settings (five viewport/theme cases). Tests include button hit testing, light/dark screenshots, retry, draft retention, no implicit continuation, and no startup search reads. Service replies and credentials are fixtures; no real provider or LLM quota is used. Windows/Edge/Safari real-device acceptance is not established by these tests.
- This earlier run found aggregate Gateway check failures in the credential fixture and browser API test imports; the follow-up audit above fixes both. Loopback browser/server tests required sandbox escalation for local listening and were rerun successfully.

## 2026-11-03 native desktop probe stdin fix

- The real CuaDriver 0.38.0 daemon reported Accessibility and Screen Recording as granted under `com.trycua.driver`. Reproduced a no-output timeout with Node `execFile` calling `get_desktop_state` without positional JSON: the CLI waits for piped stdin EOF. Explicit `{}` returned a valid screenshot field in about 0.5 seconds. Mac/Windows probes now include that argument; permissions and capture validation remain intact, Linux MCP is unchanged.
- Native diagnostics only printed permissions, field names and capture length; no screenshot/window content was printed, stored or sent to a model. No click, input, payment, permission change or Driver restart was performed. Windows/Linux native operation remains unverified.
- **19 installer lifecycle tests** passed, including explicit JSON on macOS and Windows with the interactive-session pipe retained. HogAgent version/contracts/parser/TypeScript checks and `git diff --check` passed. The existing source configuration CLI completed a real full environment check in about 1.7 seconds: desktop, browser and installation all available.

## 2026-11-03 standalone 9108 automation settings UI

- Replaced the dense settings block with a host/status header, three setup stages, separate capability values, Mac/Windows illustrations, collapsed diagnostics and consent, and a persistent card footer. No duplicate Apply button when settings are unchanged; automation actions remain independent of the dialog's general Save. Check results require an actual response, with retry after failure. Existing transport, identity, payment and permission boundaries remain unchanged.
- **61 WebUI interaction tests** passed. `test/browser/automation-settings.mjs` passed against actual source assets with mocked HTTP/WS: 1280×900, 1000×640, 844×480, 390×740 light and 390×640 dark; action/Save hit tests, no horizontal overflow, check/retry/success, changed settings, installation/error/offline and no automatic prompt. HogAgent version/contracts/parser/TypeScript checks and `git diff --check` passed.
- A read-only check confirmed the running local 9108 page still served the older static build; source screenshots are not proof of updating that running page. This UI validation did not install Cua, grant OS permissions, restart Agent/Gateway or deploy a service. Real macOS/Windows/Linux desktop acceptance remains unverified.

## 2026-11-03 onboarding flow recovery and actual chat layout

- Audited enable/install, host permissions, checks, failure/repair, disconnection/reconnection, explicit continuation and disable. Fixed synchronous connection errors leaving Web2 busy, session-sync failures disabling recovery controls, overlapping Gateway progress/Web2 capability polls discarding slow responses, and standalone WebUI requests waiting forever after a missing response. Late installation reads cannot overwrite completion. Browser-only tasks can continue with verified browser capability while desktop access is unavailable.
- Web2 uses explicit up/down disclosure icons and keeps actions reachable in the real ChatTerminal layout; errors scroll within the content area. Browser hit tests cover 1280×720, 1000×560, 390×640 and 844×480, with dark/light themes, failed synchronization and draft retention. The standalone onboarding simulation additionally covers failed progress reads, repair, explicit continuation and disable; the search card browser regression covers shared styles.
- Focused regression: Web2 setup/state **19 tests**, Gateway setup/UI/routes **30 tests**, HogAgent installer **17 tests** plus final WebUI **59 tests**. TypeScript checks cover Web2 and Gateway settings; HogAgent version/contracts/parser/TypeScript checks also pass. Browser tests use local Chrome and simulated service responses; no LLM quota is consumed.
- These checks do not grant or verify real macOS TCC permissions, Windows/Linux desktop access, or native Driver installation. No publication, deployment, service restart or Relay change is included.

## 2026-11-03 illustrated installation and host setup

- Web2, Gateway settings and standalone WebUI now show installation activity immediately, collapse the risk notice by default, and use Mac/Windows host illustrations. Manual completion invokes the existing environment check; it never grants permissions or resumes a task automatically. Installed-but-unverified desktops show the guide too. Reconnected terminals follow an existing installation without starting it again; installation failures remain actionable.
- Focused checks passed: HogAgent installer/WebUI **73 tests** (final WebUI-only recheck: **56**), Gateway settings **5 tests**, Web2 setup/state **14 tests**. HogAgent contract/version/parser/TypeScript checks and both frontend TypeScript checks passed.
- `frontend/web2/tests/browser/automation-setup.mjs` passed with local Chrome and a simulated Gateway: immediate animation, collapsed notice, platform-specific illustrations, check failure/success, offline and reconnect progress, narrow dark layout and reduced-motion support. The illustrated switches are static instructions, not OS permission controls. No Cua installation, OS permission changes, real desktop acceptance, deployment or service restart was performed for this UI change.

## 2026-11-03 on-demand web search setup

- Task-driven setup only: no startup inventory scans, no extra model check and no test search. Fetch is excluded from search capability. The setup request survives the tool turn ending, stays bound to its Session/Run, and is revoked by a new Run. Read/save responses redact API keys; the selected provider's prerequisites are checked locally.
- HogAgent full regression before the final damaged-config/idle-request guards: **107 files, 1119 passed, 21 skipped**. Final focused search/configuration/prompt regression: **3 files, 37 passed**. Standalone WebUI interaction regression: **54 passed**.
- Gateway protocol, cache-refresh and adapter regressions: **4 files, 142 passed**. Web2 existing automation/payment regressions: **3 files, 14 passed**. The committed `frontend/web2/tests/browser/search-setup.mjs` passed with local Chrome and a simulated Gateway, covering on-demand reads, credential masking, failed-save retention, explicit/retryable continuation, revocation, disconnection and desktop/mobile dark layouts.
- HogAgent version/contracts/chart-parser and TypeScript checks, Gateway contracts/capability mappings and production TypeScript, and Web2 TypeScript passed. HogAgent/Gateway TypeScript emission was checked in temporary output directories so the running Gateway build was not replaced. These are compile/contract checks, not a new package publication or deployment.
- All search tests use temporary configuration and fake credentials; no real provider or LLM quota was used. This does not establish real-provider availability, Windows/Edge/Safari behavior, or new Cua acceptance. The running Gateway was not restarted for this search change.

## 2026-11-03 onboarding follow-up audit

- Separated standalone WebUI management results from native session state: configuration reads cannot mark a reconnected session synchronized or unlock payment confirmation. Late replies are ignored, and static reads preserve completed environment checks only for the same host/configuration/installation.
- Bound Web2 installation and polling to one captured Gateway connection. Gateway rechecks the authenticated account after configuration operations before reloading Agent sessions. New Runs publish setup-request revocation; continuation is consumed once after accepted submission, while failed Web2 submission remains retryable.
- HogAgent full suite: **106 files, 1111 passed, 21 skipped**. Gateway focused automation/configuration/UI regressions: **4 files, 45 passed**. Web2 setup/payment/connection regressions: **4 files, 16 passed**.
- HogAgent build, Gateway production TypeScript, Gateway settings Vite build and Web2 TypeScript passed. Installation/permission helpers used mocks; loopback tests used temporary configuration and mock credentials.
- Real macOS permissions, Windows/Linux desktop and browser device acceptance remain **unverified**. No native dependency was installed/enabled, no system permission was changed, and no service was published or deployed by this audit.

## 2026-11-03 onboarding and OS permission guidance

- HogAgent full suite: **106 files, 1107 passed, 21 skipped**. Final localized changes were rechecked with **46 runtime tests** and **49 WebUI interaction tests**.
- Gateway configuration/automation/UI regressions: **5 files, 50 passed**, including reading installation progress while the write queue is occupied, terminal-only permission requests, authenticated consent attribution and Session isolation.
- Web2 automation/payment regressions: **3 files, 10 passed**; TypeScript passed. HogAgent build, Gateway production TypeScript and Gateway settings Vite build passed.
- Native installation and permission helpers were mocked. Real macOS TCC, Windows desktop, Linux X11/Wayland/headless, and browser device acceptance remain **unverified**. No Driver was installed or enabled on this developer machine, no system permission was granted, and no service/Relay was deployed.
- Loopback integration tests required running outside the sandbox because its listener probe returned `EPERM`; they use temporary configuration and mock credentials. Existing unrelated changes and protected directories were preserved.

## 1.2.7 computer and browser automation

This delivery includes source and documentation only. It does not install Cua on the developer's desktop, publish packages, deploy services, or change Relay. The managed dependency manifest pins Cua Driver `0.38.0`, Playwright MCP `0.0.84`, and that MCP release's exact upstream Playwright dependency `1.65.0-alpha-2026-10-30`. Archives are checked before extraction; no runtime `@latest` resolution is used.

Validation used macOS and Node.js `22.23.1`, isolated temporary homes, mock model/native protocols, and loopback HTTP/WebSocket services. The latest HogAgent run includes the follow-up dispatch/payment/recovery audit below.

| Check | Result |
|---|---|
| HogAgent `npm run build` | Passed, including version, contract and chart-parser checks |
| HogAgent full Vitest suite | **106 files passed; 1,097 tests passed, 21 conditional tests skipped** |
| Gateway backend focused regression | **11 files, 811 tests passed**, including actual loopback HTTP route tests |
| Gateway production TypeScript | Passed with `tsconfig.build.json` |
| Web2 automation, payment card and suggestion regression | **14 tests passed**; TypeScript passed |
| Gateway automation settings UI regression | **3 tests passed**; TypeScript and production Vite build passed |
| Diff and protected directories | `git diff --check` passed; no changes to `hogagent/src/vendor/` or `local-docs/` |

The HogAgent suite includes consent, pinned installation, offline failure, repair, cancellation races, Windows startup ownership, X11/Wayland routing, reserved MCP names, payment checks, expired/repeated/forged replies, script blocking, native-call recovery, desktop lease ownership, WebUI reconnect/restart, media compression and diagnostic redaction. Ordinary MCP, text conversations, authentication, billing metadata and standalone packaging regressions are included. Gateway tests cover first-write durable Task admission, idempotent Chat-to-Work handoff, cancellation during creation, recovery, trusted replies, and execution deadlines during human confirmation.

Follow-up code audit (2026-11-02):

- Locally refactored preparation and native dispatch into separate phases, with one dispatch claim per ticket. Connection, permit, cancellation and pre-send failures no longer leave an uncertain desktop lock; a genuinely dispatched timeout still retains ownership.
- Added final dispatch checks for payment-flow entry and approval expiry. Transaction binding includes the description, so a changed purchase/subscription cannot reuse the previous confirmation solely because recipient and price match.
- Refused legacy managed `input_required` responses as well as opaque Task updates. Manual MCP input/Task behavior retains its existing regression coverage.
- Isolated damaged/mismatched WebUI recovery records and unavailable registered workspaces. Original evidence is retained, while valid sessions and the server continue starting.
- HogAgent `npm run check`, `npm run build`, and the full suite above passed. Gateway recheck of `automation`, `automation-recovery`, `hogagent-adapter-stdin` and `work-engine` passed **4 files / 429 tests**. The earlier broader Gateway/frontend results remain listed above; no real-platform acceptance was added.

Second code audit (2026-11-02):

- Reproduced two races where a queued write or payment-completion check used state from before acquiring the desktop lease. Both now re-read unknown/dispatched outcomes after ownership is acquired and stay blocked until reconciliation.
- Payment entry rechecks cancellation and Session ownership after asynchronous admission, including already-admitted tasks and standalone runs.
- Cua element references cannot be rebound across MCP reconnects, business Sessions or Driver sessions. Disconnect/close clears the cache; reference checks also compare the connection that produced the snapshot.
- Prepared writes retain their observation's process-local connection identity. Native reconnect requires new preparation, and payment confirmation is invalidated even when the new connection reports identical transaction fields and target labels. Public RPC and persisted recovery target formats remain unchanged.
- Seven new regressions were added. Targeted native-guard/reference/runtime/manual-MCP checks passed **4 files / 68 tests**; full HogAgent regression passed **106 files / 1,097 tests**, with **21 conditional skips**. Production build (including TypeScript and contract checks) and `git diff --check` passed. Gateway/frontend results above are from the previous validation runs; this audit did not change their code or repeat real-machine acceptance.

Reproduce HogAgent checks from `hogagent/`:

```text
npm run build
npx vitest run --maxWorkers=4 --reporter=dot
```

Keep `HOGAGENT_TEST_API_KEY` unset to skip live-provider tests. HTTP/WebSocket tests need permission to listen on localhost. Gateway's production type check passes; its broad test-source type check still contains existing `KeyData.ws` and Web `window` fixture errors, and is not claimed as passing. Vite reports its existing large-chunk warning.

| Real-machine acceptance environment | Result |
|---|---|
| Windows 11 interactive desktop, service/SSH attachment, first permissions, Chrome/Edge | **Not performed** |
| macOS signed App identity, Accessibility/Screen Recording, real app/browser control | **Not performed** |
| Linux X11 desktop | **Not performed** |
| Linux Wayland compositors | **Not performed** |
| Linux headless browser host | **Not performed** |
| Real payment or external purchase | **Not performed** |

Mocked Windows path/task tests and Linux environment probes do not establish real-platform acceptance. Playwright uses an independent browser profile; no unverified same-tab transfer or personal-profile copying is provided. An uncertain in-flight native call retains its lock until the old controller/Driver is proven stopped and the outcome is checked; this case does not claim automatic resumption. See [computer automation](computer-automation.md) for the explicit recovery procedure and payment-recognition limits.

## 1.2.6 standalone publication validation

The release uses the HogAgent source snapshot from monorepo commit `e9388bdcf5afeaca52021c8d89818a31829b6e6a`. Publication validation found and fixed one test-fixture omission: the standalone contract test must copy the generated media contract alongside the existing protocol and artifact contracts. Runtime source remains identical to that snapshot; 1.2.7 computer automation is not included.

Validation ran on macOS with Node.js `22.23.1` and npm `10.9.8`, from a separate checkout using the existing dependency installation. This was not a fresh dependency-installation test. Type checks, build, and README smoke tests including `--media-ui` passed. Smoke tests used temporary workspaces and loopback model fixtures without provider credentials; they cover native image/video payloads, distinct upload intents, browser previews, CLI/RPC/WebSocket flows, and all six examples. Real operating-system clipboard and provider acceptance remain unverified.

After the fixture correction, the full Vitest suite passed: **96 files, 943 tests passed, 21 conditional tests skipped**. The compiled CLI reports `hogagent v1.2.6`; `git diff --check` also passed.

## 1.2.5 workspace template validation

HogAgent now ships standalone workspace template `1.0.0` as a compiled module, with no Gateway template or asset dependency. CLI/RPC, Web UI and programmatic startup initialize `AGENTS.md`; upgrades preserve personal rules outside the managed section. Fresh standalone `default` users are provisioned automatically and the programmatic default honors `HOGAGENT_USER_DIR`.

Local type checks, build and full regression passed. Focused tests additionally cover UTF-8 BOM/CRLF preservation, unmarked files, older/same/newer template versions, malformed markers and versions, read/replacement failures, detected concurrent edits and the managed-mode exclusion. An isolated subprocess test copies only the two HogAgent template modules into a directory without sibling projects and successfully creates workspace rules.

The updated README smoke test passed programmatic initialization, a fresh default CLI workspace, an explicit workspace with existing personal rules, and Web UI upgrade from an older template. The loopback model fixture verifies that generated rules reach actual model requests. Interactive, RPC, authenticated WebSocket and all six examples passed. These 1.2.5 checks used the local fixture; the earlier real-provider checks below belong to 1.2.4.

## Initial 1.2.4 publication validation

Validation used macOS with Node.js `22.23.1` and npm `10.9.8`. A clean standalone directory contained only the HogAgent release files, with no sibling `contracts/`, Gateway or Web2 checkout and no reused `node_modules`.

| Check | Result |
|---|---|
| `npm install` in the clean standalone directory | Passed |
| `npm run check` | Passed in both layouts |
| `npm run build` | Passed in both layouts; includes offline Markdown/chart preview assets |
| `npm test -- --run` | 92 test files passed; 867 tests passed and 21 conditional tests skipped (other platforms or explicit live-test credentials) |
| `npm run test:readme` | CLI help/version, interactive chat, RPC, Web UI assets/authenticated WebSocket and all six runnable RPC examples passed |
| Web UI browser regression | Passed across ten themes and five viewports |
| Browser preview regression | Markdown tables, formulas, chart parser and image access passed in two themes and three viewports |
| Actual model conversations | Interactive, RPC, WebSocket and basic-chat (normal/debug) passed using the configured Hedgehog `qwen3.8-flash` provider |
| Documentation links | Relative documentation links stay inside the standalone checkout; paths in code examples are illustrative |

The default README smoke test uses a loopback OpenAI-compatible model fixture, temporary settings and a workspace whose path contains spaces. It runs actual HogAgent subprocesses and exercises a real `math_calc` tool loop. The fixture checks transport, lifecycle and example code; it does not evaluate the quality of financial answers or generate every requested deliverable. Real-provider validation sends only short text prompts through HogAgent's normal entry points. It neither changes the user's configuration nor publishes credentials.

To repeat the checks:

```bash
npm install
npm run check
npm run build
npm test -- --run
npm run test:readme
```

Optional real-provider smoke test (uses your configured API quota):

```bash
npm run test:readme -- --live-config /absolute/path/to/llm-settings.json
```

GitHub Actions runs install/check/build/README smoke on Linux, macOS and Windows using the minimum supported Node.js `22.19.0`; the full regression suite runs on macOS. See the repository's Actions page for the results of a particular commit.

## Release fixes

- Bundle shared contract inputs and the generated chart parser, while keeping drift checks against canonical monorepo sources. Both layouts reuse the same contract generator.
- Document cloning, workspace paths, API-key prerequisites and shutdown in all three README translations.
- Start example subprocesses with the current Node.js executable; run TypeScript examples using native Node.js support. Remove misplaced trailing shebangs.
- Wait for complete agent turns, including tool execution, and issue `steer`/`follow_up` only during an active turn. Use current file tools and event fields in examples.
- Correct the package's compiled module entry point and remove documentation links that require sibling projects.
- Preserve LF text files on Windows checkout so generated contract checks do not mistake CRLF conversion for stale source.

The public snapshot contains source, vendored Pi, built-in Skills, tests, documentation and FinanceGym reports. Local editor state, dependencies, compiled output, user settings and credentials are excluded. Vendored Pi source is unchanged.

## Dependency status

The clean installation reported 15 npm advisories (3 moderate, 12 high) in the existing dependency tree. Dependency upgrades and their compatibility review were not part of this source-publication change. Re-run `npm audit` for the current advisory details; the count can change independently of this release.

The first cloud run exposed Windows CRLF conversion, a Homebrew framework Python symlink layout, and a download stream that could send newly appended bytes beyond Content-Length. Follow-up fixes preserve checkout line endings, validate the exact base interpreter link, and bound the download stream. These failures were addressed rather than skipped.
## 1.2.6 多模态输入

本次构建、类型检查、108 项相关单元回归及 `node test/smoke/readme.mjs --media-ui` 通过。后者使用本机模拟模型验证实际 Harness 图片／视频 payload、普通文件排除、媒体单独发送，以及 WebUI 两个上传入口和图片预览。Windows／macOS 的真实剪贴板和 Safari 验收尚未执行；不将模拟协议测试视为真实供应商验收。协议见[多模态输入](multimodal-input.md)。
