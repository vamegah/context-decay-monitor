#!/usr/bin/env node
/**
 * Local stdio MCP bridge for Context Decay Monitor (Kiro -> Atlassian MCP server).
 *
 * Why: `mcp-remote` 0.18.x sends a request header that the Atlassian MCP server answers with
 * HTTP 400, JSON-RPC -32020 "Protocol or method header mismatch" (seen 2026-12-14 and
 * 2026-12-15). The same requests without that header work. This bridge forwards Kiro's
 * JSON-RPC messages as plain Streamable HTTP POSTs with only the headers the server accepts.
 *
 * Sign-in: it reuses the OAuth tokens that `mcp-remote` saved for this server
 * (~/.mcp-auth/mcp-remote-v1/<hash>_tokens.json). When the access token expires it refreshes it
 * with the refresh token and writes the new tokens back to the same file (Atlassian rotates
 * refresh tokens, so the old one stops working). If there are no tokens, run
 * `npx -y mcp-remote <endpoint>` once and sign in; it saves them even though it cannot connect.
 *
 * Nothing is logged to stdout except MCP messages. Diagnostics go to stderr, never tokens.
 */
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const ENDPOINT = process.env.CDM_MCP_ENDPOINT || 'https://mcp.atlassian.com/forge/b6444f23-bf83-4a92-b2d3-229a8ab8f0e9';
const TOKEN_URL = 'https://auth.atlassian.com/oauth/token';
const PROTOCOL_VERSION = '2025-03-26';

// mcp-remote stores files under an MD5 hash of the server URL.
const hash = createHash('md5').update(ENDPOINT).digest('hex');
const store = join(homedir(), '.mcp-auth', 'mcp-remote-v1');
const tokensPath = join(store, `${hash}_tokens.json`);
const clientPath = join(store, `${hash}_client_info.json`);

const log = (...args) => process.stderr.write(`[cdm-mcp-bridge] ${args.join(' ')}\n`);

function readTokens() {
  const tokens = JSON.parse(readFileSync(tokensPath, 'utf8'));
  // mcp-remote does not store an absolute expiry; use the file time plus expires_in.
  const savedAt = statSync(tokensPath).mtimeMs;
  return { ...tokens, expiresAt: savedAt + (Number(tokens.expires_in) || 3600) * 1000 };
}

let tokens = null;
try {
  tokens = readTokens();
} catch {
  log(`No saved sign-in at ${tokensPath}. Run: npx -y mcp-remote ${ENDPOINT}   and sign in once.`);
  process.exit(1);
}

let refreshing = null;
/** Exchange the refresh token for new tokens and save them where mcp-remote keeps them. */
async function refresh() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const { client_id: clientId } = JSON.parse(readFileSync(clientPath, 'utf8'));
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token })
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`token refresh failed (${response.status}): ${text.slice(0, 200)}`);
    const next = JSON.parse(text);
    const saved = { ...JSON.parse(readFileSync(tokensPath, 'utf8')), ...next, refresh_token: next.refresh_token || tokens.refresh_token };
    writeFileSync(tokensPath, JSON.stringify(saved, null, 2));
    tokens = readTokens();
    log('access token refreshed');
  })().finally(() => { refreshing = null; });
  return refreshing;
}

/** Read a JSON or text/event-stream response into a list of JSON-RPC messages. */
async function messagesOf(response) {
  const text = await response.text();
  // A notification is answered 202 with a plain "Accepted" body: nothing to pass on.
  if (response.status === 202 || !text.trim()) return [];
  if ((response.headers.get('content-type') || '').includes('text/event-stream')) {
    return text.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).filter(Boolean).map((data) => JSON.parse(data));
  }
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/** POST one JSON-RPC message; refresh and retry once on 401. */
async function forward(message, retried = false) {
  if (!retried && Date.now() > tokens.expiresAt - 60000) await refresh();
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION
    },
    body: JSON.stringify(message)
  });
  if (response.status === 401 && !retried) {
    await refresh();
    return forward(message, true);
  }
  if (!response.ok && response.status !== 202) {
    const body = await response.text();
    log(`server answered ${response.status} for ${message.method || 'response'}: ${body.slice(0, 200)}`);
    // Answer requests with a JSON-RPC error so the client does not wait forever.
    if (message.id !== undefined) {
      let error = { code: -32603, message: `MCP server answered ${response.status}` };
      try { error = JSON.parse(body).error || error; } catch { /* keep the generic error */ }
      return [{ jsonrpc: '2.0', id: message.id, error }];
    }
    return [];
  }
  return messagesOf(response);
}

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const input = createInterface({ input: process.stdin });
input.on('line', async (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    log('ignored a line that is not JSON');
    return;
  }
  // The server speaks protocol 2025-03-26; ask for it so both sides agree.
  if (message.method === 'initialize' && message.params) message.params.protocolVersion = PROTOCOL_VERSION;
  try {
    for (const reply of await forward(message)) write(reply);
  } catch (error) {
    log(`request failed: ${error.message}`);
    if (message.id !== undefined) write({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: error.message } });
  }
});
input.on('close', () => process.exit(0));
log(`ready for ${ENDPOINT}`);
