#!/usr/bin/env node
// Smoke-test the OpenGTM MCP server over stdio.
// stdout from the server must be JSON-RPC only.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = join(root, 'mcp', 'server.mjs');

function rpc(id, method, params) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

const child = spawn(process.execPath, [serverPath], {
  cwd: root,
  stdio: ['pipe', 'pipe', 'pipe'],
});

let stdout = '';
let stderr = '';
child.stdout.setEncoding('utf8');
child.stderr.setEncoding('utf8');
child.stdout.on('data', (c) => { stdout += c; });
child.stderr.on('data', (c) => { stderr += c; });

const payload = [
  rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } }),
  rpc(2, 'tools/list', {}),
  rpc(3, 'tools/call', { name: 'list_skills', arguments: {} }),
  rpc(4, 'tools/call', { name: 'get_skill', arguments: { name: 'cold-email-writing' } }),
  rpc(5, 'tools/call', { name: 'search_skills', arguments: { query: 'linkedin' } }),
  rpc(6, 'tools/call', {
    name: 'lint_outreach',
    arguments: {
      channel: 'email',
      subject: 'quick question',
      body: 'Saw you are hiring two SREs, which usually means a SOC 2 audit is close. We cut evidence collection from six weeks to one for teams your size. Worth a quick look?',
    },
  }),
  rpc(7, 'tools/call', { name: 'lint_outreach', arguments: { channel: 'fax', body: 'hello' } }),
].join('');

child.stdin.write(payload);
child.stdin.end();

const timeout = setTimeout(() => {
  child.kill('SIGKILL');
  fail('MCP smoke test timed out');
}, 10000);

child.on('close', (code) => {
  clearTimeout(timeout);
  if (code !== 0) fail(`MCP server exited ${code}\n${stderr}`);

  const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) fail('MCP server wrote no stdout');

  const messages = [];
  for (const line of lines) {
    let msg;
    try { msg = JSON.parse(line); } catch {
      fail(`MCP stdout was not JSON-RPC only: ${line}`);
    }
    if (msg.jsonrpc !== '2.0') fail(`MCP stdout line missing jsonrpc 2.0: ${line}`);
    messages.push(msg);
  }

  const byId = new Map(messages.map((m) => [m.id, m]));
  for (const id of [1, 2, 3, 4, 5, 6, 7]) {
    if (!byId.has(id)) fail(`missing MCP response id ${id}`);
  }

  const tools = byId.get(2).result?.tools?.map((t) => t.name) || [];
  for (const name of ['list_skills', 'get_skill', 'search_skills', 'lint_outreach']) {
    if (!tools.includes(name)) fail(`tools/list missing ${name}`);
  }

  const listed = byId.get(3).result?.content?.[0]?.text || '';
  if (!listed.includes('cold-email-writing')) fail('list_skills did not return cold-email-writing');

  const skill = byId.get(4).result?.content?.[0]?.text || '';
  if (!skill.includes('# Cold email writing')) fail('get_skill did not return the cold-email-writing skill');

  const search = byId.get(5).result?.content?.[0]?.text || '';
  if (!search.includes('linkedin-outreach')) fail('search_skills did not find linkedin-outreach');

  const lintMsg = byId.get(6);
  if (lintMsg.result?.isError) fail(`lint_outreach returned isError: ${lintMsg.result.content?.[0]?.text}`);
  let lint;
  try { lint = JSON.parse(lintMsg.result.content[0].text); } catch {
    fail('lint_outreach did not return JSON');
  }
  if (typeof lint.score !== 'number' || lint.score < 0 || lint.score > 100) {
    fail('lint_outreach score was not 0-100');
  }
  if (!Array.isArray(lint.findings)) fail('lint_outreach findings missing');
  if (!String(lint.scoreNote || '').toLowerCase().includes('heuristic')) {
    fail('lint_outreach must describe the score as a heuristic');
  }

  const bad = byId.get(7).result;
  if (!bad?.isError) fail('lint_outreach should reject an unknown channel');

  console.log('MCP smoke test passed');
});
