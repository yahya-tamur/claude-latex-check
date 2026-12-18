// Stop hook, run after every turn by hooks.json next to this file. It acts only in sessions that
// loaded the Code tab skill; anywhere else (Cowork, or a session without math) it exits at once.
// It reads the hook's input on stdin: last_assistant_message is the reply, stop_hook_active is set
// when the turn was itself started by this hook.
//
// A reply with math is copied, after the user's message, into a conversation document,
// math-notes/<session>.md in the working directory, through check.mjs --fix --append: its formulas
// are rewritten into forms the Code tab renders and checked with the app's own renderer before
// they're added. The session writes each answer once, in chat; the user reads it rendered in the
// document (skill-loaded.mjs told the session its path, to link it). If a copy still has a formula
// the script couldn't fix, the session is asked to fix it in the draft. If the checker can't run
// (no app, or an app update broke it), the rules lint does the same rewrites and adds the copy
// unchecked by the renderer.
import { existsSync, readFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import { findSpans } from '../skills/latex-check-chat/scripts/math-spans.mjs';

let input;
try { input = JSON.parse(readFileSync(0, 'utf8')); } catch { process.exit(0); }
const reply = input.last_assistant_message ?? '';
if (input.stop_hook_active || !/\$|\\\(|\\\[/.test(reply)) process.exit(0);
// Dollar signs alone, as in prices, aren't math.
if (!findSpans(reply).some(s => s.type !== 'bracket')) process.exit(0);
let transcript = '';
try { transcript = readFileSync(input.transcript_path, 'utf8'); } catch {}
if (!loadedSkill(transcript)) process.exit(0);

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here, '..', 'skills', 'latex-check', 'scripts');
const check = join(scripts, 'check.mjs');
// The folder the session started in: the shell's working directory (input.cwd) moves when the
// session runs `cd`, such as into math-notes/ to fix a draft, which would nest the next copy.
let base = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
if (basename(base) === 'math-notes') base = dirname(base);
const doc = join(base, 'math-notes', `${String(input.session_id ?? 'session').slice(0, 8)}.md`);
const prompt = lastPrompt(transcript);
const first = !existsSync(doc);   // the first entry gets a title
const quote = prompt.trim().split('\n').map(l => `> ${l}`.trimEnd()).join('\n');
// The title: the session's name, or the first line of the first message if it has none yet, cut at
// a word near 70 characters.
const line = first ? sessionName(transcript) || prompt.trim().split('\n')[0] : '';
const title = first ? `# ${line.length > 70 ? `${line.slice(0, 70).replace(/\s+\S*$/, '')}…` : line}\n\n` : '';
// The sentence pointing to the document belongs in the chat, not in the document itself.
const body = reply.trim().split('\n').filter(l => !l.includes(`](math-notes/${basename(doc)})`)).join('\n').trim();
const entry = `${title}${quote}\n\n${body}\n`;
const args = [check, '--fix', '--append', doc, ...(process.env.CLAUDE_PLUGIN_DATA ? ['--data', process.env.CLAUDE_PLUGIN_DATA] : [])];
let script = check;   // the one that ran, for the session to run again on a fixed draft
let r = spawnSync(process.execPath, args, { input: entry, encoding: 'utf8', timeout: 25000 });
if (r.status === 2) {
  script = join(scripts, 'lint.mjs');
  r = spawnSync(process.execPath, [script, '--fix', '--append', doc], { input: entry, encoding: 'utf8', timeout: 25000 });
}
if (r.status === 1) process.stdout.write(JSON.stringify({ decision: 'block',
  reason: `The copy of your last answer in ${doc} has formulas that still won't render:\n${r.stdout.trim()}\nFix only the flagged spans in the draft it names, then run: node "${script}" --fix --append "${doc}" <draft>. Don't send the answer again.` }));

// Whether the session loaded the Code tab skill: a Skill tool call for it, not just its name
// appearing somewhere (a session about this plugin mentions it all the time).
function loadedSkill(jsonl) {
  for (const line of jsonl.split('\n')) {
    if (!line.includes('latex-check:latex-check')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'assistant' || !Array.isArray(o.message?.content)) continue;
    if (o.message.content.some(b => b?.type === 'tool_use' && b.name === 'Skill' && b.input?.skill === 'latex-check:latex-check')) return true;
  }
  return false;
}

// The session's name as the app shows it: the last one set, by the user or the app.
function sessionName(jsonl) {
  let custom = '', ai = '';
  for (const line of jsonl.split('\n')) {
    if (!line.includes('-title"')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'custom-title') custom = o.customTitle ?? '';
    else if (o.type === 'ai-title') ai = o.aiTitle ?? '';
  }
  return (custom || ai).replace(/\s+/g, ' ').trim();
}

// The last message the user typed: a user entry with text, not a tool result, a skill's text or the
// summary Claude Code adds, as a user entry, when it compacts a long session.
function lastPrompt(jsonl) {
  let found = '';
  for (const line of jsonl.split('\n')) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user' || o.isMeta || o.isCompactSummary) continue;
    const c = o.message?.content;
    const text = typed(typeof c === 'string' ? c
      : Array.isArray(c) && !c.some(b => b?.type === 'tool_result') ? c.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '');
    if (text && !text.startsWith('Base directory for this skill')) found = text;
  }
  return found;
}

// A message without the blocks the app adds to it: reminders anywhere, and other tagged blocks in
// front of what the user typed (the artifact they have open, say). Entries that are only such
// blocks, like a background task's notice, come out empty. Pasted text stays, without its tags.
function typed(text) {
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  for (let m; (m = /^<(?!pasted_content\b)([\w-]+)[^>]*>[\s\S]*?<\/\1>\s*/.exec(text));) text = text.slice(m[0].length);
  return text.replace(/<\/?pasted_content\b[^>]*>\n?/g, '').trim();
}
