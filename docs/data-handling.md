# Data handling

What Context Decay Monitor reads, sends, writes and stores, where, for how long, and how to remove it. It describes the two apps as built: **Context Decay for Jira** (`jira/`) and **Context Decay for Bitbucket** (`bitbucket/`).

## Who the apps act as

- **Background work runs as the app.** Bitbucket events, the web triggers and the scheduled jobs have no signed-in user, so their product calls use the app's own identity (`asApp`). Their results are stored, never shown to anyone directly.
- **What people see is checked as that person.** The Jira issue panel, the Rovo agent and the MCP tools check, as the caller, that the caller can see a Jira issue linked to the pull request before they show anything. Otherwise they answer "not found".
- **The admin pages check admins.** The Jira settings page checks the ADMINISTER permission as the caller. The Bitbucket settings page checks that the caller has the workspace "owner" permission.

## What the Bitbucket app reads

| Data | Used for | Leaves the Bitbucket app? |
| --- | --- | --- |
| Pull request identity, state, branches, head commit, link, created and updated times, author account id | The record | Yes, to the Jira app |
| Pull request title, description and commit messages | Finding Jira issue keys and Confluence links in them | **No.** Only the keys and links are sent. |
| Reviewers: account id, approved, review state, time | The go decision; "changes requested" | Yes |
| Commits on the pull request: hash and date | "Commits after approval" | Yes |
| Build statuses: key, name, state, commit, time, link | "CI failed after approval" | Yes |
| Target-branch commits: hash, date, link; the names of dependency files they changed | Target-branch speed; "dependencies changed" | Yes. Only dependency file names, never file contents. |
| Whether each approver is still a workspace member | "Approver unavailable" | Yes, as true or false |
| The caller's workspace permission | The settings page's admin check | No |

## What the Jira app reads

| Data | Used for |
| --- | --- |
| Linked Jira issues: status, links, fix versions, project, resolution, changelog | Blockers reopened or added; release candidates |
| Remote links of those issues | Finding linked Confluence specs |
| Incident issues in the related projects: key, created time | Incident history; new incidents |
| Whether an approver's Atlassian account is active | "Approver unavailable" |
| Confluence spec pages: title, link, current version, version history (numbers and times) | "Spec updated after approval"; spec churn |
| Confluence pages labelled as postmortems that mention a linked issue key or the repository: title, link, created time | New postmortems |

Page bodies are not stored. The issue summary is read to build the record, but it is not kept in it.

## What passes between the two apps

The apps exchange messages through each other's Forge web trigger. A web trigger is an HTTPS address on Atlassian's Forge platform (`<app id>.hello.atlassian-dev.net`), so the data stays on Atlassian's platform. Each message is signed with a secret that only the two installations share (HMAC-SHA256), and it is refused if it is older than 5 minutes. Each app's manifest allows exactly one outbound host: the other app's web trigger.

| Direction | Message | Contents |
| --- | --- | --- |
| Bitbucket to Jira | Pull request snapshot | The "Yes" rows of the Bitbucket table above |
| Jira to Bitbucket | Pull request state | Status, freshness, half-life, hours left, the reason and factor sentences (they can include spec page titles and issue keys), linked issue keys |
| Jira to Bitbucket | Expiry note | The note text (the same as the Jira comment) |
| Both ways | Ping | Nothing but the message type (the pairing test) |

## What the apps write

| Where | What | When |
| --- | --- | --- |
| Jira | One comment on each linked issue | When a pull request's context expires for a new reason. At most one per 24 hours per pull request. |
| Bitbucket | One comment (note) on the pull request | At the same moment as the Jira comment, once per expiry |

Nothing else in Jira, Confluence or Bitbucket is changed.

## What is stored, and for how long

Both apps use Forge Key-Value Storage, which Atlassian hosts for each installation.

| App | Data | Contents | Kept |
| --- | --- | --- | --- |
| Jira | Pull request record | The latest snapshot, the computed result, linked issue keys, spec titles, links and versions, incident keys and links, postmortem titles and links, the last notice | While the pull request is open; **30 days** after it is merged or declined (a storage TTL) |
| Jira | Indexes | Record keys by Jira issue, the open list, the recompute position | Until uninstall |
| Jira | Settings and the pairing secret | Base half-life, the Bitbucket app address; the secret in Forge's encrypted secret storage | Until uninstall or replaced |
| Bitbucket | Open pull requests | Per repository: pull request id, target branch, head commit | Until the pull request closes |
| Bitbucket | PR card state | The last state message from the Jira app | Until uninstall (one small entry per pull request) |
| Bitbucket | Posted notes | The keys of notes already posted, so none is posted twice (at most 50 per pull request) | Until uninstall |
| Bitbucket | Settings and the pairing secret | The Jira app address; the secret in encrypted secret storage | Until uninstall or replaced |

**Personal data:** only Atlassian account ids (approvers, reviewers, the pull request author). Names, emails and other profile details are not stored. The issue panel and the PR card show account ids as user mentions, which Atlassian renders with the person's current name.

**Logs:** Forge logs, which Atlassian keeps for a limited time, contain event and action names, pull request ids, record keys, counts and error messages. An error message can contain the text of a product error. As the developer I can read these logs for troubleshooting.

**Known limit:** the PR card state and the posted-note keys in the Bitbucket app have no expiry. They are small, contain no names, and are deleted when the app is uninstalled.

## Export and deletion

- **The comments and notes** are normal Jira comments and Bitbucket PR comments. They can be read, exported and deleted in the products. Uninstalling the apps does not remove them.
- **Records** of closed pull requests expire after 30 days. Everything else the apps store is deleted when the app is uninstalled, under Atlassian's data retention policy for Forge storage.
- **Unpairing:** creating a new pairing secret on the Jira settings page stops all messages until the same secret is saved in Bitbucket.
- I have no access to your sites' data, so requests to access or erase personal data should go to your site or workspace administrator.
