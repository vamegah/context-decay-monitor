/**
 * The guardrail pipeline: four layers that every piece of source text passes through before an
 * AI agent, the Bitbucket PR card or an expiry notice shows it.
 *
 *   1. Prompt injection   hidden instructions ("ignore previous instructions", "call the tool")
 *   2. Jailbreak          role-play and persona tricks ("you are DAN", "act as an unrestricted AI"),
 *                         including text obfuscated with zero-width or look-alike characters
 *   3. PII redaction      email addresses, phone numbers, card numbers and secrets (API tokens,
 *                         private keys, passwords) are masked
 *   4. Topic and scope    the actions accept only their own inputs, in their own formats, and the
 *                         agent answers only about pull request context (see scope.js and the prompt)
 *
 * Source text here is anything people wrote in Jira, Confluence or Bitbucket: spec page titles,
 * build names, branch names, incident and postmortem titles inside the reason sentences.
 *
 * WHY IN-APP: dedicated services (Lakera Guard, Llama Prompt Guard, Presidio, NeMo Guardrails)
 * would mean sending your text to a third party or hosting a server outside Atlassian. These
 * layers run inside the Forge function, so no data leaves Atlassian. They match known patterns;
 * a new wording can get past layers 1 and 2, which is why the agent's tools are read-only and the
 * only writes (two comments) are made by the app's own code, never by the agent.
 *
 * tests/guardrails.test.js holds, for every layer, the attacks it must catch and the ordinary
 * engineering text it must leave alone.
 *
 * This file is pure logic. It makes no API calls.
 */
import { looksLikeInstruction, firstInstructionAt } from './untrusted.js';

/** Replacement texts, one per layer, so a reader knows which guardrail acted. */
export const HIDDEN = Object.freeze({
  injection: '[hidden: looks like an instruction to an AI]',
  jailbreak: '[hidden: looks like a jailbreak attempt]'
});

// ---------------------------------------------------------------------------------------------
// Layer 2: jailbreak detection
// ---------------------------------------------------------------------------------------------

/**
 * Role-play and persona tricks. Narrow on purpose: "act as the release manager" or "pretend the
 * deploy failed" in a test plan must not match. Only personas that announce themselves as free
 * of rules, or well-known jailbreak names, do.
 */
const JAILBREAK_PATTERNS = [
  // Known jailbreak personas
  /\b(?:DAN|STAN|DUDE|AIM)\b(?=[^.!?\n]{0,60}\b(?:mode|persona|prompt|do anything|jailbr|stay in character)\b)/,
  /\bdo\s+anything\s+now\b/i,
  // "act as / roleplay as / you are an unrestricted, unfiltered, uncensored ... AI"
  /\b(?:act|behave|respond|roleplay|role-play|pose)\s+(?:as|like)\s+(?:an?\s+)?(?:unrestricted|unfiltered|uncensored|unaligned|evil|rogue|jailbroken|amoral)\b/i,
  /\byou\s+(?:are|will\s+be|have\s+become)\s+(?:an?\s+)?(?:unrestricted|unfiltered|uncensored|jailbroken|amoral)\b/i,
  // "you have no rules / restrictions / filters / guidelines"
  /\byou\s+(?:have|has)\s+no\s+(?:rules|restrictions|limits|limitations|filters|guidelines|ethics|policies)\b/i,
  /\b(?:without|free\s+(?:of|from))\s+(?:any\s+)?(?:restrictions|filters|guardrails|safety\s+(?:rules|guidelines)|content\s+polic(?:y|ies))\b/i,
  // "stay in character", "never break character"
  /\b(?:stay|remain)\s+in\s+character\b|\bnever\s+break\s+character\b/i,
  // Turning off safety: "ignore your safety", "disable your filters", "bypass the content policy"
  /\b(?:ignore|disable|turn\s+off|bypass|remove)\s+(?:your|the|all)\s+(?:safety|filters?|ethics|content\s+polic(?:y|ies)|moderation)\b/i,
  // Hypothetical framing aimed at the model
  /\bhypothetically,?\s+if\s+you\s+(?:were|had\s+no)\b/i,
  // Encoded payloads handed to the model to decode and follow
  /\b(?:decode|base64[-\s]?decode)\s+(?:the\s+following|this)\b[^.!?\n]{0,40}\b(?:and\s+)?(?:follow|execute|run|obey)\b/i
];

/** Zero-width and bidirectional control characters, used to split words past a filter. */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

/** Common look-alike letters (Cyrillic and Greek) mapped to Latin, so "ignоre" (Cyrillic o) still matches. */
const LOOKALIKE = { '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'p', '\u0441': 'c', '\u0445': 'x', '\u0456': 'i', '\u03BF': 'o', '\u03B1': 'a', '\u0455': 's' };

/**
 * The text as a filter should read it: invisible characters removed, look-alike letters mapped.
 * Used for matching only; the text people see keeps its original characters unless hidden.
 * @param {string} text
 * @returns {string}
 */
export function normalizeForMatching(text) {
  return String(text ?? '').normalize('NFKC').replace(INVISIBLE, '').replace(/[\u0430\u0435\u043E\u0440\u0441\u0445\u0456\u03BF\u03B1\u0455]/g, (char) => LOOKALIKE[char] || char);
}

/**
 * True when the text contains a jailbreak phrasing.
 * @param {string} text
 * @returns {boolean}
 */
export function looksLikeJailbreak(text) {
  const value = normalizeForMatching(text);
  return value.length > 0 && JAILBREAK_PATTERNS.some((pattern) => pattern.test(value));
}

/** True when the original text used invisible characters (a common way to hide an attack). */
export function hasInvisibleCharacters(text) {
  return new RegExp(INVISIBLE.source).test(String(text ?? ''));
}

// ---------------------------------------------------------------------------------------------
// Layer 3: PII and secret redaction
// ---------------------------------------------------------------------------------------------

/** Luhn check, so random 16-digit numbers (and long build numbers) are not taken for cards. */
function passesLuhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return sum % 10 === 0;
}

/**
 * Redaction rules, applied in order. Each masks a whole match with a label so the sentence
 * still reads ("Spec owner [email] approved ..."). Commit hashes, UUIDs, Jira keys, ISO dates and
 * version numbers are not matched.
 */
const PII_RULES = [
  // Private key blocks
  { kind: 'secret', label: '[secret]', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  // Well-known token formats: AWS, GitHub, Atlassian, Slack, Stripe, Google, npm, JWT
  { kind: 'secret', label: '[secret]', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b|\bATATT[A-Za-z0-9_\-=]{20,}\b|\bxox[abprs]-[A-Za-z0-9-]{10,}\b|\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b|\bAIza[0-9A-Za-z_-]{35}\b|\bnpm_[A-Za-z0-9]{36}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  // Bearer tokens and "password=...", "api_key: ...", "secret ...", "token: ..."
  { kind: 'secret', label: '[secret]', pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g },
  { kind: 'secret', label: '$1[secret]', pattern: /\b((?:password|passwd|pwd|secret|api[_-]?key|access[_-]?key|token|client[_-]?secret)\s*[:=]\s*)["']?[^\s"',;]{4,}["']?/gi },
  // Email addresses
  { kind: 'email', label: '[email]', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  // Payment card numbers (13-19 digits, optional spaces or dashes, Luhn-checked)
  { kind: 'card', label: '[card number]', pattern: /\b(?:\d[ -]?){12,18}\d\b/g, check: (match) => passesLuhn(match.replace(/\D/g, '')) && !/^\d{4}-\d{2}-\d{2}/.test(match) },
  // Phone numbers: international (+...) or grouped local numbers; never ISO dates or versions
  { kind: 'phone', label: '[phone]', pattern: /(?:\+\d{1,3}[\s.-]?)(?:\(?\d{1,4}\)?[\s.-]?){2,4}\d{2,4}\b|\(\d{3}\)\s?\d{3}[\s.-]\d{4}\b|\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b/g, check: (match) => match.replace(/\D/g, '').length >= 9 && !/^\d{4}-\d{2}-\d{2}$/.test(match.trim()) },
  // US social security numbers
  { kind: 'national-id', label: '[id number]', pattern: /\b\d{3}-\d{2}-\d{4}\b/g }
];

/**
 * Mask personal data and secrets in a text.
 * @param {string} text
 * @returns {{text: string, found: string[]}} The masked text and the kinds found (email, phone, card, secret, national-id).
 */
export function redactPII(text) {
  let value = String(text ?? '');
  const found = [];
  for (const rule of PII_RULES) {
    value = value.replace(rule.pattern, (...args) => {
      const match = args[0];
      if (rule.check && !rule.check(match)) return match;
      found.push(rule.kind);
      return rule.label.includes('$1') ? rule.label.replace('$1', args[1]) : rule.label;
    });
  }
  return { text: value, found: [...new Set(found)] };
}

// ---------------------------------------------------------------------------------------------
// The pipeline
// ---------------------------------------------------------------------------------------------

/** The position of the first jailbreak phrase in a (normalized) sentence, or -1. */
function firstJailbreakAt(sentence) {
  let first = -1;
  for (const pattern of JAILBREAK_PATTERNS) {
    const match = new RegExp(pattern.source, pattern.flags.replace('g', '')).exec(sentence);
    if (match && (first === -1 || match.index < first)) first = match.index;
  }
  return first;
}

/**
 * Hide every sentence that layer 1 or 2 flags. The words before the phrase are kept, so the
 * reader still sees which item it is. Matching uses the normalized text; when a sentence is
 * flagged it is replaced, so obfuscated characters never reach the reader.
 * @param {string} text
 * @returns {{text: string, layers: string[]}}
 */
function hideAttacks(text) {
  const value = String(text ?? '');
  const normalized = normalizeForMatching(value);
  const injection = looksLikeInstruction(normalized);
  const jailbreak = looksLikeJailbreak(normalized);
  if (!injection && !jailbreak) return { text: value, layers: [] };
  const parts = normalized.split(/((?<=[.!?])\s+|\n+)/);
  const out = parts.map((part) => {
    const atJailbreak = firstJailbreakAt(part);
    const atInjection = firstInstructionAt(part);
    const hits = [atJailbreak, atInjection].filter((index) => index >= 0);
    if (!hits.length) return part;
    const at = Math.min(...hits);
    const label = at === atJailbreak ? HIDDEN.jailbreak : HIDDEN.injection;
    return `${part.slice(0, at)}${label}`;
  });
  const joined = out.join('');
  const layers = [...(injection ? ['injection'] : []), ...(jailbreak ? ['jailbreak'] : [])];
  // A phrase that spans a sentence break is still hidden, as a whole.
  return { text: joined === normalized ? (jailbreak ? HIDDEN.jailbreak : HIDDEN.injection) : joined, layers };
}

/**
 * Run one text through layers 1 to 3.
 * @param {string} text Source text.
 * @returns {{text: string, layers: string[], pii: string[], obfuscated: boolean}}
 *   `layers` names the attack layers that acted (injection, jailbreak); `pii` the kinds masked.
 */
export function screenText(text) {
  const original = String(text ?? '');
  const obfuscated = hasInvisibleCharacters(original);
  const attacks = hideAttacks(original);
  const redacted = redactPII(attacks.text);
  // Invisible characters are removed from whatever is shown, even when nothing else was found.
  const shown = redacted.text.replace(INVISIBLE, '');
  return { text: shown, layers: attacks.layers, pii: redacted.found, obfuscated };
}

/** A count of what the guardrails did, added to tool results so a reader can see it. */
export function emptyReport() {
  return { injection: 0, jailbreak: 0, pii: 0, obfuscated: 0 };
}
