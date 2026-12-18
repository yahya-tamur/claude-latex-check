// Run check.mjs on every tests/*.md and compare with the expected summary lines.
// A mismatch after an app update means the app's math handling (or the harness) changed.
import { execFile } from 'child_process';
import { promisify } from 'util';
import { join } from 'path';
import { tmpdir } from 'os';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';

const here = fileURLToPath(new URL('.', import.meta.url));
const expected = {
  '01-mixed.md': '1 failed, 14 rendered',              // $1/r$: starts with a digit, no TeX operator
  '02-digits.md': '2 failed, 1 rendered',              // $1/r$, $2x$ fail; $\frac{1}{r}$ renders
  '03-inline-dd.md': '1 failed, 0 rendered',           // $$...$$ mid-sentence stays text
  '04-katex-error.md': '2 failed, 0 rendered',         // \frac{1} is a KaTeX error; \notacommand shows literally
  '05-table-pipe.md': 'ok: 1 rendered',
  '06-list.md': 'ok: 3 rendered',
  '07-display-multiline.md': 'ok: 1 rendered',
  '08-dollars.md': 'ok: 0 rendered',                   // prices: not math, and not reported
  '09-escapes.md': 'ok: 2 rendered',
  '10-linebreak.md': '2 failed, 0 rendered',           // $...$ can't span lines
  '11-quote-code.md': 'ok: 1 rendered',
  '12-no-math.md': 'ok: no math',
  // \(2x\), \(1/r\), \(x\) and a \[...\] block stay text; \(\frac{1}\) is a KaTeX error; ${2x}$ fails
  '13-backslash-delims.md': '7 failed, 4 rendered',
  // a >60-char span and the 61-char boundary fail; one with a \command{, split forms, $$ form and 60 chars render
  '14-long-span.md': '2 failed, 7 rendered',
  '15-bracket-span.md': '1 failed, 2 rendered',        // $[a:b]$ fails; $n = [a:b]$ and $$[a:b] = 2$$ render
  '16-trailing-operator.md': '1 failed, 1 rendered',   // $a \cdot b -$ fails
  '17-quote-adjacent.md': '1 failed, 1 rendered',      // $k$" fails
  // "$f$, -$x$, /$y$, :$z$ fail; reworded and curly-quoted forms render
  '18-quote-before.md': '4 failed, 3 rendered',
  // $(x_i)$, $(f)(x) = x a - a$, $(A_{B})$ fail; \command, ^, a plain list or no leading ( render
  '19-paren-start.md': '3 failed, 7 rendered',
  '20-plain-letters.md': '2 failed, 3 rendered',       // $xY$, $AB/B$ fail
  '21-uppercase-subscript.md': '1 failed, 3 rendered', // $A_B$ fails; $A_{B}$ renders
  '22-prime-superscript.md': '1 failed, 3 rendered',   // $x'^n$ fails; $x'^{n}$ renders
  '23-bracket-colon.md': '2 failed, 2 rendered',       // $[A:B]$ fails; $[A \colon B]$ renders
  '24-hyphen-before.md': '1 failed, 1 rendered',       // word-$k$ fails; U+2011 hyphen renders
  // $$ on its own line renders inside a paragraph too
  '25-display-own-line.md': 'ok: 7 rendered',
  '26-star-in-math.md': 'ok: 9 rendered',
  // inline \\ row breaks show as text in the Code tab (markdown eats a backslash); one row, $$ or \cr renders
  '27-inline-rows.md': '2 failed, 3 rendered',
  // a * or _ in a formula doesn't pair with nearby emphasis
  '28-emphasis.md': 'ok: 11 rendered',
  // \# and letters packed in f(...) show as text; \char35 and f(a, b) render
  '29-hash-and-args.md': '3 failed, 4 rendered',
  // a run of 4+ letters outside braces shows as text; 3 letters, spaced letters or braced ones render
  '30-letter-runs.md': '2 failed, 6 rendered',
  // links, images, tasks, code, diagrams and footnotes, which the app draws with parts jsdom can't run
  '31-app-parts.md': 'ok: 6 rendered',
  // \(x\) twice near a rendered f(x), $$ mid-sentence, and two formulas with a space before the closing $
  '32-hidden-failures.md': '5 failed, 4 rendered',
  // a sample written strictly by the short rules in skills/latex-check/SKILL.md: must render
  // fully, or the short rules (or the checker) need fixing
  'short-rules.md': 'ok: 18 rendered',
  // a document written by all the rules, including the document rules: see also the checks below
  'doc-rules.md': 'ok: 22 rendered',
};

let bad = 0;
// One checker run for all files, so the app's code loads once. Each file's output starts with a
// "== <file>" line and ends with its summary line.
// The lints below don't need it, so they all run alongside it.
const node = args => promisify(execFile)(process.execPath, args, { encoding: 'utf8' })
  .then(r => ({ code: 0, out: r.stdout }), e => ({ code: e.code, out: e.stdout ?? '', err: e.stderr ?? '' }));
const run = (script, file) => node([join(here, script), join(here, 'tests', file)]);
const checked = node([join(here, 'skills/latex-check/scripts/check.mjs'), ...Object.keys(expected).map(f => join(here, 'tests', f))]);
const chatLints = Object.keys(expected).map(f => run('skills/latex-check-chat/scripts/lint.mjs', f));
const codeLints = Object.keys(expected).map(f => run('skills/latex-check/scripts/lint.mjs', f));
const { code, out, err } = await checked;
if (code === 2) { console.log(`ERROR ${err.trim()}`); process.exit(1); }
const summaries = Object.fromEntries(out.split(/^== /m).slice(1).map(part => {
  const lines = part.trim().split('\n');
  return [lines[0].split(/[\\/]/).pop(), lines.at(-1)];
}));
for (const [file, want] of Object.entries(expected)) {
  const got = summaries[file];
  if (got !== want) { console.log(`DIFF  ${file}: expected "${want}", got "${got}"`); bad++; }
}
// The chat skill's lint (no app needed). These match what the chat view renders.
const katexExpected = {
  '01-mixed.md': 'ok: 15 checked', '02-digits.md': 'ok: 3 checked', '03-inline-dd.md': '1 failed, 0 checked',
  '04-katex-error.md': '2 failed, 2 checked', '05-table-pipe.md': 'ok: 1 checked', '06-list.md': 'ok: 3 checked',
  '07-display-multiline.md': 'ok: 1 checked', '08-dollars.md': 'ok: no math', '09-escapes.md': 'ok: 2 checked',
  '10-linebreak.md': '1 failed, 0 checked', '11-quote-code.md': 'ok: 1 checked', '12-no-math.md': 'ok: no math',
  '13-backslash-delims.md': '1 failed, 10 checked', '14-long-span.md': 'ok: 9 checked', '15-bracket-span.md': 'ok: 3 checked',
  '16-trailing-operator.md': 'ok: 2 checked', '17-quote-adjacent.md': 'ok: 2 checked', '18-quote-before.md': 'ok: 7 checked',
  '19-paren-start.md': 'ok: 10 checked', '20-plain-letters.md': 'ok: 5 checked', '21-uppercase-subscript.md': 'ok: 4 checked',
  '22-prime-superscript.md': 'ok: 4 checked', '23-bracket-colon.md': 'ok: 4 checked', '24-hyphen-before.md': 'ok: 2 checked',
  '25-display-own-line.md': 'ok: 7 checked',
  '26-star-in-math.md': 'ok: 9 checked',
  '27-inline-rows.md': 'ok: 5 checked',
  '28-emphasis.md': 'ok: 11 checked',
  '29-hash-and-args.md': 'ok: 7 checked',
  '30-letter-runs.md': 'ok: 8 checked', '31-app-parts.md': 'ok: 6 checked',
  '32-hidden-failures.md': '1 failed, 6 checked',
  'short-rules.md': 'ok: 18 checked', 'doc-rules.md': 'ok: 22 checked',
};
const last = out => out.trim().split('\n').pop();
const chatResults = Object.fromEntries(Object.keys(expected).map((f, i) => [f, chatLints[i]]));
for (const [file, want] of Object.entries(katexExpected)) {
  const got = last((await chatResults[file]).out);
  if (got !== want) { console.log(`DIFF  chat lint ${file}: expected "${want}", got "${got}"`); bad++; }
}

// The Code tab skill's lint (the fallback when check.mjs breaks) must flag every file the checker flags, except
// the dollar amounts, which aren't math; and the sample written by the rules must pass it.
const codeResults = Object.fromEntries(Object.keys(expected).map((f, i) => [f, codeLints[i]]));
for (const [file, want] of Object.entries(expected)) {
  if (!want.includes('failed') || file === '08-dollars.md') continue;
  if ((await codeResults[file]).code !== 1) { console.log(`DIFF  lint ${file}: expected failures, got none`); bad++; }
}
if (last((await codeResults['short-rules.md']).out) !== 'ok: 18 checked') { console.log('DIFF  lint short-rules.md: expected "ok: 18 checked"'); bad++; }

// The document sample must also render in the chat view and pass both lints with --doc.
const docFile = join(here, 'tests', 'doc-rules.md');
const docRuns = {
  'chat view': [join(here, 'skills/latex-check/scripts/check.mjs'), '--surface', 'chat', docFile],
  'lint --doc': [join(here, 'skills/latex-check/scripts/lint.mjs'), '--doc', docFile],
  'chat lint --doc': [join(here, 'skills/latex-check-chat/scripts/lint.mjs'), '--doc', docFile],
};
for (const [what, args] of Object.entries(docRuns)) {
  const got = last((await node(args)).out);
  if (!got.startsWith('ok:')) { console.log(`DIFF  ${what} doc-rules.md: expected ok, got "${got}"`); bad++; }
}

// Rules only for documents, which other viewers open: * and _ near emphasis, and \\ rows.
for (const f of ['26-star-in-math.md', '27-inline-rows.md', '28-emphasis.md']) for (const skill of ['latex-check', 'latex-check-chat'])
  if ((await node([join(here, 'skills', skill, 'scripts/lint.mjs'), '--doc', join(here, 'tests', f)])).code !== 1) { console.log(`DIFF  ${skill} lint --doc ${f}: expected failures, got none`); bad++; }

// --fix must turn a draft full of known failures into one that renders in both views, and a second
// pass must change nothing.
const fixDir = mkdtempSync(join(tmpdir(), 'latex-check-test-'));
const fixFile = join(fixDir, 'broken.md');
copyFileSync(join(here, 'tests', 'fix', 'broken.md'), fixFile);
const fixRuns = [
  ['--fix', [join(here, 'skills/latex-check/scripts/check.mjs'), '--fix', fixFile], 'ok: 30 rendered'],
  ['--fix again', [join(here, 'skills/latex-check/scripts/check.mjs'), '--fix', fixFile], 'ok: 30 rendered'],
  ['fixed text, chat view', [join(here, 'skills/latex-check/scripts/check.mjs'), '--surface', 'chat', fixFile], 'ok: 30 rendered'],
  ['fixed text, lint --fix', [join(here, 'skills/latex-check/scripts/lint.mjs'), '--fix', fixFile], 'ok: 30 checked'],
];
for (const [what, args, want] of fixRuns) {
  const r = await node(args);
  const got = last(r.out);
  if (got !== want) { console.log(`DIFF  ${what} fix/broken.md: expected "${want}", got "${got}"`); bad++; }
  if (what !== '--fix' && r.out.includes('rewrote')) { console.log(`DIFF  ${what} fix/broken.md: rewrote an already fixed file`); bad++; }
}

// --append: a passing entry is added to the document, a failing one is kept in a draft instead.
const notesFile = join(fixDir, 'notes.md'), draftFile = join(fixDir, '.notes.draft.md');
const appendRun = args => promisify(execFile)(process.execPath, [join(here, 'skills/latex-check/scripts/check.mjs'), '--fix', '--append', notesFile, ...args], { encoding: 'utf8' })
  .then(r => ({ code: 0, out: r.stdout }), e => ({ code: e.code, out: e.stdout ?? '' }));
const withStdin = (input, args) => new Promise(resolve => {
  const child = execFile(process.execPath, [join(here, 'skills/latex-check/scripts/check.mjs'), '--fix', '--append', notesFile, ...args], { encoding: 'utf8' },
    (e, stdout) => resolve({ code: e ? e.code : 0, out: stdout }));
  child.stdin.end(input);
});
const appendChecks = [];
let r1 = await withStdin('# Notes\n\n> Q?\n\nIt is $x^2$ and $0$.\n', []);
appendChecks.push(['passing entry added', r1.code === 0 && readFileSync(notesFile, 'utf8').includes('$\\textstyle x^{2}$')]);
let r2 = await withStdin('> Q2?\n\nBroken $\\frac{1}$ here.\n', []);
appendChecks.push(['failing entry kept in a draft', r2.code === 1 && existsSync(draftFile) && !readFileSync(notesFile, 'utf8').includes('Broken')]);
writeFileSync(draftFile, readFileSync(draftFile, 'utf8').replace('\\frac{1}', '\\frac{1}{2}'));
let r3 = await appendRun([draftFile]);
appendChecks.push(['fixed draft added, draft removed', r3.code === 0 && !existsSync(draftFile) && readFileSync(notesFile, 'utf8').includes('\\frac{1}{2}')]);

// The Stop hook: outside a session that loaded the Code tab skill, it does nothing.
// The hook writes under CLAUDE_PROJECT_DIR, the folder a session started in: point it at the test
// folder (a test run inside Claude Code would otherwise have it set to this repository).
const hook = (input, projectDir = fixDir, extraEnv = {}) => new Promise(resolve => {
  const child = execFile(process.execPath, [join(here, 'hooks/check-reply.mjs')], { encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir, ...extraEnv } },
    (e, stdout) => resolve(stdout));
  child.stdin.end(JSON.stringify(input));
});
const h1 = await hook({ last_assistant_message: 'Fine: $x^{2} + 1$.' });
appendChecks.push(['hook silent on a good reply', h1 === '']);
const h2 = await hook({ last_assistant_message: 'Stars: $f^*$ and **bold** and $g^*$.' });
appendChecks.push(['hook silent outside the Code tab', h2 === '']);
const h4 = await hook({ last_assistant_message: 'Defined on \\[a, b\\] here, with $x^{2}$.' });
appendChecks.push(['hook silent outside the Code tab, escaped brackets', h4 === '']);
const h3 = await hook({ last_assistant_message: 'Stars: $f^*$ and $g^*$.', stop_hook_active: true });
appendChecks.push(['hook doesn\'t ask twice', h3 === '']);
const transcript = join(fixDir, 'transcript.jsonl');
writeFileSync(transcript, [
  { type: 'user', message: { role: 'user', content: 'What is the derivative of x squared?' } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'latex-check:latex-check' } }] } },
].map(o => JSON.stringify(o)).join('\n'));
const h5 = await hook({ last_assistant_message: 'It is $2x$, and $0$ for a constant.', transcript_path: transcript, cwd: fixDir, session_id: 'abcd1234ffff' });
const copy = join(fixDir, 'math-notes', 'abcd1234.md');
appendChecks.push(['hook copies a Code tab reply into the document', h5 === '' && existsSync(copy)
  && /> What is the derivative of x squared\?\n\nIt is \$\\textstyle 2x\$, and \$\\textstyle 0\$ for a constant\./.test(readFileSync(copy, 'utf8'))]);
const h6 = await hook({ last_assistant_message: 'The pen is $1.50 and the book is $12.', transcript_path: transcript, cwd: fixDir, session_id: 'pricesff0000' });
appendChecks.push(['hook ignores a reply whose only dollars are prices', h6 === '' && !existsSync(join(fixDir, 'math-notes', 'pricesff.md'))]);
const mentions = join(fixDir, 'mentions.jsonl');
writeFileSync(mentions, [
  { type: 'user', message: { role: 'user', content: 'Why does "latex-check:latex-check" load?' } },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'The skill "latex-check:latex-check" loads when...' }] } },
].map(o => JSON.stringify(o)).join('\n'));
const h7 = await hook({ last_assistant_message: 'It is $x^{2}$.', transcript_path: mentions, cwd: fixDir, session_id: 'mention00000' });
appendChecks.push(['hook ignores a session that only mentions the skill', h7 === '' && !existsSync(join(fixDir, 'math-notes', 'mention0.md'))]);
// After a compaction, Claude Code's summary is a user entry too: the question is still the typed one.
const compacted = join(fixDir, 'compacted.jsonl');
writeFileSync(compacted, `${readFileSync(transcript, 'utf8')}\n${JSON.stringify({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued from a previous conversation.' } })}`);
await hook({ last_assistant_message: 'It is $2x$.', transcript_path: compacted, cwd: fixDir, session_id: 'compact00000' });
const compactCopy = join(fixDir, 'math-notes', 'compact0.md');
appendChecks.push(['hook quotes the typed question, not a compaction summary', existsSync(compactCopy)
  && readFileSync(compactCopy, 'utf8').includes('> What is the derivative') && !readFileSync(compactCopy, 'utf8').includes('being continued')]);
// When the checker can't run (here: no app to be found), the lint takes over, and the command the
// session gets for its fixed draft must be one that works.
const noApp = { CLAUDE_DESKTOP_RESOURCES: join(fixDir, 'no-app') };
const h8 = await hook({ last_assistant_message: 'Broken $\\frac{1}$ here.', transcript_path: transcript, cwd: fixDir, session_id: 'noapp0000000' }, fixDir, noApp);
const noAppDoc = join(fixDir, 'math-notes', 'noapp000.md'), noAppDraft = join(fixDir, 'math-notes', '.noapp000.draft.md');
const command = /run: node "([^"]+)" --fix --append "([^"]+)"/.exec(h8 && JSON.parse(h8).reason) ?? [];
if (existsSync(noAppDraft)) writeFileSync(noAppDraft, readFileSync(noAppDraft, 'utf8').replace('\\frac{1}', '\\frac{1}{2}'));
const h9 = await promisify(execFile)(process.execPath, [command[1], '--fix', '--append', command[2], noAppDraft].map(String), { env: { ...process.env, ...noApp } }).then(() => 0, e => e.code);
appendChecks.push(['without the app, a fixed draft still gets into the document', h9 === 0 && existsSync(noAppDoc) && !existsSync(noAppDraft)]);
// A new document is titled with the session's name, the last one set; renaming later leaves it.
const named = join(fixDir, 'named.jsonl');
const names = (...list) => writeFileSync(named, [...list.map(customTitle => JSON.stringify({ type: 'custom-title', customTitle })), readFileSync(transcript, 'utf8')].join('\n'));
const namedReply = () => hook({ last_assistant_message: 'It is $2x$.', transcript_path: named, cwd: fixDir, session_id: 'named0000000' });
names('First name', 'Derivatives of powers');
await namedReply();
names('First name', 'Derivatives of powers', 'Another name');
await namedReply();
const namedCopy = join(fixDir, 'math-notes', 'named000.md');
appendChecks.push(['hook titles a new document with the session\'s name', existsSync(namedCopy)
  && /^# Derivatives of powers\n\n> What is the derivative/.test(readFileSync(namedCopy, 'utf8')) && !/First name|Another name/.test(readFileSync(namedCopy, 'utf8'))]);
// The app puts its own blocks in front of a typed message, and adds entries made only of them.
const tagged = join(fixDir, 'tagged.jsonl');
writeFileSync(tagged, `${readFileSync(transcript, 'utf8')}\n${[
  '<system-reminder>\nLinked sessions now.\n</system-reminder>\n\n\n<artifact-view-context artifact="1">\n{}\n</artifact-view-context>\nAnd of x cubed?\n<pasted_content id="1">\nfrom the notes\n</pasted_content>',
  '<task-notification>\n<task-id>1</task-id>\n</task-notification>',
].map(content => JSON.stringify({ type: 'user', message: { role: 'user', content } })).join('\n')}`);
await hook({ last_assistant_message: 'It is $3x^{2}$.', transcript_path: tagged, cwd: fixDir, session_id: 'tagged000000' });
const taggedCopy = join(fixDir, 'math-notes', 'tagged00.md');
appendChecks.push(['hook quotes a typed question behind the app\'s own blocks', existsSync(taggedCopy)
  && /^# And of x cubed\?\n\n> And of x cubed\?\n> from the notes\n\nIt is/.test(readFileSync(taggedCopy, 'utf8'))]);
// A session that ran `cd math-notes` still gets its copies in the same document, not a nested one.
await hook({ last_assistant_message: 'Then $(x^3)\' = 3x^2$.', transcript_path: transcript, cwd: join(fixDir, 'math-notes'), session_id: 'abcd1234ffff' });
await hook({ last_assistant_message: 'And $(x^4)\' = 4x^3$.', transcript_path: transcript, cwd: join(fixDir, 'math-notes'), session_id: 'abcd1234ffff' }, '');
appendChecks.push(['hook keeps copies in one document after a cd', !existsSync(join(fixDir, 'math-notes', 'math-notes'))
  && readFileSync(copy, 'utf8').includes('3x^{2}') && readFileSync(copy, 'utf8').includes('4x^{3}')]);
for (const [what, ok] of appendChecks) if (!ok) { console.log(`DIFF  ${what}`); bad++; }

rmSync(fixDir, { recursive: true });

const total = Object.keys(expected).length * 2 + 1 + 6 + Object.keys(docRuns).length + fixRuns.length + appendChecks.length;
console.log(bad ? `${bad} of ${total} differ` : `all ${total} as expected`);
process.exit(bad ? 1 : 0);
