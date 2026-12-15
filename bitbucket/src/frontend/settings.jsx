/**
 * Bitbucket workspace settings page "Context Decay" (UI Kit): pair with the Jira app.
 * Workspace admins only (checked by the resolver, handlers/ui.js).
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Code, Heading, Inline, Label, SectionMessage, Spinner, Stack, Text, Textfield } from '@forge/react';
import { invoke } from '@forge/bridge';

function App() {
  const [settings, setSettings] = useState(null);
  const [jiraUrl, setJiraUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [message, setMessage] = useState(null);

  const load = async () => {
    const result = await invoke('getSettings');
    if (result.error) {
      setMessage({ appearance: 'error', text: result.error });
      setSettings({});
      return;
    }
    setSettings(result);
    setJiraUrl(result.jiraUrl);
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    const result = await invoke('saveSettings', { jiraUrl, secret });
    if (result.error) return setMessage({ appearance: 'error', text: result.error });
    setSettings(result);
    setSecret('');
    setMessage({ appearance: 'success', text: 'Saved.' });
  };
  const test = async () => {
    const result = await invoke('testConnection');
    setMessage({ appearance: result.ok ? 'success' : 'error', text: result.message || result.error });
  };

  if (!settings) return <Spinner label="Loading settings" />;
  return (
    <Stack space="space.200">
      <Heading size="medium">Context Decay</Heading>
      <Text>Context Decay for Bitbucket sends pull request evidence to Context Decay for Jira, which computes each approval's half-life and asks this app to post a note when it expires.</Text>
      {message ? <SectionMessage appearance={message.appearance}><Text>{message.text}</Text></SectionMessage> : null}

      <Heading size="small">1. This app's address</Heading>
      <Text>Paste this URL on the Jira admin page "Context Decay settings".</Text>
      {settings.bitbucketUrl ? <Code>{settings.bitbucketUrl}</Code> : null}

      <Heading size="small">2. The Jira app's address and the pairing secret</Heading>
      <Label labelFor="jira-url">Jira app URL (from the Jira admin page)</Label>
      <Textfield id="jira-url" value={jiraUrl} onChange={(event) => setJiraUrl(event.target.value)} />
      <Label labelFor="secret">Pairing secret (from the Jira admin page){settings.paired ? ' - a secret is stored; leave empty to keep it' : ''}</Label>
      <Textfield id="secret" type="password" value={secret} onChange={(event) => setSecret(event.target.value)} />
      <Inline space="space.100">
        <Button appearance="primary" onClick={save}>Save</Button>
        <Button onClick={test}>Test connection</Button>
      </Inline>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
