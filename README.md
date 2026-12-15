# Context Decay Monitor

Every release-readiness tool asks "is this pull request ready right now?". Context Decay Monitor asks **how fast the context that made it safe expires**. A pull request can be green on Monday and stale by Wednesday because something under it changed: a spec was edited, the target branch moved, dependencies changed, an approver left, an incident was opened.

Every approved pull request gets a **Context Half-Life**, in hours. From the last approval, its freshness halves every half-life. Signs of a fast-moving context shorten the half-life, and events that undermine the approval end it at once. When the context expires, the app posts a **Jira comment** and a **Bitbucket PR note**, for example:

> This approval was based on spec "Payments API" version 7, which was updated 4 hours ago (now version 8). Re-validate before merge.

## Two apps, one product

Forge cannot install one app on both a Bitbucket workspace and a Jira site ("Workspace scopes can not be used with site scopes"), so Context Decay Monitor is two Forge apps that talk to each other:

| App | Installed on | What it does |
| --- | --- | --- |
| **Context Decay for Bitbucket** (`bitbucket/`) | Your Bitbucket workspace | Watches pull request, reviewer, push and build events. Sends each pull request's evidence to the Jira app: approvals, commits, CI, target-branch commits, dependency files touched, approver workspace membership. Shows the half-life on a **PR card**. Posts the **PR note** when asked. |
| **Context Decay for Jira** (`jira/`) | Your Jira site, Confluence optional | Computes the half-life and stores it. Adds the Jira and Confluence evidence: linked specs and their versions, blockers, incidents, postmortems, account status. Shows the **issue panel** and posts the **Jira comment**. Provides the **Rovo agent** ("Why did this PR's context expire?") and the **MCP tools** for IDE agents. |

The apps exchange signed messages (HMAC-SHA256 with a shared secret, refused after 5 minutes) through each other's Forge web trigger. Each app may call exactly one outside host: the other app's web trigger.

## Set up

1. **Install both apps:** the Jira app on your site, with Confluence linked for specs and postmortems, and the Bitbucket app on your workspace. [Installation links: added after the production deployment.]
2. **Pair them.**
   1. In Jira, open **Settings > Apps > Context Decay settings** (Jira admins only). Copy **this app's address**, then choose **Create pairing secret** and copy the secret. It is shown once.
   2. In Bitbucket, open **Workspace settings > Context Decay** (workspace admins only). Paste the Jira address and the secret, then **Save**. Copy this page's address.
   3. Back in Jira, paste the Bitbucket address and **Save**. **Test connection** should answer "the apps are paired".
3. **Link pull requests to Jira.** Put the issue key in the PR title, its branch name or a commit message, for example `PAY-12-retry-payments`. Link specs from the Jira issue (a Confluence page link) or from the PR description.
4. **Approve a pull request.** The half-life starts at the last approval and appears on the issue panel, the PR card, and in Rovo.

## How the half-life works

- **The go decision.** The moment of the last current approval. Before any approval, the status is "not approved yet".
- **Decay:** `freshness = 0.5 ^ (hours since approval / half-life)`. Fresh above 75 %, decaying below, **expired at 50 %**, which is one half-life.
- **The half-life** starts at the base value: 72 hours, which Jira admins can change from 6 to 720. It is shortened by these factors, and each one shows how many hours it took off:

  | Factor | Effect |
  | --- | --- |
  | Target branch moving fast since the approval: at least 10 commits a day, or at least 3 | × 0.5, or × 0.75 |
  | A linked spec edited 3 or more times in the week before the approval | × 0.75 |
  | An incident in the related Jira projects in the week before the approval | × 0.75 |
  | Only one approver | × 0.85 |

  The half-life never goes below 6 hours.
- **Events that end the context at once**, each with its own sentence and evidence link:

  | Event | Source |
  | --- | --- |
  | A commit on the PR after the approval | Bitbucket |
  | A reviewer requested changes after the approval | Bitbucket |
  | A linked spec edited after the approval: the version at approval against the version now, with a link to Confluence's comparison | Confluence |
  | A build on the PR head failed after the approval | Bitbucket |
  | A blocker reopened, or a new blocker added, after the approval | Jira |
  | Dependency files changed on the target branch after the approval, for example `package.json` or `go.mod` | Bitbucket |
  | An approver left the workspace, or their account was deactivated | Bitbucket, Jira |
  | An incident opened, or a postmortem published, after the approval | Jira, Confluence |
- **Coverage, not confidence.** The app lists which signals it could not read, for example "no build status was reported". That is evidence coverage, not a probability.
- **Freshness keeps falling without events.** The Jira app recomputes open pull requests every hour, and the Bitbucket app re-sends them daily.
- **Release candidates.** On an issue in a fix version, the panel shows the release's weakest pull request: the one that expires first.

## Notices

When a context expires for a new reason, the Jira app comments on each linked Jira issue and asks the Bitbucket app to post one PR note, with the same text in both. There is one notice per distinct expiry, at most one per 24 hours per pull request. The Bitbucket app only posts on pull requests it tracks as open, and never posts the same note twice.

## Rovo and MCP

The **Context Decay Agent** in Rovo, and the same tools through the Atlassian MCP server, are read-only:

| Tool | Inputs | Answers |
| --- | --- | --- |
| `get-context-half-life` | `issueKey`, or `repository` (`workspace/repo`) and `prId` | Status, freshness, half-life, hours left, reasons, factors |
| `explain-context-expiry` | Same | The above, plus the evidence timeline: "Why did this PR's context expire?" |
| `list-expiring-context` | `projectKey`, optional `withinHours` (default 24) | The project's pull requests that expired or expire soon |

## Security

- **What people see follows their Jira permissions.** Records are app storage, written in the background. The panel, Rovo and MCP check the caller's Jira access first, as the caller, and show a pull request only if the caller can see a Jira issue linked to it. Otherwise the answer is "not found", the same as for a pull request that doesn't exist.
- **Background work runs as the app.** Events and scheduled jobs have no user. Their results are stored, never returned directly.
- **Admin pages check admins.** The Jira settings check the ADMINISTER permission as the caller. The Bitbucket settings check that the caller has the workspace "owner" permission.
- **The writes are narrow.** The only writes are the Jira comment and the PR comment. Contract tests fail if the code gains another write.
- **Messages between the apps are signed.** Anything unsigned, tampered with, older than 5 minutes, oversized or of an unexpected type is refused. The secret is kept in Forge's encrypted secret storage and never sent to a browser.
- **Outbound connections are limited to the partner.** Each manifest allows one outside host, the partner app's web trigger. The URLs pasted on the settings pages are checked against that host.
- **Untrusted text.** Commit messages, PR titles and descriptions never leave the Bitbucket app: only issue keys, Confluence links, hashes and dates do. Text from Jira, Confluence and Bitbucket is screened before the agent reads it, and sentences that look like instructions to an AI are hidden. The Bitbucket note is Markdown-escaped.
- **Personal data.** Only Atlassian account ids are stored, never names or emails. Records of closed pull requests expire after 30 days.

### Scopes

| App | Scope | Why |
| --- | --- | --- |
| Jira | `read:jira-work` | Linked issues, blockers and their history, remote links (specs), incident search |
| Jira | `write:jira-work` | The expiry comment |
| Jira | `read:jira-user` | Whether an approver's account is active |
| Jira | `read:page:confluence` | A spec page's current version and version history |
| Jira | `read:confluence-content.all`, `search:confluence` | The postmortem search (CQL) |
| Jira | `storage:app` | Pull request records, settings, the pairing secret |
| Bitbucket | `read:pullrequest:bitbucket` | Pull requests, their commits, reviewers and build statuses |
| Bitbucket | `write:pullrequest:bitbucket` | The expiry note |
| Bitbucket | `read:repository:bitbucket` | Target-branch commits and the files each changed |
| Bitbucket | `read:workspace:bitbucket` | Approver membership; the settings page's admin check |
| Bitbucket | `storage:app` | Open pull requests, the last state for the PR card, settings, the pairing secret |

## Development

Each app is its own Forge project. Run commands inside `jira/` or `bitbucket/`.

```powershell
npm ci
npm test               # all tests
npm run test:coverage  # with the coverage floor (lines 90, branches 75, functions 85)
npm run lint           # ESLint
forge lint             # Forge manifest checks
forge deploy --non-interactive -e development
```

CI (`.github/workflows/ci.yml`) runs tests, coverage, lint and the dependency audit for both apps on every pull request. `TASKS.md` holds the plan, the decisions and the live test results.

## Privacy and terms

- [Privacy policy](PRIVACY.md)
- [Terms of service](TERMS.md)
- [Data handling](docs/data-handling.md): what each app reads, sends, writes and stores, and for how long

## Licence

MIT. See [LICENSE](LICENSE).
