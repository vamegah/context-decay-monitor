/**
 * Jira issue panel "Context Half-Life" (UI Kit).
 *
 * For each pull request linked to this issue: its status (fresh, decaying, expired), how fresh
 * the approval still is, the half-life and the hours left, and WHY: the events that expired the
 * context and the factors that shortened the half-life, each with a link to its evidence.
 * Below: each fix version (release candidate) of the issue with its weakest pull request.
 *
 * All data comes from the resolver (handlers/panel.js), which reads as the viewer.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Heading,
  Inline,
  Link,
  List,
  ListItem,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  User
} from '@forge/react';
import { invoke } from '@forge/bridge';

/** Lozenge appearance and label for each status. */
const STATUS = {
  fresh: { appearance: 'success', label: 'Fresh' },
  decaying: { appearance: 'moved', label: 'Decaying' },
  expired: { appearance: 'removed', label: 'Context expired' },
  'no-go': { appearance: 'default', label: 'Not approved yet' },
  closed: { appearance: 'default', label: 'Closed' },
  unknown: { appearance: 'default', label: 'Not calculated' }
};

/** "36 hours" or "3.5 days". */
function hours(value) {
  if (value === null || value === undefined) return 'unknown';
  return value < 48 ? `${Math.round(value)} hours` : `${Math.round((value / 24) * 10) / 10} days`;
}

/** One pull request. */
function PullRequest({ view }) {
  const status = STATUS[view.status] || STATUS.unknown;
  const title = `${view.pr.repository} #${view.pr.id}`;
  return (
    <Box padding="space.100" xcss={{ borderColor: 'color.border', borderWidth: 'border.width', borderStyle: 'solid', borderRadius: 'border.radius' }}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={status.appearance} isBold>{status.label}</Lozenge>
          {view.pr.url ? <Link href={view.pr.url} openNewTab>{title}</Link> : <Text>{title}</Text>}
        </Inline>
        <Text>{view.summary}</Text>
        {view.freshness !== null ? (
          <Stack space="space.050">
            <ProgressBar value={Math.max(0, Math.min(1, view.freshness))} appearance={view.status === 'expired' ? 'default' : 'success'} ariaLabel="Freshness of the approval" />
            <Text>{`Freshness ${Math.round(view.freshness * 100)}% · half-life ${hours(view.halfLifeHours)} (base ${hours(view.baseHalfLifeHours)}) · ${view.status === 'expired' ? 'expired' : `${hours(view.hoursLeft)} left`}`}</Text>
          </Stack>
        ) : null}
        {view.reasons.length ? (
          <Stack space="space.050">
            <Heading size="xsmall">Why the context expired</Heading>
            <List type="unordered">
              {view.reasons.map((reason, index) => (
                <ListItem key={`${reason.code}-${index}`}>
                  <Text>{reason.text} {reason.url ? <Link href={reason.url} openNewTab>Evidence</Link> : null}</Text>
                </ListItem>
              ))}
            </List>
          </Stack>
        ) : null}
        {view.factors.length ? (
          <Stack space="space.050">
            <Heading size="xsmall">What shortened the half-life</Heading>
            <List type="unordered">
              {view.factors.map((factor) => (
                <ListItem key={factor.code}><Text>{`${factor.text}${factor.hoursChange ? ` (${factor.hoursChange} hours)` : ''}`}</Text></ListItem>
              ))}
            </List>
          </Stack>
        ) : null}
        {view.approverIds.length ? (
          <Inline space="space.050" alignBlock="center">
            <Text>Approved by</Text>
            {view.approverIds.map((accountId) => <User key={accountId} accountId={accountId} />)}
          </Inline>
        ) : null}
        {view.coverage?.missing?.length ? (
          <Text>{`Partial evidence: ${view.coverage.missing.map((entry) => entry.reason).join(' ')}`}</Text>
        ) : null}
        {view.lastNotice ? <Text>{`Expiry notice posted ${new Date(view.lastNotice.at).toUTCString()}.`}</Text> : null}
      </Stack>
    </Box>
  );
}

/** One release candidate (fix version). */
function Release({ release }) {
  const weakest = release.weakest;
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        <Text>{`Release ${release.name}: ${release.pullRequests} pull request(s), ${release.expired} expired.`}</Text>
        {weakest ? <Lozenge appearance={(STATUS[weakest.status] || STATUS.unknown).appearance}>{(STATUS[weakest.status] || STATUS.unknown).label}</Lozenge> : null}
      </Inline>
      {weakest ? <Text>{`Weakest: ${weakest.pr.repository} #${weakest.pr.id}, ${weakest.status === 'expired' ? 'expired' : `${hours(weakest.hoursLeft)} left`}.`}</Text> : null}
    </Stack>
  );
}

function App() {
  const [data, setData] = useState(null);
  useEffect(() => {
    invoke('getIssueContext').then(setData).catch(() => setData({ error: 'The context half-life could not be loaded. Try again later.', pullRequests: [], releases: [] }));
  }, []);

  if (!data) return <Spinner label="Loading context half-life" />;
  if (data.error) return <SectionMessage appearance="warning"><Text>{data.error}</Text></SectionMessage>;
  if (!data.pullRequests.length) {
    return (
      <Stack space="space.100">
        <Text>No pull request linked to this issue is tracked yet.</Text>
        <Text>Put the issue key in the pull request title, its branch name or a commit message. The half-life starts when a reviewer approves.</Text>
      </Stack>
    );
  }
  return (
    <Stack space="space.200">
      {data.pullRequests.map((view) => <PullRequest key={`${view.pr.repository}#${view.pr.id}`} view={view} />)}
      {data.releases.length ? (
        <Stack space="space.100">
          <Heading size="small">Release candidates</Heading>
          {data.releases.map((release) => <Release key={release.id} release={release} />)}
        </Stack>
      ) : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
