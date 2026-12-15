# Terms of service

Last updated: 2026-12-15

These terms cover the two Forge apps of **Context Decay Monitor**: **Context Decay for Jira** and **Context Decay for Bitbucket** ("the apps"), published by Victor Amega, an individual developer. By installing or using the apps you agree to them.

## What the apps are

The apps estimate how fresh the context behind a pull request's approval still is. They give each approval a half-life in hours, list the events that undermined it, and post a notice in Jira and Bitbucket when it expires.

The half-life is a heuristic signal, not a measurement or a decision. The base value and the factors are set by rules described in the README. Coverage tells you which signals could be read; it is not a probability. A "fresh" status does not mean a pull request is safe to merge, and an "expired" status does not mean it is wrong. You remain responsible for your review, approval and merge decisions.

## Free use and licence

The apps are provided free of charge. Their source code is available under the MIT License; see [LICENSE](LICENSE).

## Your data

Your data stays in your Atlassian sites, your Bitbucket workspace, and the Forge storage that Atlassian hosts for your installations. The two apps exchange data only with each other, through Atlassian's Forge platform. See the [privacy policy](PRIVACY.md).

## Acceptable use

Use the apps in line with [Atlassian's Acceptable Use Policy](https://www.atlassian.com/legal/acceptable-use-policy), including its rules on AI features.

## No warranty

The apps are provided "as is", without warranty of any kind, express or implied, including fitness for a particular purpose. They may change, contain errors or be withdrawn.

## Limitation of liability

To the extent the law allows, I am not liable for any loss or damage arising from use of the apps, including decisions based on a half-life, a notice or an agent's answer.

## Support

Support is best effort. Report problems or ask questions at https://github.com/vamegah/context-decay-monitor/issues.

## Changes and ending

I may update these terms and will change the date at the top. You can stop using the apps at any time by uninstalling them. Uninstalling does not delete comments already posted in Jira or Bitbucket.
