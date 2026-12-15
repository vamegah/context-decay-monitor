# Devpost submission draft

Draft text for the Codegeist 2026 submission form. It describes behaviour tested live between 2026-12-11 and 2026-12-15, on the development installs and then production 2.0.0 of both apps, on Jira site one-atlas-bodj and Bitbucket workspace `vamegah` (see `TASKS.md`, section 8). Keep any new claim to something the video shows. Items marked **(show in the video first)** are built and tested offline but not yet seen live. Show them once while recording, or drop them from the text.

- **Project name:** Context Decay Monitor
- **Category:** Apps for Software Teams
- **Bonus prizes entered:** Best Agents, Best app with Atlassian MCP
- **Installation links:** both production links in the README set-up section (the Jira app on Jira and Confluence; the Bitbucket app on the workspace)
- **Repository:** https://github.com/vamegah/context-decay-monitor
- **Demo video:** [public YouTube link]

## Tagline (one line)

Every approval has a half-life: Context Decay Monitor tells you when the context behind a pull request's "go" has expired, and exactly why.

## Inspiration

Release-readiness tools ask "is this ready right now?" and give a score. But an approval is a decision made on Monday about the world as it was on Monday. By Wednesday the spec may have changed, the target branch may have moved, a dependency may have been bumped, an approver may have left, or an incident may have been opened. The approval still shows green.

I wanted confidence that decays the way context does, with a reason for every point it loses.

## What it does

- **Gives every approved pull request a Context Half-Life in hours.** From the last approval, freshness halves every half-life: fresh, then decaying, then expired at one half-life.
- **Shortens the half-life when the context moves fast:**
  - a busy target branch
  - a spec that was still being edited before the approval
  - incidents in the related projects
  - a single approver

  Each factor shows how many hours it took off.
- **Ends the context at once when the approval is undermined:**
  - a commit after the approval
  - a requested change
  - a linked spec edited after the approval
  - a failed build **(show in the video first)**
  - a blocker reopened or added
  - dependency files changed on the target branch
  - an approver who left the workspace
  - a new incident or postmortem

  Each one comes with its own sentence and an evidence link.
- **Says it where people work:**
  - a Context Half-Life card on the Bitbucket pull request
  - a Context Half-Life panel on the Jira issue, including the weakest pull request of each release
  - when the context expires, one Jira comment and one pull request note with the same text, for example: *"This approval was based on spec "Promo API spec" version 2, which was updated less than an hour ago (now version 4). Re-validate before merge."*
- **Answers "Why did this PR's context expire?"** in Rovo, and through the same tools from any MCP client.

## How I built it

- **Two Forge apps, because one is not installable.** A spike app with Jira and Bitbucket in one manifest passed `forge lint` and deployed, but `forge install` refused it: "Workspace scopes can not be used with site scopes". So:
  - **Context Decay for Bitbucket** watches pull request, reviewer, push and build events, and builds each pull request's evidence.
  - **Context Decay for Jira** adds the Jira and Confluence evidence, computes the half-life, and hosts the issue panel, the Rovo agent and the MCP tools.
- **A signed protocol between the apps.** They talk through each other's Forge web trigger with HMAC-SHA256 messages, which are refused after 5 minutes. Each manifest allows exactly one outbound host: the partner app's web trigger.
- **The Forge async events queue.** Triggers only check, store and enqueue. Queue consumers do the evidence reads, with up to 5 minutes per pull request and limited concurrency. Retries are safe because a notice is saved as sent before it is posted, and an older snapshot never replaces a newer one.
- **Permissions follow the person.** Background work runs as the app and is only stored. The issue panel, Rovo and MCP check the caller's own Jira access before they show a pull request. The admin pages check Jira admin and Bitbucket workspace owner.
- **Four guardrail layers, all inside the app:**
  1. prompt injection
  2. jailbreak detection, including zero-width and look-alike characters
  3. PII and secret redaction
  4. topic and scope checks on every action input

  They apply to every agent and MCP result, the PR card, the issue panel and the notices **(show in the video first)**. No text is sent to a third-party guard service.
- **What does not leave Bitbucket.** Commit messages, PR titles and descriptions never leave the Bitbucket app. Only issue keys, Confluence links, hashes and dates do.
- **Tested like a product.** 122 automated tests across the two apps, with a coverage floor, ESLint and manifest contract tests in GitHub Actions on every pull request. The contract tests fail if the code gains a write beyond the two comments, or a second outbound host.

## Challenges I ran into

- **One app cannot hold Bitbucket and Jira.** This only showed at install time, so the design became two apps with a signed protocol.
- **Forge storage keys refuse braces.** Bitbucket UUIDs are `{...}`, and the first live PR card failed with "Field 'key' must match pattern". Keys now drop the braces, and the test fakes refuse invalid keys the way Forge does.
- **Bitbucket's commit list is cursor-paged.** `page=1` answered 400 "Invalid page". The app now follows the `page` token from `next`.
- **Jira stores Confluence links as `viewpage.action?pageId=`.** The spec link was ignored until that form was recognised.
- **Forge passes `(payload, context)` to actions.** The context replaced the test-dependency argument and broke every Rovo call with "deps.visibleIssueKeys is not a function". The actions now take the payload only, and a test calls them the way Forge does.
- **MCP through `mcp-remote`.** Atlassian's MCP server answered the bridge's first request with -32020 "Protocol or method header mismatch". Direct calls with the same token worked: the tool list, and `tools/call` returning the expired PR.
- **A secret scanner flagged my own tests.** GitGuardian caught a fake Bearer token in the guardrail tests. The fakes are now assembled at run time.

## Accomplishments I'm proud of

- The core loop worked live: a spec edited after an approval expired the context with the exact version-by-version sentence from the idea, and the Jira comment and the PR note were posted once each.
- A commit to `main` that touched `package.json` expired an open pull request with "Dependencies changed on main after the approval (1 commit: package.json)".
- The Rovo agent answered all three question types.
- Confidence that is honest: every factor shows its hours, every expiry its evidence, and the signals that could not be read are listed as coverage, never presented as a probability.

## What I learned

- Forge's platform limits shape the architecture. Find them with a spike on day one, not in week two.
- Make the test fakes as strict as the platform. Every bug found live here was something a looser fake had let through.
- A trust boundary between your own two apps deserves the same care as one with a stranger: signatures, replay windows, one allowed host, and type allow-lists.

## What's next

- See the build-failure reason on the card live, since the Bitbucket build-status event did not arrive in the first test.
- Per-repository base half-lives.
- A Teamwork Graph view of which pull requests share an expiring spec.

## Best Agents write-up

The **Context Decay Agent** turns stored, explained evidence into an answer to "Why did this PR's context expire?".

- **Three read-only tools:** `get-context-half-life`, `explain-context-expiry` (with the evidence timeline) and `list-expiring-context` (a project's pull requests that expire within N hours). Tested live in Rovo on 2026-12-14.
- **The agent cannot act.** The tools are `GET`. The only writes, a Jira comment and a PR note, are made by the app's own pipeline when the evidence says the context expired. The agent never makes them.
- **It shows only what the caller may see.** Before returning a pull request, each tool checks as the caller that the caller can see a linked Jira issue. Otherwise it answers "not found", the same as for a pull request that does not exist.
- **Guardrails on the way in and out.** Inputs are checked against each tool's scope before anything is read. Results pass injection, jailbreak and PII screening, and report what each layer did. The prompt refuses off-topic requests.

## Best app with Atlassian MCP write-up

The same three tools are exposed in a `rovo:mcp` module at `https://mcp.atlassian.com/forge/b6444f23-bf83-4a92-b2d3-229a8ab8f0e9`, so an IDE agent can ask, before a merge, whether the approval it is about to rely on is still fresh.

- **Verified from Kiro** on 2026-12-15 through a small stdio bridge (`tools/cdm-mcp-bridge.mjs`): all three tools answered correctly. Before that, direct MCP calls on 2026-12-14: `initialize`, `tools/list` with all three tools, and `tools/call get-context-half-life` for MSD-23, which returned PR #5 `status: expired` with the spec reason. The `mcp-remote` bridge could not connect because the server rejected its first request with -32020 "Protocol or method header mismatch". That is recorded as a client and server protocol issue.
- **Structured results.** Status, freshness, half-life, hours left, reasons with evidence links, factors with hours, coverage, and a `sourceText` note naming the fields that hold other people's text.
- **The caller's permissions apply** through the Atlassian MCP server's sign-in, exactly as in Rovo.
