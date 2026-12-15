# Privacy policy

Last updated: 2026-12-15

This policy covers the two Forge apps of **Context Decay Monitor**: **Context Decay for Jira** and **Context Decay for Bitbucket** ("the apps"), published by Victor Amega, an individual developer ("I").

## Summary

The apps run entirely on Atlassian's Forge platform. The Bitbucket app reads your pull request activity, and the Jira app reads the linked Jira issues and Confluence pages. Together they work out how fresh each approval still is. When an approval's context expires, they post one Jira comment and one pull request comment. The two apps pass data to each other through Atlassian's Forge platform, in signed messages. They store records in Forge storage that Atlassian hosts for your installations. No data is sent outside Atlassian, and I cannot see or access your data.

## What the apps process

- **Read from Bitbucket:**
  - pull request identity, state, branches and links
  - reviewers and their approvals
  - commit hashes and dates
  - build statuses
  - target-branch commits and the names of dependency files they changed
  - whether each approver is still a workspace member

  Pull request titles, descriptions and commit messages are scanned for Jira issue keys and Confluence links. Only those keys and links leave the Bitbucket app.
- **Read from Jira and Confluence:**
  - the linked issues' status, links, fix versions and history
  - incident issues in the related projects
  - whether an approver's account is active
  - linked spec pages' titles and version history
  - pages labelled as postmortems
- **Passed between the two apps:** the pull request evidence above, the computed half-life with its reasons, and the text of the expiry note. Messages go through each app's Forge web trigger on Atlassian's platform, and each is signed with a secret that only your two installations share.
- **Written:** when a pull request's context expires for a new reason, one comment on each linked Jira issue and one comment on the pull request. That is at most one notice per pull request per 24 hours.
- **Stored in Forge storage:**
  - one record per pull request
  - indexes
  - settings
  - the pairing secret, in Forge's encrypted secret storage

The apps store Atlassian account ids only: no names, email addresses or other profile data.

Rovo and MCP conversations are handled by Atlassian Rovo and your MCP client under their own terms. The Jira app receives only the values passed to its actions, and shows a pull request only to people who can see a Jira issue linked to it.

## Where it is stored and for how long

- Records of open pull requests are kept while the pull request is open, and deleted 30 days after it is merged or declined.
- Settings, indexes, the pairing secret and the Bitbucket app's small per-pull-request state are kept until the app is uninstalled.
- Comments stay in Jira and Bitbucket until someone deletes them. Uninstalling the apps does not remove them.
- Forge logs, which Atlassian keeps for a limited time, contain event and action names, pull request ids, counts and error messages. As the developer I can read these logs for troubleshooting.
- When an app is uninstalled, Atlassian deletes its Forge storage under Atlassian's data retention policy.

Full details are in [docs/data-handling.md](docs/data-handling.md).

## Sharing

I do not sell, rent or share your data. The apps use no analytics, advertising or tracking. The only network connection outside the products is each app's connection to the other app's web trigger, which is on Atlassian's Forge platform.

## Your rights

Your site and workspace administrators control the data. Comments can be exported and deleted in Jira and Bitbucket. Records of closed pull requests expire after 30 days, and other stored data is removed by uninstalling the apps. I have no access to your sites' data, so requests to access or erase personal data should go to your site or workspace administrator.

## Changes

I will update this page when the apps' data handling changes, and change the date at the top.

## Contact

Open an issue at https://github.com/vamegah/context-decay-monitor/issues.
