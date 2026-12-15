# TASKS: build Context Decay Monitor as a Forge app

Written 2026-12-11. Codegeist 2026 deadline: **2026-12-22, 12:00 p.m. PT**; aim to submit by **Dec 20**. That leaves 9 working days. The standard to meet is the one the other two apps in this folder reached (Regulated Handoff Context, Decision Briefing Agent): tested, CI-gated, PR-only, deployed to production with a sharing link, and documented for judges.

Status 2026-12-11: decisions taken (section 3). Both apps are built, tested and in CI; the Jira app is deployed to development and installed on one-atlas-bodj. Next: the Bitbucket app install, pairing, and the live run (section 8).

## 1. The requirement

**Category:** Apps for Software Teams.

**The idea.** Release-confidence apps ask "is this release ready now?". This app asks "how fast does the context that made it safe expire?". Every open PR (and release candidate) gets a **Context Half-Life in hours**. The app records the signals behind a "go" decision and watches them degrade. When the half-life expires, it posts a **Jira comment** and a **Bitbucket PR note**, for example: "This approval was based on spec v3.2, which was updated 4 hours ago. Re-validate before merge."

**Signals named in the requirement:** reviewer approvals, linked specs, passing CI, resolved blockers. Also mentioned as things that change underneath a PR: dependency versions, teammate availability, incident history.

**Modules named in the requirement:** "bitbucket:pullRequest webhook", `jira:issuePanel`, `rovo:agent` (answers "Why did this PR's context expire?"), `rovo:mcp` (a `get-context-half-life` tool for IDE agents).

**What must stay distinct from the competition:** no 0–100 readiness score (ReleasePulse, ShipGuard Context), no file blast-radius ranking (Faultline, BlastRadius), no decision-contradiction checks (Precedent). The product is a *decaying* signal with a reason for each loss of freshness.

## 2. Platform facts that shape the build (checked 2026-12-11)

| Fact | Source | Consequence |
| --- | --- | --- |
| Multiple-product Forge apps (GA) support **only Jira and Confluence**: one required, the other optional | developer.atlassian.com/platform/forge/app-compatibility | One GA app **cannot** be both a Jira and a Bitbucket app |
| Jira + Bitbucket in one app is possible only as a **Global App (EAP)**: sign-up needed, links must be **optional** ("Required linking are not supported"), UI must be `global:ui` with UI Kit during the EAP | same page | The current manifest's `bitbucket: required: truef` is wrong twice (typo, and required links are not allowed). EAP apps may not be installable by judges |
| There is no Forge module called `bitbucket:pullRequest`. PR events arrive through a `trigger` on `avi:bitbucket:created/updated/fulfilled/rejected:pullrequest` and `avi:bitbucket:updated:pullrequest-reviewer-status`. The PR page UI is `bitbucket:repoPullRequestCard` | Bitbucket Forge events reference; bitbucket-repository-pull-request-card module | The "webhook" in the requirement means a trigger. A PR card is the natural Bitbucket UI |
| Teamwork Graph `jiraWorkItemDevelopmentArtifacts` returns a Jira issue's pull requests (`status`, `lastUpdatedAt`, `reviewers`, `url`), builds and deployments, as the user | Saved live schema in `decision-briefing-agent/tests/fixtures/twg-schema.graphql`, used live in Decision Briefing Agent 3.0.0 | A **Jira** app can see PR state and CI without being a Bitbucket app, but cannot post a Bitbucket note or receive Bitbucket events |
| Rovo agents and `rovo:mcp` work in a Jira/Confluence app (proven in both other apps) | Live tests in this folder | **Not verified** for a Bitbucket-only app or a Global App |
| One Forge app **cannot be installed** on both a Bitbucket workspace and a Jira site: `forge install` answered "Workspace scopes can not be used with site scopes" for a spike app with Jira, Confluence and Bitbucket compatibility (2026-12-11), although `forge lint` and `forge deploy` accepted it | Live spike | Option (a) as one app is impossible; see decision 1 |
| Forge web trigger URLs are `https://<app id>.hello.atlassian-dev.net/...` | `forge webtrigger create` on the Jira app (2026-12-11) | Each app's outbound connection can name its partner's host exactly |
| Forge `action` modules have 55 s; scheduled triggers 55 s by default, up to 900 s with `timeoutSeconds` | developer.atlassian.com/platform/forge/limits-invocation | An hourly recompute must work in batches |
| Triggers and scheduled jobs have no user, so they must call products `asApp()` | Forge runtime model | Data stored by the app must not be returned to a user without checking that user's own access (section 6) |

## 3. Decisions (answered 2026-12-11)

1. **Architecture: two Forge apps that talk to each other** (the owner chose this after the spike showed one app cannot hold Bitbucket and Jira; "don't cut anything").
   - **Context Decay for Jira** (`jira/`, app `b6444f23-bf83-4a92-b2d3-229a8ab8f0e9`, Jira required, Confluence optional): the half-life model, storage, `jira:issuePanel`, `jira:adminPage` (pairing), the Jira comment, the Rovo agent, the MCP tools, the hourly recompute, and the Jira/Confluence evidence (specs, blockers, incidents, postmortems, account status).
   - **Context Decay for Bitbucket** (`bitbucket/`, app `f9df384d-03a5-4485-8242-12ece475edb6`): the product trigger (pull request, reviewer status, push, build status), the Bitbucket evidence (approvals, commits, CI, target branch, dependency files, workspace membership), the PR card, the PR note, the workspace settings page (pairing), a daily refresh.
   - They exchange **signed messages** (HMAC-SHA256, 5-minute window) through each other's web trigger. Each manifest allows exactly one outbound host: the partner's web trigger.
2. **Third submission:** yes.
3. **Signals:** all of them. Approvals, commits after approval, changes requested, linked specs (Confluence versions), CI, blockers reopened or added, dependency files on the target branch, approver availability (workspace membership, account active), incident history and new incidents, postmortems.
4. **Writes:** one notice per distinct expiry and at most one per 24 hours per pull request; the Jira comment on each linked issue and one Bitbucket PR note.
5. **Repo:** `context-decay-apps/` holds both apps; GitHub `vamegah/context-decay-monitor`, MIT, Victor Amega. Vendor files (`AGENTS.md`) are ignored.
6. **App IDs and folders:** both apps were made with `forge create` in new folders (`jira` from the `global-ui-jira-issue-panel` preset, `bitbucket` from `product-trigger`), as the workspace rules require. The old `context-decay-monitor/` folder is untouched.

## 4. The model (to build in every option)

The half-life must stay explainable. Every number on screen comes with the events that moved it.

- **Go snapshot.** When a PR reaches "go" (all required approvals and CI passing), store what the decision rested on: approval times and reviewers, the head commit, CI result and time, each linked spec page id and **version**, each blocker issue key and status.
- **Decay.** Freshness falls with elapsed time from the go snapshot: `freshness = 0.5 ^ (hours / halfLife)`. The half-life starts at a team default (proposed 72 h) and is **shortened** by signals of a fast-moving context (many target-branch commits per day, many open PRs touching the same files). Every factor is listed with its effect in hours.
- **Invalidating events end the half-life immediately** (freshness 0, "context expired"), each with its own sentence:
  - a commit after the last approval: "Approved at commit abc123; 2 newer commits since."
  - a linked spec edited: "Approval was based on spec 'Payments API' v3.2; v3.3 was published 4 hours ago."
  - CI failing or rerun red after the approval.
  - a resolved blocker reopened.
- **Expiry** fires when freshness drops below 50 % (one half-life) or on an invalidating event. That is what triggers the comment and note (decision 4).
- **Confidence is coverage, not probability.** If the app could not read a signal (no CI connected, page not visible), the explanation says so and the half-life is marked "partial evidence".
- **Pure domain module** (`src/domain/decay.js`): no Forge calls, fully unit-tested, with fixed-clock tests for each rule.

## 5. Work items

### P0: foundation (day 1)

- [ ] Decision 1 spike (only for option a): register an app with `global:ui`, optional Jira and Bitbucket links, one `rovo:agent` and one `rovo:mcp` tool. Deploy, install on the demo site, and confirm the agent and the MCP tool appear. If any of this fails, fall back to option (b).
- [ ] Create the app with `forge create -t <template> <name>` in a new folder (decision 6), review what the template generated, then write `manifest.yml` for the chosen architecture: the real compatibility block, and only the scopes that are used. Run `forge lint` after every manifest change.
- [ ] `git init`, `.gitignore` (node_modules, .forge, vendor files), `.gitattributes`, a public GitHub repo (decision 5), a protection rule on `main`, PR-only workflow from the first commit.
- [ ] `package.json`: name, `"type": "module"`, scripts (`test`, `test:isolated`, `test:coverage` with a floor, `lint`, `lint:forge`), ESLint 9, the same dev dependencies as the other apps.
- [ ] GitHub Actions CI: tests, coverage floor, lint, `npm audit --omit=dev --audit-level=high`.

### P0: core (days 2–5)

- [ ] `src/domain/decay.js`: the model in section 4, with tests for every rule and every sentence.
- [ ] Evidence collection for the chosen architecture:
  - (a) Bitbucket trigger handler: PR created or updated, reviewer status, fulfilled or rejected. Read commits, reviewers and build statuses; take the go snapshot; detect invalidating events. Parts of the existing `src/index.js` (issue-key extraction, reviewer merging, event timeline) can be reused after review and tests.
  - (b) Scheduled job: for Jira issues with linked PRs, read `jiraWorkItemDevelopmentArtifacts` (PR status, reviewers, builds), linked Confluence page versions and blocker links. Validate every Teamwork Graph query against a saved live schema, as in Decision Briefing Agent.
- [ ] Spec tracking: find linked Confluence pages (Jira remote links and links in the PR description) and store the page **version** at go time. A later version is an invalidating event.
- [ ] Storage: one record per PR (go snapshot, events, current freshness), an index by Jira issue key, a bounded index for the scheduled job. TTL on records of merged or declined PRs.
- [ ] Scheduled recompute (hourly, batched within the time limit), so freshness keeps falling without new events.
- [ ] Expiry notices (decision 4): a Jira comment on the linked issue and, in option (a), a Bitbucket PR comment. Each says which signal expired and what to re-validate, with links. Deduplicate them by PR and expiry reason.
- [ ] `jira:issuePanel` (UI Kit): the PRs linked to the issue, each with freshness, half-life, hours left, and the reasons (the factors and invalidating events) with links.
- [ ] (a) only: `bitbucket:repoPullRequestCard` with the same summary on the PR page.

### P0: agent and MCP (days 5–6)

- [ ] Actions, read-only (`GET`): `get-context-half-life` (one PR, or every PR of a Jira issue), `explain-context-expiry` (the timeline and reasons), and `list-expiring-context` (PRs that expire in the next N hours).
- [ ] `rovo:agent` "Context Decay Agent": answers "Why did this PR's context expire?" from the stored evidence only. It separates facts from the heuristic and says what it could not see. Conversation starters.
- [ ] `rovo:mcp` exposing the same tools. `skills/context-decay/SKILL.md` with a contract test.
- [ ] Prompt-injection guard on all text from PRs, commits, Jira and Confluence before it reaches the agent (reuse the approach from Decision Briefing Agent's `untrusted.js`).

### P0: tests and gates (all along)

- [ ] Unit tests for the model, the event handling and the notice text. Handler tests with fakes that behave like Forge (the `route` tag is required).
- [ ] Manifest contract test: handlers exist, the agent and MCP list the same actions, read-only actions are `GET`, every input is read, and the scopes match the README table.
- [ ] Security tests: no stored data is returned without the access check (section 6); notices are posted only by the expiry path.

### P1 (days 7–8)

- [ ] Target-branch movement as a decay factor (commits on the destination branch since go).
- [ ] Release candidates: a Jira fix version gets the lowest half-life of its PRs, shown on the issue panel of an issue in that version.
- [ ] Demo data guide (`docs/demo-data.md`): a repo, a Jira epic with linked PRs, a spec page in Confluence, and the edits that make a PR expire during the video.

### Submission (days 8–9)

- [ ] README with a judge quick start (install link, what you need, steps with expected results, known limits), plus security notes and a scope table.
- [ ] `LICENSE`, `PRIVACY.md`, `TERMS.md`, `docs/data-handling.md`.
- [ ] Production deploy, Sharing turned on, installation link, a clean install test on the demo site.
- [ ] MCP tested from an external client (Kiro).
- [ ] `docs/devpost.md` and `docs/demo-script.md` written from tested behaviour. Bonus prizes: Best Agents and Best app with Atlassian MCP; Teamwork Graph too if option (b) or the graph is used.
- [ ] Live results recorded in section 8.

## 6. Security and permissions (must hold in every option)

- **Reads for users run as the user.** Rovo, MCP and panel calls use `asUser()` for product reads. Stored records (Forge storage is always read as the app) are returned only after checking, as the calling user, that they can see the Jira issue (a `GET` of the issue as the user, or Jira's `mypermissions` API) and, in option (a), the repository (Bitbucket's permission API). Otherwise they return "not found", the same as for a missing PR.
- **Background work runs as the app.** Triggers and the scheduled job have no user. Their output is stored, never returned directly, and every user-facing read goes through the check above.
- **Writes are narrow:** one comment per expiry (decision 4). No other change to PRs or issues. A contract test holds the code to those calls.
- **No secrets, no egress** unless option (c) is chosen.
- **Personal data:** store account ids only, never names or emails (as decided for Decision Briefing Agent).

## 7. Code layout

| Path | What |
| --- | --- |
| `jira/src/domain/decay.js` | The half-life model (pure, fully tested) |
| `jira/src/domain/notices.js` | The expiry notice: one set of lines, as Jira ADF and Bitbucket Markdown; when to post |
| `jira/src/services/evidence.js` | Jira and Confluence evidence for the go moment |
| `jira/src/services/pipeline.js` | Snapshot in, half-life out, notices; also the hourly recompute |
| `jira/src/handlers/` | Web trigger, Rovo/MCP actions, issue panel and admin page resolvers |
| `bitbucket/src/services/snapshot.js` | The pull request snapshot sent to the Jira app |
| `bitbucket/src/handlers/` | Events, web trigger (state, notes), PR card and settings resolvers, daily refresh |
| `*/src/shared/protocol.js` | The signed protocol; identical in both apps (a test compares them) |

The earlier draft in `../context-decay-monitor/` was reviewed, not reused: its app id did not exist, every call ran as the app with no access checks, and it had no tests.

## 8. Live results

Record each run here: date, version, what was tried, the result, and the `forge logs` evidence.

- 2026-12-11: review only. Folder present; not a git repo; no GitHub repo; Forge app id `45454623-5e42-418c-98c9-1d8ac173899a` not found for the logged-in account; nothing deployed or installed.
- 2026-12-11, spike: one app with Jira, Confluence and Bitbucket passed `forge lint` and deployed, but `forge install` failed: "Workspace scopes can not be used with site scopes".
- 2026-12-11, Jira app 3.0.0 (development): deployed and installed on one-atlas-bodj (Jira, then Confluence linked). Web trigger URL host confirmed as `<app id>.hello.atlassian-dev.net`.
- 2026-12-12, Bitbucket 2.0.0: the PR card failed with "Field 'key' must match pattern": Forge KVS keys refuse the braces of Bitbucket UUIDs (and "/"). PR commit reads failed with 400 "Invalid page": that list is cursor-paged. Fixed (Bitbucket 2.1.0, Jira 3.2.0): keys drop braces (`storageKey`), paging follows the `page` token of `next`; the test fakes now refuse invalid keys like Forge.
- 2026-12-12, Bitbucket 2.1.0 on workspace `vamegah`: the PR card loads. Pairing on both settings pages done by the owner; both Test connection buttons answered.
- 2026-12-14: PR events (created 18:29, updated 18:31, reviewer status 18:33 UTC) each sent a snapshot; the card and the MSD-23 issue panel showed the half-life once the PR named MSD-23. The issue panel only appears after it is added from the issue's app button.
- 2026-12-14, Jira 3.3.0: Jira's "Link Confluence page" stores `viewpage.action?pageId=` links, which were not recognised; fixed. The spec was linked from the PR description and by mentioning MSD-23 on the page. After a re-approval and a spec edit, card and panel showed: "Context expired: This approval was based on spec "Promo API spec" version 2, which was updated less than an hour ago (now version 4). Re-validate before merge." (owner). `forge logs`: expiry notice for PR #5 at 22:26 UTC (issues: 1, note: true); an earlier notice for PR #1 at 19:32 UTC. The hourly recompute evaluated the open records each hour.
- 2026-12-14, Jira 3.3.0: every Rovo action failed with "deps.visibleIssueKeys is not a function": Forge calls actions as handler(payload, context), and the context replaced the test-dependency argument. Fixed in 3.4.0 (index.js wrappers pass the payload only; a test calls each action with a Forge-like context). After the fix the owner asked the Context Decay Agent the three questions (why MSD-23's PR expired; PR 5 by repository and number; what goes stale in MSD): all answered correctly.
- 2026-12-14, Jira 3.4.0, MCP: Tools turned on in Atlassian Administration (owner). Sign-in through `mcp-remote` succeeded at 23:32 UTC (token saved), but the bridge (0.18.3, also 0.18.1) could not connect: Atlassian's MCP server answered every first request with HTTP 400, JSON-RPC -32020 "Protocol or method header mismatch". Direct calls to `https://mcp.atlassian.com/forge/b6444f23-bf83-4a92-b2d3-229a8ab8f0e9` with the same token, header `MCP-Protocol-Version: 2025-03-26` and no `Mcp-Method` header, worked: `initialize` 200 (server protocol 2025-03-26), `tools/list` 200 with `get-context-half-life_development`, `explain-context-expiry_development`, `list-expiring-context_development`, and `tools/call` get-context-half-life for MSD-23 returned PR #5 `status: expired` with the spec reason. Recorded as verified: the tools work; the Kiro connection is a client/server protocol issue outside the app. Kiro with a direct `url` entry did not start a connection (no log lines). Retry Kiro before recording the video.
- 2026-12-14, Bitbucket 2.1.0 / Jira 3.4.0, dependency signal: after a re-approval of PR #5, a commit adding `package.json` straight to `main` (push event) refreshed PR #5; card and MSD-23 panel showed "Context expired: Dependencies changed on main after the approval (1 commit: package.json). Rebuild and re-test against them." (owner).
- 2026-12-15, CI signal: Pipelines turned on and a failing `bitbucket-pipelines.yml` committed to the PR branch; the build failed (owner). `forge logs` showed push and PR update events but no build-status event in that hour, and the reviewer's last approval (00:56 UTC) was before the pipeline commit (00:59), so the CI_FAILED reason was not yet seen on the card. Open: re-approve, re-run the build, check the card; if no build-status event arrives, a PR update re-reads the statuses.
- 2026-12-15 (owner: "1 yes, 2 in-app"): async events queue in both apps (Jira 3.5.0: `context-decay-jobs`, consumer up to 300 s, concurrency 5; Bitbucket 2.2.0: `context-decay-refresh`, up to 120 s, concurrency 3); triggers only check, store and enqueue; retries up to 3 with claim-before-post for notices and an older-snapshot guard. Four in-app guardrail layers (injection, jailbreak with obfuscation handling, PII and secret redaction, topic and scope) on every agent result, the PR card state, the issue panel and notices. Deployed to development; minor versions, no new scopes. Not yet run live: a PR update through the queue.
- 2026-12-15, production: both apps deployed from main (9408aee) as 2.0.0; Jira app installed on one-atlas-bodj (Jira and Confluence), Bitbucket app on vamegah. Sharing turned on for both (owner); install links in the README. Development installs removed (Jira 3a2baca9, Bitbucket abbc487d); `forge install list` shows production only. Next: pair the production installs and turn on Tools for the production Jira app.
- 2026-12-15, production 2.0.0, MCP from Kiro: `mcp-remote` 0.18.3 still failed with -32020 "Protocol or method header mismatch". Added `tools/cdm-mcp-bridge.mjs` (stdio bridge that forwards JSON-RPC without the extra header, reusing and refreshing the mcp-remote tokens). Kiro connected with the three production tools (no `_development` suffix); all three prompts (get-context-half-life MSD-23, explain-context-expiry by repository and PR, list-expiring-context MSD 48 h) answered correctly (owner).
