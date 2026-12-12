/**
 * Bitbucket pull request card "Context Half-Life" (UI Kit): how fresh the approval on this pull
 * request still is, and why its context expired. The numbers come from the Jira app, which
 * computes them; this card shows the last state it received.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Link, List, ListItem, Lozenge, ProgressBar, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

const STATUS = {
  fresh: { appearance: 'success', label: 'Fresh' },
  decaying: { appearance: 'moved', label: 'Decaying' },
  expired: { appearance: 'removed', label: 'Context expired' },
  'no-go': { appearance: 'default', label: 'Not approved yet' },
  closed: { appearance: 'default', label: 'Closed' }
};

function hours(value) {
  if (value === null || value === undefined) return 'unknown';
  return value < 48 ? `${Math.round(value)} hours` : `${Math.round((value / 24) * 10) / 10} days`;
}

function App() {
  const [data, setData] = useState(null);
  useEffect(() => {
    invoke('getCardState').then(setData).catch(() => setData({ error: 'The context half-life could not be loaded.' }));
  }, []);

  if (!data) return <Spinner label="Loading context half-life" />;
  if (data.error) return <SectionMessage appearance="warning"><Text>{data.error}</Text></SectionMessage>;
  if (!data.available) return <Text>{data.message}</Text>;
  if (!data.paired) return <Text>Context Decay is not paired with Jira yet. A workspace admin can pair it under Workspace settings, Context Decay.</Text>;
  if (!data.state) return <Text>No half-life yet. It appears after the next update of this pull request, once a reviewer approves.</Text>;

  const state = data.state;
  const status = STATUS[state.status] || { appearance: 'default', label: 'Not calculated' };
  return (
    <Stack space="space.100">
      <Lozenge appearance={status.appearance} isBold>{status.label}</Lozenge>
      <Text>{state.summary}</Text>
      {state.freshness !== null && state.freshness !== undefined ? (
        <Stack space="space.050">
          <ProgressBar value={Math.max(0, Math.min(1, state.freshness))} appearance={state.status === 'expired' ? 'default' : 'success'} ariaLabel="Freshness of the approval" />
          <Text>{`Half-life ${hours(state.halfLifeHours)} · ${state.status === 'expired' ? 'expired' : `${hours(state.hoursLeft)} left`}`}</Text>
        </Stack>
      ) : null}
      {(state.reasons || []).length ? (
        <List type="unordered">
          {state.reasons.map((reason, index) => (
            <ListItem key={`${reason.code}-${index}`}><Text>{reason.text} {reason.url ? <Link href={reason.url} openNewTab>Evidence</Link> : null}</Text></ListItem>
          ))}
        </List>
      ) : null}
      {(state.issueKeys || []).length ? <Text>{`Jira: ${state.issueKeys.join(', ')}`}</Text> : null}
      {state.calculatedAt ? <Text>{`Calculated ${new Date(state.calculatedAt).toUTCString()}.`}</Text> : null}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
