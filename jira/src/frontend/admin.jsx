/**
 * Jira admin page "Context Decay settings" (UI Kit): pair with the Bitbucket app and set the
 * base half-life. Every action goes through the resolver (handlers/admin.js), which checks that
 * the caller is a Jira administrator.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Code,
  Heading,
  Inline,
  Label,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield
} from '@forge/react';
import { invoke } from '@forge/bridge';

function App() {
  const [settings, setSettings] = useState(null);
  const [bitbucketUrl, setBitbucketUrl] = useState('');
  const [halfLife, setHalfLife] = useState('');
  const [secret, setSecret] = useState(null);
  const [message, setMessage] = useState(null);

  /** Load (or reload) the settings. */
  const load = async () => {
    const result = await invoke('getSettings');
    if (result.error) {
      setMessage({ appearance: 'error', text: result.error });
      setSettings({});
      return;
    }
    setSettings(result);
    setBitbucketUrl(result.bitbucketUrl);
    setHalfLife(String(result.baseHalfLifeHours));
  };
  useEffect(() => { load(); }, []);

  const createSecret = async () => {
    const result = await invoke('createSecret');
    if (result.error) return setMessage({ appearance: 'error', text: result.error });
    setSecret(result.secret);
    setMessage({ appearance: 'warning', text: result.note });
    await load();
  };
  const save = async () => {
    const result = await invoke('saveSettings', { bitbucketUrl, baseHalfLifeHours: halfLife });
    if (result.error) return setMessage({ appearance: 'error', text: result.error });
    setSettings(result);
    setMessage({ appearance: 'success', text: 'Settings saved.' });
  };
  const test = async () => {
    const result = await invoke('testConnection');
    setMessage({ appearance: result.ok ? 'success' : 'error', text: result.message || result.error });
  };

  if (!settings) return <Spinner label="Loading settings" />;
  return (
    <Stack space="space.200">
      <Heading size="medium">Context Decay settings</Heading>
      {message ? <SectionMessage appearance={message.appearance}><Text>{message.text}</Text></SectionMessage> : null}

      <Heading size="small">1. This app's address</Heading>
      <Text>Paste this URL into the Bitbucket app (Bitbucket workspace settings, Context Decay).</Text>
      {settings.jiraUrl ? <Code>{settings.jiraUrl}</Code> : null}

      <Heading size="small">2. Pairing secret</Heading>
      <Text>{settings.paired ? 'A pairing secret is stored. Create a new one only to replace it; then paste it into Bitbucket too.' : 'No pairing secret yet. Create one and paste it into the Bitbucket app.'}</Text>
      {secret ? <Code>{secret}</Code> : null}
      <Inline><Button onClick={createSecret}>{settings.paired ? 'Replace pairing secret' : 'Create pairing secret'}</Button></Inline>

      <Heading size="small">3. The Bitbucket app's address and the half-life</Heading>
      <Label labelFor="bitbucket-url">Bitbucket app URL (shown on its settings page)</Label>
      <Textfield id="bitbucket-url" value={bitbucketUrl} onChange={(event) => setBitbucketUrl(event.target.value)} />
      <Label labelFor="half-life">Base half-life of an approval, in hours ({settings.limits?.min}-{settings.limits?.max})</Label>
      <Textfield id="half-life" type="number" value={halfLife} onChange={(event) => setHalfLife(event.target.value)} />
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
