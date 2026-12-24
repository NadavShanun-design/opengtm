#!/usr/bin/env node
// CLI for the OpenGTM outbound linter.
//
// Usage:
//   node tools/lint-outreach.mjs --channel email --subject "quick question" draft.txt
//   node tools/lint-outreach.mjs --channel linkedin draft.txt
//   cat draft.txt | node tools/lint-outreach.mjs --channel email --subject "quick question"
//   node tools/lint-outreach.mjs --channel email --json draft.txt
//
// Exit codes:
//   0  draft passed the checklist (no error findings and score >= 70)
//   1  draft failed the checklist
//   2  usage or input error
//
// The score is a heuristic against the skill rules, not a predicted reply rate.
import { readFileSync } from 'node:fs';
import { lintOutreach, formatHuman } from '../lib/lint-outreach.mjs';

const EXIT_PASS = 0;
const EXIT_FAIL = 1;
const EXIT_USAGE = 2;

function usage(stream = process.stderr) {
  stream.write(`Usage: lint-outreach --channel email|linkedin [--subject TEXT] [--json] [file]

Reads a draft from FILE or stdin. For email, pass --subject or start the file with a Subject: line.

Exit codes:
  0  pass
  1  fail (error finding, or heuristic score below 70)
  2  usage or input error
`);
}

function parseArgs(argv) {
  const out = { channel: null, subject: undefined, json: false, file: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--json') out.json = true;
    else if (a === '--channel') out.channel = argv[++i];
    else if (a.startsWith('--channel=')) out.channel = a.slice('--channel='.length);
    else if (a === '--subject') out.subject = argv[++i];
    else if (a.startsWith('--subject=')) out.subject = a.slice('--subject='.length);
    else if (a.startsWith('-')) {
      throw new Error(`unknown option: ${a}`);
    } else if (!out.file) out.file = a;
    else throw new Error(`unexpected argument: ${a}`);
  }
  return out;
}

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function parseDraft(raw, subjectFlag) {
  const text = String(raw).replace(/^\uFEFF/, '');
  const m = text.match(/^Subject:\s*(.*)\r?\n([\s\S]*)$/i);
  if (m) {
    return {
      subject: subjectFlag != null ? subjectFlag : m[1].trim(),
      body: m[2].replace(/^\r?\n/, ''),
    };
  }
  return { subject: subjectFlag, body: text };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(String(e.message || e) + '\n');
    usage();
    process.exit(EXIT_USAGE);
  }

  if (args.help) {
    usage(process.stdout);
    process.exit(EXIT_PASS);
  }

  if (args.channel !== 'email' && args.channel !== 'linkedin') {
    process.stderr.write('channel must be "email" or "linkedin"\n');
    usage();
    process.exit(EXIT_USAGE);
  }

  let raw;
  try {
    raw = args.file ? readFileSync(args.file, 'utf8') : readStdin();
  } catch (e) {
    process.stderr.write(`could not read input: ${e.message || e}\n`);
    process.exit(EXIT_USAGE);
  }

  const draft = parseDraft(raw, args.subject);

  let result;
  try {
    result = lintOutreach({
      channel: args.channel,
      body: draft.body,
      subject: draft.subject,
    });
  } catch (e) {
    process.stderr.write(String(e.message || e) + '\n');
    process.exit(EXIT_USAGE);
  }

  if (args.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else process.stdout.write(formatHuman(result) + '\n');

  process.exit(result.fail ? EXIT_FAIL : EXIT_PASS);
}

main();
