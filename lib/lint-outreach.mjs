// Deterministic, offline outbound linter.
// Scores a cold email or LinkedIn message against the OpenGTM skills.
// No network, no LLM, no runtime dependencies.
//
// The 0-100 score is a heuristic checklist against the skill rules.
// It is not a predicted reply rate.

export const SCORE_NOTE =
  'Heuristic score from the OpenGTM skill checklist. Not a predicted reply rate.';

export const FAIL_SCORE = 70;

const EMAIL_SKILL = 'cold-email-writing';
const LINKEDIN_SKILL = 'linkedin-outreach';

const LINK_SHORTENERS = [
  'bit.ly',
  'bitly.com',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'buff.ly',
  'is.gd',
  'cutt.ly',
  'rebrand.ly',
  'shorturl.at',
  'rb.gy',
  'tiny.cc',
  'lnkd.in',
];

const SPAM_PHRASES = ['act now', 'guarantee', 'guaranteed', 'free'];

const MONEY_EMOJI = /[\u{1F4B0}\u{1F4B5}\u{1F4B4}\u{1F4B6}\u{1F4B7}\u{1F4B8}\u{1F4B2}\u{1F911}\u{1F4B3}]/u;

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;

const TOKEN_RE = /\{\{\s*[^{}]+?\s*\}\}/g;

const ASK_PATTERNS = [
  /\bworth a (?:quick )?(?:look|chat|conversation)\b/i,
  /\bopen to\b/i,
  /\b(?:can|could|may) (?:i|we)\b/i,
  /\b(?:are you|would you be) (?:open|interested|free)\b/i,
  /\binterested in\b/i,
  /\blet me know\b/i,
  /\b(?:book|schedule) (?:a |some )?(?:call|meeting|demo|time|chat)\b/i,
  /\b\d+\s*-?\s*min(?:ute)?s?\b/i,
  /\bquick (?:look|chat|call)\b/i,
  /\breply (?:if|with|yes)\b/i,
];

const HARD_PITCH_PATTERNS = [
  /\bbook (?:a |some )?(?:call|meeting|demo|time)\b/i,
  /\bschedule (?:a |some )?(?:call|meeting|demo)\b/i,
  /\b(?:our|my) (?:platform|product|solution|suite|software)\b/i,
  /\bwalk you through\b/i,
  /\b(?:see a |book a )?demo\b/i,
  /\bpricing\b/i,
  /\bfree trial\b/i,
  /\b\d+\s*-?\s*min(?:ute)?s?\b/i,
  /\bwe (?:are|'re) a leading\b/i,
  /\bhelps companies like yours\b/i,
];

const SEVERITY_WEIGHT = { error: 16, warning: 8, info: 3 };

function finding(ruleId, severity, matchedText, fix, skill) {
  return {
    ruleId,
    rule_id: ruleId,
    severity,
    matchedText: matchedText == null ? '' : String(matchedText),
    matched_text: matchedText == null ? '' : String(matchedText),
    fix,
    skill,
  };
}

export function normalizeApostrophes(text) {
  return String(text).replace(/[\u2018\u2019\u201B\u2032]/g, "'");
}

export function stripUrls(text) {
  return String(text).replace(URL_RE, ' ');
}

export function extractUrls(text) {
  return String(text).match(URL_RE) || [];
}

export function countWords(text) {
  const cleaned = String(text).replace(/[^\S\n]+/g, ' ').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

export function countSubjectWords(subject) {
  const cleaned = String(subject)
    .replace(/[!?.,:;]+/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function hostnameOf(url) {
  try {
    const withProto = /^https?:\/\//i.test(url) ? url : `http://${url}`;
    return new URL(withProto).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function isShortener(url) {
  const host = hostnameOf(url);
  return LINK_SHORTENERS.some((d) => host === d || host.endsWith(`.${d}`));
}

function stripGreeting(body) {
  return String(body).replace(
    /^(?:hi|hello|hey|dear)\b[^,\n]{0,40}[,!]?\s*/i,
    '',
  );
}

function firstContentLine(body) {
  const stripped = stripGreeting(body).trim();
  const line = stripped.split(/\n/)[0] || stripped;
  return line.trim();
}

function collectRegexMatches(text, re) {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const copy = new RegExp(re.source, flags);
  const out = [];
  let m;
  while ((m = copy.exec(text)) !== null) {
    out.push(m[0]);
    if (m[0] === '') copy.lastIndex++;
  }
  return out;
}

function splitSentences(text) {
  return String(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function sentenceIsAsk(sentence) {
  if (/\?/.test(sentence)) return true;
  return ASK_PATTERNS.some((re) => re.test(sentence));
}

export function findAsks(text) {
  return splitSentences(text).filter(sentenceIsAsk);
}

function findAllCaps(text) {
  const withoutUrls = stripUrls(text);
  const withoutTokens = withoutUrls.replace(TOKEN_RE, ' ');
  const words = withoutTokens.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const hits = [];
  for (const word of words) {
    if (!/^[A-Z]+$/.test(word)) continue;
    // Short tokens are treated as acronyms (SOC, SRE, API, HTML).
    if (word.length <= 4) continue;
    hits.push(word);
  }
  // Two or more consecutive shouted words, even if short (e.g. BUY NOW).
  const shouted = withoutTokens.match(/\b[A-Z]{2,}(?:\s+[A-Z]{2,})+\b/g) || [];
  for (const phrase of shouted) hits.push(phrase);
  return [...new Set(hits)];
}

function findSpamPhrases(text) {
  const normalized = normalizeApostrophes(text).toLowerCase();
  const hits = [];
  for (const phrase of SPAM_PHRASES) {
    const re = new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    const m = normalized.match(re);
    if (m) hits.push(m[0]);
  }
  return hits;
}

function scoreFromFindings(findings) {
  let score = 100;
  for (const f of findings) {
    score -= SEVERITY_WEIGHT[f.severity] ?? 5;
  }
  if (score < 0) score = 0;
  if (score > 100) score = 100;
  return score;
}

function lintEmail({ body, subject }) {
  const findings = [];
  const skill = EMAIL_SKILL;
  const bodyText = body;
  const subjectText = subject == null ? '' : String(subject);
  const combined = `${subjectText}\n${bodyText}`;
  const normalizedBody = normalizeApostrophes(bodyText);
  const normalizedCombined = normalizeApostrophes(combined);

  if (!bodyText.trim()) {
    findings.push(finding(
      'email.empty_body',
      'error',
      '',
      'Write a 50-125 word email body: opener about them, 2-4 lines of relevance, and one ask.',
      skill,
    ));
  }

  if (!subjectText.trim()) {
    findings.push(finding(
      'email.missing_subject',
      'error',
      '',
      'Add a 1-4 word subject that signals curiosity or relevance, never hype.',
      skill,
    ));
  } else {
    const n = countSubjectWords(subjectText);
    if (n < 1 || n > 4) {
      findings.push(finding(
        'email.subject_length',
        'warning',
        subjectText,
        `Rewrite the subject to 1-4 words (currently ${n}). Curiosity or relevance, never hype.`,
        skill,
      ));
    }
    const hype = subjectText.match(
      /\b(?:revolutionize|boost|act now|limited time|guarantee[d]?)\b|🚀/i,
    );
    if (hype) {
      findings.push(finding(
        'email.hype_subject',
        'warning',
        hype[0],
        'Rewrite the subject as curiosity or relevance, never hype. The skill marks lines like "Boost Revenue 300% Now!!!" as bad subjects.',
        skill,
      ));
    }
  }

  const words = countWords(bodyText);
  if (bodyText.trim() && (words < 50 || words > 125)) {
    findings.push(finding(
      'email.word_count',
      'warning',
      `${words} words`,
      words < 50
        ? `Add relevant detail until the body is 50-125 words (currently ${words}). Keep it about them, with one proof point and one ask.`
        : `Cut the body to 50-125 words (currently ${words}). If it needs scrolling, it is a blog post, not a cold email.`,
      skill,
    ));
  }

  const asks = findAsks(bodyText);
  if (bodyText.trim() && asks.length === 0) {
    findings.push(finding(
      'email.one_ask',
      'error',
      '',
      'Add exactly one low-friction ask, such as "Worth a quick look?" Two asks (or none) lose the reply.',
      skill,
    ));
  } else if (asks.length > 1) {
    findings.push(finding(
      'email.one_ask',
      'error',
      asks.join(' | '),
      'Keep exactly one ask. Drop the extra CTA so the reader has one easy thing to answer.',
      skill,
    ));
  }

  const hardCta = normalizeApostrophes(bodyText).match(
    /\b(?:book|schedule) (?:a |some )?\d+\s*-?\s*min(?:ute)?s?\b|\bwalk you through (?:our|the) (?:full )?(?:suite|platform|product)\b/i,
  );
  if (hardCta) {
    findings.push(finding(
      'email.high_friction_cta',
      'warning',
      hardCta[0],
      'Swap the calendar demand for a low-friction interest check, such as "Worth a quick look?"',
      skill,
    ));
  }

  const urls = extractUrls(combined);
  if (urls.length > 1) {
    findings.push(finding(
      'email.max_one_link',
      'error',
      urls.join(' '),
      'Send at most one link. Remove the extras so the email stays plain and easy to trust.',
      skill,
    ));
  }

  const shorteners = urls.filter(isShortener);
  if (shorteners.length) {
    findings.push(finding(
      'email.link_shortener',
      'error',
      shorteners.join(' '),
      'Replace link shorteners with the full destination URL. Shorteners look like spam.',
      skill,
    ));
  }

  const caps = findAllCaps(combined);
  if (caps.length) {
    findings.push(finding(
      'email.all_caps',
      'error',
      caps.join(' '),
      'Rewrite ALL CAPS in sentence case. Acronyms such as SOC 2 are fine; shouted words are not.',
      skill,
    ));
  }

  const bangs = collectRegexMatches(normalizedCombined, /!{2,}/g);
  if (bangs.length) {
    findings.push(finding(
      'email.repeated_exclamation',
      'error',
      bangs.join(' '),
      'Remove repeated exclamation marks. One calm sentence beats hype.',
      skill,
    ));
  }

  const money = combined.match(MONEY_EMOJI);
  if (money) {
    findings.push(finding(
      'email.money_emoji',
      'error',
      money[0],
      'Remove money emoji. Cold email should read as a plain note, not a promotion.',
      skill,
    ));
  }

  const spam = findSpamPhrases(normalizedCombined);
  if (spam.length) {
    findings.push(finding(
      'email.spam_phrase',
      'error',
      spam.join(', '),
      'Remove spam-trigger phrases such as "free", "guarantee", and "act now". Say the concrete offer in plain language.',
      skill,
    ));
  }

  const hope = normalizedBody.match(
    /\bhope (?:you(?:'re| are) well|all is well|this (?:email|note) finds you well)\b/i,
  );
  if (hope) {
    findings.push(finding(
      'email.hope_youre_well',
      'error',
      hope[0],
      'Replace the generic "hope you\'re well" opener with one specific, true observation about them.',
      skill,
    ));
  }

  const opener = firstContentLine(normalizedBody);
  const selfFirst = opener.match(/^(?:we are|we're|we help|i am writing|i'm writing)\b/i);
  if (selfFirst) {
    findings.push(finding(
      'email.self_first_opener',
      'error',
      selfFirst[0],
      'Open with them, not yourself. Lead with a specific observation about their situation, then connect it to the problem you solve.',
      skill,
    ));
  }

  const tokens = collectRegexMatches(combined, TOKEN_RE);
  if (tokens.length) {
    findings.push(finding(
      'email.unfilled_token',
      'error',
      [...new Set(tokens)].join(' '),
      'Fill every merge token with the real value before sending. A leftover {{FirstName}} tells the reader this is a blast.',
      skill,
    ));
  }

  return findings;
}

function lintLinkedIn({ body }) {
  const findings = [];
  const skill = LINKEDIN_SKILL;
  const bodyText = body;
  const normalized = normalizeApostrophes(bodyText);

  if (!bodyText.trim()) {
    findings.push(finding(
      'linkedin.empty_body',
      'error',
      '',
      'Write a pitch-free LinkedIn note or DM. A connection note should stay under ~300 characters and exist only to get accepted.',
      skill,
    ));
    return findings;
  }

  const tokens = collectRegexMatches(bodyText, TOKEN_RE);
  if (tokens.length) {
    findings.push(finding(
      'linkedin.unfilled_token',
      'error',
      [...new Set(tokens)].join(' '),
      'Fill every merge token with the real value. A visible {{firstName}} is a copy-paste DM, not a personal note.',
      skill,
    ));
  }

  const generic = normalized.match(
    /\b(?:i came across your profile|came across your profile|i found your profile)\b/i,
  );
  if (generic) {
    findings.push(finding(
      'linkedin.generic_opener',
      'warning',
      generic[0],
      'Replace "I came across your profile" with one true, specific reference from their posts, role, or company.',
      skill,
    ));
  }

  // The skill's only character limit is for connection notes: under ~300 characters.
  // DMs have no stated cap, so this rule applies only when the text is a connection note.
  const isConnectionNote = /\b(?:connect(?:ion)?|invite|invitation)\b/i.test(normalized);
  if (isConnectionNote && bodyText.length > 300) {
    findings.push(finding(
      'linkedin.note_length',
      'warning',
      `${bodyText.length} characters`,
      'Keep any connection note under ~300 characters. The note is not the pitch; its only job is to get accepted.',
      skill,
    ));
  }

  const asks = findAsks(bodyText);
  if (asks.length > 1) {
    findings.push(finding(
      'linkedin.one_ask',
      'error',
      asks.join(' | '),
      'Keep to one soft ask, like email. Two asks split attention and read as a pitch.',
      skill,
    ));
  }

  const pitchHits = [];
  for (const re of HARD_PITCH_PATTERNS) {
    const m = normalized.match(re);
    if (m) pitchHits.push(m[0]);
  }
  const isConnect = /\b(?:connect(?:ion)?|invite|invitation)\b/i.test(normalized);
  // Pitch-on-connect is the skill's named failure. Short first-touch notes get the same rule.
  // A later DM may carry one soft ask; hard pitch language is still a warning there.
  if (pitchHits.length && (isConnect || bodyText.length <= 300)) {
    findings.push(finding(
      'linkedin.pitch_first',
      'error',
      [...new Set(pitchHits)].join(', '),
      'Remove the pitch. The connection note and the first DM are not the pitch; earn the reply, then make one soft ask.',
      skill,
    ));
  } else if (pitchHits.length) {
    findings.push(finding(
      'linkedin.pitch_first',
      'warning',
      [...new Set(pitchHits)].join(', '),
      'Soften or delay the pitch. After they accept, the first DM should still be a human opener; save one soft ask for later.',
      skill,
    ));
  }

  return findings;
}

/**
 * Lint a cold email or LinkedIn message.
 * @param {{ channel: 'email'|'linkedin', body: string, subject?: string }} input
 * @returns {{ score: number, heuristic: true, scoreNote: string, channel: string, findings: object[], fail: boolean }}
 */
export function lintOutreach(input = {}) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('input must be an object with channel and body');
  }
  const channel = input.channel;
  if (channel !== 'email' && channel !== 'linkedin') {
    throw new Error('channel must be "email" or "linkedin"');
  }
  if (typeof input.body !== 'string') {
    throw new Error('body is required and must be a string');
  }
  if (input.subject != null && typeof input.subject !== 'string') {
    throw new Error('subject must be a string when provided');
  }

  const findings = channel === 'email'
    ? lintEmail({ body: input.body, subject: input.subject })
    : lintLinkedIn({ body: input.body });

  const score = input.body.trim() === '' && (channel !== 'email' || !String(input.subject || '').trim())
    ? 0
    : scoreFromFindings(findings);

  const fail = score < FAIL_SCORE || findings.some((f) => f.severity === 'error');

  return {
    score,
    heuristic: true,
    scoreNote: SCORE_NOTE,
    channel,
    findings,
    fail,
  };
}

export function formatHuman(result) {
  const lines = [];
  lines.push(`Score: ${result.score}/100`);
  lines.push(result.scoreNote);
  lines.push(`Channel: ${result.channel}`);
  lines.push(`Result: ${result.fail ? 'fail' : 'pass'}`);
  lines.push(`Findings: ${result.findings.length}`);
  if (!result.findings.length) {
    lines.push('No issues found against the skill checklist.');
    return lines.join('\n');
  }
  for (const f of result.findings) {
    lines.push('');
    lines.push(`[${f.severity}] ${f.ruleId}`);
    if (f.matchedText) lines.push(`  matched: ${f.matchedText}`);
    lines.push(`  fix: ${f.fix}`);
    lines.push(`  skill: ${f.skill}`);
  }
  return lines.join('\n');
}
