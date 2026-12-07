#!/usr/bin/env node
// The chat-code hook every repository runs (wired in by tools/shared.mjs; downloaded from the
// Atlas each time, so a change here reaches every repository at once). It reads the hook's JSON
// from standard input:
//   node chatcode.mjs prompt   (UserPromptSubmit) tells the agent the exact name to give the chat,
//                              until the chat has been named
//   node chatcode.mjs stop     (Stop) sends the agent back once if it finished without naming the chat
// The name is `xxxxxx · repo · short title`; xxxxxx is the first six characters of the SHA-1 of the
// chat's first message, or the code in a hand-over's first line. It never blocks the user: any
// problem, and it says nothing.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const HANDOVER = /^\s*Hand-over\s+(?:H-)?([0-9a-f]{6}(?:-\d+(?:\.\d+)*)?)/i; // an old H- in front is ignored

/** The chat's code: the one in a hand-over's first line, else 6 characters of the SHA-1 of the text. */
export function code(text) {
  const m = HANDOVER.exec(text);
  return m ? m[1].toLowerCase() : createHash('sha1').update(text).digest('hex').slice(0, 6);
}

const entries = t => t.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b && b.type === 'text').map(b => b.text).join('\n') : '';

/** The text of the first message the person typed, from a transcript (JSON lines); '' when there is none. */
export function firstUser(t) {
  for (const e of entries(t)) {
    if (e.type !== 'user' || e.isMeta || (e.message && e.message.role !== 'user')) continue;
    const s = textOf(e.message && e.message.content);
    if (s && !s.startsWith('<') && !/^\s*\[?(Request interrupted|Caveat)/.test(s)) return s;
  }
  return '';
}

/** Has the agent already called a set_session_title tool in this transcript? */
export const named = t => /"name":\s*"[^"]*set_session_title"/.test(t);

/** The text of the agent's last message in a transcript. */
export function lastAssistant(t) {
  const es = entries(t).filter(e => e.type === 'assistant');
  return es.length ? textOf(es[es.length - 1].message && es[es.length - 1].message.content) : '';
}

/** The repository's short name, lower case: `game1`, `meganet`. */
export function repoName(cwd) {
  let name = '';
  try { name = basename(execFileSync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()).replace(/\.git$/, ''); } catch {}
  return (name || basename(cwd || '') || 'repo').toLowerCase();
}

export const askName = (c, repo) => `Name this chat before anything else you do: call set_session_title with "${c} · ${repo} · <short title: a few words on the job>". If you have no such tool, put that name on the first line of your reply instead. (The code is worked out from the chat's first message; do not change it.)`;
export const askAgain = (c, repo) => `This chat has no name yet. Call set_session_title with "${c} · ${repo} · <short title>", or if you have no such tool, state that name on a line of your reply, then finish.`;

function run(mode, input) {
  const sid = String(input.session_id || 'x').replace(/[^\w-]/g, '');
  const file = join(tmpdir(), `atlas-chatcode-${sid}.json`);
  let st = {};
  try { st = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  let t = '';
  try { if (input.transcript_path && existsSync(input.transcript_path)) t = readFileSync(input.transcript_path, 'utf8'); } catch {}
  if (!st.code) {
    const first = firstUser(t) || (mode === 'prompt' ? String(input.prompt || '') : '');
    if (!first) return '';
    st.code = code(first);
  }
  const c = st.code, repo = repoName(input.cwd || process.cwd());
  let out = '';
  if (!named(t)) {
    if (mode === 'prompt' && (st.asked || 0) < 3) { st.asked = (st.asked || 0) + 1; out = askName(c, repo); }
    if (mode === 'stop' && !input.stop_hook_active && (st.stopped || 0) < 2 && !lastAssistant(t).includes(c)) {
      st.stopped = (st.stopped || 0) + 1;
      out = JSON.stringify({ decision: 'block', reason: askAgain(c, repo) });
    }
  }
  try { writeFileSync(file, JSON.stringify(st)); } catch {}
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const mode = process.argv[2];
    let raw = '';
    try { raw = readFileSync(0, 'utf8'); } catch {}
    const out = mode === 'prompt' || mode === 'stop' ? run(mode, JSON.parse(raw || '{}')) : '';
    if (out) console.log(out);
  } catch {}
  process.exit(0);
}
