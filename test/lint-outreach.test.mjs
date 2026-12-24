import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintOutreach, countWords } from '../lib/lint-outreach.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'tools', 'lint-outreach.mjs');

// Exact Before / After examples from skills/cold-email-writing/SKILL.md
const BEFORE_SUBJECT = 'Revolutionize Your Sales Today!';
const BEFORE_BODY =
  'Hi there, We are a leading platform that helps companies like yours boost revenue by 300%. Can I book 30 minutes to walk you through our full suite?';

const AFTER_SUBJECT_RAW = '{{company}} + SOC 2';
const AFTER_BODY_RAW =
  'Hi Dana - saw {{company}} is hiring two SREs; usually means the SOC 2 audit is looming. We cut evidence collection from ~6 weeks to ~1 for teams your size (e.g. Acme). Worth a quick look, or is this already handled?';

const AFTER_SUBJECT = 'Northwind + SOC 2';
const AFTER_BODY =
  'Hi Dana - saw Northwind is hiring two SREs; usually means the SOC 2 audit is looming. We cut evidence collection from ~6 weeks to ~1 for teams your size (e.g. Acme). Worth a quick look, or is this already handled?';

function ruleIds(result) {
  return result.findings.map((f) => f.ruleId);
}

describe('lintOutreach email examples', () => {
  it('scores the skill Before example clearly worse than After', () => {
    const before = lintOutreach({
      channel: 'email',
      subject: BEFORE_SUBJECT,
      body: BEFORE_BODY,
    });
    const after = lintOutreach({
      channel: 'email',
      subject: AFTER_SUBJECT_RAW,
      body: AFTER_BODY_RAW,
    });
    assert.ok(
      before.score < after.score,
      `Before (${before.score}) should score clearly worse than After (${after.score})`,
    );
    assert.ok(
      after.score - before.score >= 10,
      `expected a clear gap, got Before ${before.score} vs After ${after.score}`,
    );
    assert.equal(before.heuristic, true);
    assert.match(before.scoreNote, /heuristic/i);
    assert.match(before.scoreNote, /not a predicted reply rate/i);
  });

  it('flags the Before opener, self-first line, and short body', () => {
    const before = lintOutreach({
      channel: 'email',
      subject: BEFORE_SUBJECT,
      body: BEFORE_BODY,
    });
    const ids = ruleIds(before);
    assert.ok(ids.includes('email.self_first_opener'));
    assert.ok(ids.includes('email.word_count'));
    assert.ok(ids.includes('email.hype_subject'));
    assert.ok(ids.includes('email.high_friction_cta'));
    assert.equal(before.fail, true);
  });

  it('flags unfilled tokens in the raw After example', () => {
    const after = lintOutreach({
      channel: 'email',
      subject: AFTER_SUBJECT_RAW,
      body: AFTER_BODY_RAW,
    });
    assert.ok(ruleIds(after).includes('email.unfilled_token'));
    const token = after.findings.find((f) => f.ruleId === 'email.unfilled_token');
    assert.match(token.matchedText, /\{\{company\}\}/);
    assert.equal(token.skill, 'cold-email-writing');
    assert.ok(token.fix);
  });

  it('does not treat SOC 2 as ALL CAPS shouting', () => {
    const result = lintOutreach({
      channel: 'email',
      subject: AFTER_SUBJECT,
      body: AFTER_BODY,
    });
    assert.equal(ruleIds(result).includes('email.all_caps'), false);
  });
});

describe('lintOutreach email rules', () => {
  it('handles empty input', () => {
    const result = lintOutreach({ channel: 'email', body: '', subject: '' });
    assert.equal(result.score, 0);
    assert.equal(result.fail, true);
    assert.ok(ruleIds(result).includes('email.empty_body'));
    assert.ok(ruleIds(result).includes('email.missing_subject'));
  });

  it('does not flag capitals inside URLs', () => {
    const body =
      'Saw Northwind is hiring two SREs, which usually means the SOC 2 audit is close. We cut evidence collection from six weeks to one for teams your size, including Acme. The checklist is at https://Example.COM/SOC2/Guide for the team. Worth a quick look?';
    const result = lintOutreach({
      channel: 'email',
      subject: 'SOC 2 hiring',
      body,
    });
    assert.equal(ruleIds(result).includes('email.all_caps'), false);
    assert.equal(ruleIds(result).includes('email.max_one_link'), false);
  });

  it('flags ALL CAPS words that are not short acronyms', () => {
    const result = lintOutreach({
      channel: 'email',
      subject: 'quick question',
      body: 'Saw your SRE hiring post and the SOC 2 work behind it. This is URGENT for teams your size and we already helped Acme. Worth a quick look at the checklist we used?',
    });
    assert.ok(ruleIds(result).includes('email.all_caps'));
  });

  it('catches hope you\'re well with a curly apostrophe', () => {
    const result = lintOutreach({
      channel: 'email',
      subject: 'quick question',
      body: "Hope you\u2019re well. Saw Northwind is hiring two SREs, which usually means the SOC 2 audit is close. We cut evidence collection from six weeks to one for teams your size. Worth a quick look?",
    });
    assert.ok(ruleIds(result).includes('email.hope_youre_well'));
  });

  it('flags a subject outside 1-4 words', () => {
    const result = lintOutreach({
      channel: 'email',
      subject: 'a very long subject line about many things',
      body: AFTER_BODY,
    });
    assert.ok(ruleIds(result).includes('email.subject_length'));
  });

  it('flags two asks', () => {
    const result = lintOutreach({
      channel: 'email',
      subject: 'quick question',
      body: 'Saw Northwind is hiring two SREs, which usually means the SOC 2 audit is close. We cut evidence collection from six weeks to one for teams your size. Worth a quick look? Can I also book 30 minutes tomorrow?',
    });
    assert.ok(ruleIds(result).includes('email.one_ask'));
  });

  it('flags more than one link and link shorteners', () => {
    const result = lintOutreach({
      channel: 'email',
      subject: 'quick question',
      body: 'Saw Northwind is hiring two SREs. Notes: https://example.com/a and https://bit.ly/xyz. Worth a quick look?',
    });
    const ids = ruleIds(result);
    assert.ok(ids.includes('email.max_one_link'));
    assert.ok(ids.includes('email.link_shortener'));
  });

  it('flags repeated exclamation marks, money emoji, and spam phrases', () => {
    const result = lintOutreach({
      channel: 'email',
      subject: 'quick question',
      body: 'Saw your hiring post!! This is free and we guarantee results \u{1F4B0}. Act now. Worth a quick look?',
    });
    const ids = ruleIds(result);
    assert.ok(ids.includes('email.repeated_exclamation'));
    assert.ok(ids.includes('email.money_emoji'));
    assert.ok(ids.includes('email.spam_phrase'));
  });

  it('rejects an unknown channel', () => {
    assert.throws(
      () => lintOutreach({ channel: 'sms', body: 'hello' }),
      /channel must be/,
    );
  });
});

describe('lintOutreach LinkedIn rules', () => {
  it('flags unfilled tokens and a generic profile opener', () => {
    const result = lintOutreach({
      channel: 'linkedin',
      body: 'Hi {{firstName}}, I came across your profile and wanted to connect.',
    });
    const ids = ruleIds(result);
    assert.ok(ids.includes('linkedin.unfilled_token'));
    assert.ok(ids.includes('linkedin.generic_opener'));
    assert.equal(result.findings[0].skill, 'linkedin-outreach');
  });

  it('flags a pitch in a connection note', () => {
    const result = lintOutreach({
      channel: 'linkedin',
      body: 'Keen to connect. Can I book a 15 minute demo of our platform?',
    });
    assert.ok(ruleIds(result).includes('linkedin.pitch_first'));
  });

  it('flags a connection note over ~300 characters', () => {
    const body = `Enjoyed your post on SOC 2 evidence collection and would like to connect. ${'Looking forward to following your work. '.repeat(12)}`;
    assert.ok(body.length > 300);
    const result = lintOutreach({ channel: 'linkedin', body });
    assert.ok(ruleIds(result).includes('linkedin.note_length'));
  });

  it('does not invent a DM character cap when the text is not a connection note', () => {
    const body = `${'Saw your post on hiring SREs and the audit work behind it. '.repeat(8)}Curious how you are handling evidence collection.`;
    assert.ok(body.length > 300);
    const result = lintOutreach({ channel: 'linkedin', body });
    assert.equal(ruleIds(result).includes('linkedin.note_length'), false);
  });

  it('handles empty LinkedIn input', () => {
    const result = lintOutreach({ channel: 'linkedin', body: '   ' });
    assert.equal(result.score, 0);
    assert.ok(ruleIds(result).includes('linkedin.empty_body'));
  });
});

describe('CLI', () => {
  it('prints JSON and exits 1 for a failing draft', () => {
    const dir = mkdtempSync(join(tmpdir(), 'opengtm-lint-'));
    const file = join(dir, 'before.txt');
    writeFileSync(file, `Subject: ${BEFORE_SUBJECT}\n\n${BEFORE_BODY}\n`);
    const run = spawnSync(process.execPath, [cli, '--channel', 'email', '--json', file], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    const parsed = JSON.parse(run.stdout);
    assert.equal(typeof parsed.score, 'number');
    assert.ok(parsed.findings.length > 0);
  });

  it('reads stdin and can pass a cleaner draft', () => {
    const body =
      'Saw Northwind is hiring two SREs, which usually means the SOC 2 audit is close. We cut evidence collection from six weeks to one for teams your size, including Acme last quarter. The work stayed inside their existing tools, and the auditors accepted the same packet. Worth a quick look, or is this already handled?';
    assert.ok(countWords(body) >= 50 && countWords(body) <= 125);
    const run = spawnSync(
      process.execPath,
      [cli, '--channel', 'email', '--subject', 'SOC 2 hiring'],
      { encoding: 'utf8', input: body },
    );
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /heuristic/i);
  });

  it('exits 2 on usage errors', () => {
    const run = spawnSync(process.execPath, [cli, '--channel', 'fax'], { encoding: 'utf8' });
    assert.equal(run.status, 2);
  });
});
