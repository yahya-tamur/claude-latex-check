// Check that LaTeX in a markdown reply renders as math in the Claude desktop app's Code tab.
//
// Runs the installed desktop app's own transcript renderer in jsdom: the markdown component and KaTeX
// the Code tab uses. Prints only problems: every $...$, $$...$$, \(...\) or \[...\] left as plain
// text, and every KaTeX error.
//
// usage: node check.mjs [--fix] [--append <file.md>] [--data <folder>] [file.md ...]
//   (reads stdin when no file)
//   --fix   first rewrite inline formulas into forms that render, where a known rewrite exists,
//           saving each file in place and printing its new text; then check as usual
//   --append  add the text to this markdown document once it passes, instead of printing it.
//           Until then it is kept in a draft next to the document, which the output names.
//   --surface chat  render as claude.ai and Cowork do instead of the Code tab
//   Several files are checked in one run, each preceded by a "== <file>" line.
//   --data  folder for per-machine state; the plugin passes ${CLAUDE_PLUGIN_DATA}. Default: next to
//           this script.
//   --show-fixes, --add-fix "<text>": print or append to fixes.local.md in the data folder, then
//           exit.
// exit 0 = everything rendered, 1 = something didn't, 2 = harness broke (app not found or changed).
// After a failure, the fixes saved on this machine are printed too.
//
// Loading the app's code takes a few seconds, so the first run leaves a copy of this script
// running in the background (--serve) that keeps it loaded; later runs hand it their text and
// take about 0.2 s. It exits after 5 minutes without checks. LATEX_CHECK_NO_CACHE=1 skips it.
//
// Finding the app: the running desktop app's resources folder (the one containing ion-dist or
// ion-dist.asar), else a few common install locations.
//
// Environment overrides:
//   CLAUDE_DESKTOP_RESOURCES  the app's resources folder, ahead of everything else
//   LATEX_CHECK_CACHE         where the per-version index of bundle files (and the background
//                             copy's socket) is kept
//
// Bundle file names and minified export names change between app versions, so modules are found
// by what they contain and exports by what their code does. The app's code is read in place, from
// ion-dist.asar or the ion-dist folder, and patched in memory: loader.mjs serves it to import().
import { readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync, rmSync, statSync, readlinkSync } from 'fs';
import { createHash } from 'crypto';
import { homedir } from 'os';
import { join, dirname, basename } from 'path';
import net from 'net';
import { pathToFileURL, fileURLToPath } from 'url';
import nodeModule, { createRequire } from 'module';
import { spawn, spawnSync, execFileSync } from 'child_process';
import { openBundle } from './bundle.mjs';

const die = msg => { console.error(`claude-latex-check harness error: ${String(msg).slice(0, 500)}`); process.exit(2); };
// Any crash is the harness's fault, not the reply's: keep it out of exit code 1.
process.on('uncaughtException', e => die(e?.stack ?? e));
process.on('unhandledRejection', e => die(e?.stack ?? e));

const home = homedir(), env = process.env;
const ls = d => { try { return readdirSync(d); } catch { return []; } };
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const args = process.argv.slice(2);
let dataDir;
const inputs = [];
let showFixes = false, addFix, surface = 'code', fix = false, doc, serve = false, warm = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--data') dataDir = args[++i];
  else if (args[i] === '--surface') surface = args[++i];
  else if (args[i] === '--show-fixes') showFixes = true;
  else if (args[i] === '--fix') fix = true;
  else if (args[i] === '--append') doc = args[++i];
  else if (args[i] === '--serve') serve = true;
  else if (args[i] === '--warm') warm = true;
  else if (args[i] === '--add-fix') addFix = args[++i];
  else inputs.push(args[i]);
}
// Per-machine state (fixes.local.md, and jsdom when this isn't a dev checkout) lives in the data
// folder: the plugin passes ${CLAUDE_PLUGIN_DATA}, which survives plugin updates.
const here = dirname(fileURLToPath(import.meta.url));
dataDir ||= here;

// State commands, so Claude never has to touch the data folder directly (it sits under ~/.claude,
// where file edits need approval): print or add local fixes.
const fixesPath = join(dataDir, 'fixes.local.md');
if (showFixes || addFix !== undefined) {
  mkdirSync(dataDir, { recursive: true });
  if (addFix !== undefined) {
    if (!existsSync(fixesPath)) writeFileSync(fixesPath, '# LaTeX fixes found on this machine\n\n');
    writeFileSync(fixesPath, readFileSync(fixesPath, 'utf8') + `- ${addFix.trim()}\n`);
    console.log(`saved to ${fixesPath}`);
  }
  if (showFixes) console.log(existsSync(fixesPath) ? readFileSync(fixesPath, 'utf8').trim() : 'no local fixes yet');
  process.exit(0);
}
// The resources folder of the running desktop app, next to its executable. The app runs whenever
// the Code tab is in use, and its path is always the current version. Claude Code's own CLI is also
// called claude, but has no resources folder; appBundle() skips folders without the app's code.
function runningApp() {
  try {
    if (process.platform === 'linux') {
      return readdirSync('/proc').filter(d => /^\d+$/.test(d)).flatMap(pid => {
        try { const exe = readlinkSync(`/proc/${pid}/exe`); return /claude/i.test(exe) ? [join(dirname(exe), 'resources')] : []; }
        catch { return []; }
      });
    }
    if (process.platform === 'darwin') {
      return execFileSync('ps', ['-axo', 'comm='], { encoding: 'utf8', timeout: 5000 }).split('\n')
        .map(l => l.match(/^(.*\.app)\/Contents\/MacOS\//)?.[1]).filter(a => a && /claude/i.test(a))
        .map(a => join(a, 'Contents', 'Resources'));
    }
    if (process.platform === 'win32') {
      return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-Process -Name Claude -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }'],
        { encoding: 'utf8', timeout: 10000 }).split(/\r?\n/).filter(Boolean).map(p => join(dirname(p), 'resources'));
    }
  } catch {}
  return [];
}
// The app's ion-dist: { root, key }, root being the ion-dist folder or ion-dist.asar, and key
// changing with every app version.
function appBundle() {
  const sha = s => createHash('sha1').update(s).digest('hex').slice(0, 12);
  const found = env.CLAUDE_DESKTOP_RESOURCES ? [env.CLAUDE_DESKTOP_RESOURCES] : [...runningApp(), ...{
    linux: ['/usr/lib/claude-desktop/resources', '/opt/Claude/resources', '/opt/claude-desktop/resources',
      '/usr/lib/claude/resources'],
    darwin: ['/Applications/Claude.app/Contents/Resources', join(home, 'Applications/Claude.app/Contents/Resources')],
    // Squirrel install keeps one app-<version> folder per update; newest first.
    win32: ls(join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'AnthropicClaude'))
      .filter(d => d.startsWith('app-'))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map(d => join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'AnthropicClaude', d, 'resources')),
  }[process.platform] ?? []];
  const resources = [...new Set(found)];
  for (const r of resources) {
    const folder = join(r, 'ion-dist'), asar = join(r, 'ion-dist.asar');
    if (existsSync(join(folder, 'assets'))) return { root: folder, key: sha(ls(join(folder, 'assets')).flatMap(v => ls(join(folder, 'assets', v))).sort().join()) };
    if (existsSync(asar)) { const st = statSync(asar); return { root: asar, key: sha(`${asar}:${st.size}:${st.mtimeMs}`) }; }
  }
  die(`Claude desktop app bundle not found (looked in: ${resources.join(', ') || 'nothing for ' + process.platform}).`);
}
const cacheRoot = env.LATEX_CHECK_CACHE ?? {
  win32: join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'claude-latex-check'),
  darwin: join(home, 'Library', 'Caches', 'claude-latex-check'),
}[process.platform] ?? join(env.XDG_CACHE_HOME ?? join(home, '.cache'), 'claude-latex-check');


if (surface !== 'code' && surface !== 'chat') die(`--surface must be code or chat, got ${surface}`);

// Math delimiters outside code. Without any (and no stray \commands) there is nothing to render.
const proseOf = text => text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/g, '');
const hasMath = text => /\$|\\\(|\\\[|\\[a-zA-Z]{2,}/.test(proseOf(text));

// The browser with the app's code loaded is kept running between checks, in a background copy of
// this script (--serve) that exits after IDLE_MS without requests. Its address names the app
// version and this checker's code, so a copy left by another version is never used.
const IDLE_MS = 5 * 60 * 1000;
const codeKey = createHash('sha1').update(['check.mjs', 'env.mjs', 'loader.mjs', 'bundle.mjs']
  .map(f => { try { const st = statSync(join(here, f)); return `${f}:${st.size}:${st.mtimeMs}`; } catch { return f; } }).join()).digest('hex').slice(0, 8);
const address = app => process.platform === 'win32'
  ? `\\\\.\\pipe\\claude-latex-check-${app.key}-${codeKey}` : join(cacheRoot, `browser-${app.key}-${codeKey}.sock`);

if (serve) await serveChecks();
else if (warm) await warmUp();
else await main();

// --warm: start the background browser unless one is running, without waiting for it.
async function warmUp() {
  if (!env.LATEX_CHECK_NO_CACHE && !(await ask(address(appBundle()), { texts: [] })))
    spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve', '--data', dataDir],
      { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  process.exit(0);
}

async function main() {
  const out = s => process.stdout.write(`${s}\n`);
  if (doc && inputs.length > 1) die('--append takes one entry: a file, or the text on stdin');
  const texts = (inputs.length ? inputs : [0]).map(f => readFileSync(f, 'utf8'));
  // --fix: rewrite first, so everything below sees the fixed text.
  const rewrites = texts.map(() => 0);
  if (fix) {
    const { fixText, loadKatex } = await import('../../latex-check-chat/scripts/math-spans.mjs');
    let katex;
    try { katex = loadKatex(); } catch {}
    texts.forEach((text, i) => {
      const r = fixText(text, katex);
      if (!r.fixed) return;
      texts[i] = r.text; rewrites[i] = r.fixed;
      if (inputs.length) writeFileSync(inputs[i], r.text);
    });
  }
  // --append: keep the entry in a draft next to the document until it passes, so that a failed check
  // (or a broken harness) loses nothing; the draft is what gets fixed and checked again.
  const draft = doc && (inputs[0] ?? join(dirname(doc), `.${basename(doc, '.md')}.draft.md`));
  if (doc && !inputs.length) { mkdirSync(dirname(draft), { recursive: true }); writeFileSync(draft, texts[0]); }
  if (draft) process.on('exit', code => { if (code === 2) console.error(`the entry is saved in ${draft}`); });

  let results;
  if (!texts.some(hasMath)) results = texts.map(() => ({ lines: ['ok: no math'], failed: false }));
  else {
    const app = appBundle();
    const request = { texts, surface };
    results = env.LATEX_CHECK_NO_CACHE ? null : await ask(address(app), request);
    if (!results) {
      const engine = await createEngine(app);
      results = [];
      for (const text of texts) results.push(await engine.check(text, surface));
      // Keep a browser running for the next checks.
      if (!env.LATEX_CHECK_NO_CACHE)
        spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve', '--data', dataDir],
          { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
  }

  let anyFailed = false;
  texts.forEach((text, i) => {
    if (inputs.length > 1) out(`== ${inputs[i]}`);
    if (rewrites[i] && doc) out(`rewrote ${rewrites[i]} formulas`);
    else if (rewrites[i]) out(`rewrote ${rewrites[i]} formulas${inputs.length ? ' and saved the file' : ''}; the text is now:\n${text.trimEnd()}\n--`);
    results[i].lines.forEach(out);
    anyFailed ||= results[i].failed;
  });
  // On a failure, show the fixes saved on this machine: they may cover it.
  if (anyFailed && existsSync(fixesPath)) {
    const saved = readFileSync(fixesPath, 'utf8').split('\n').filter(l => l.startsWith('- '));
    if (saved.length) out(`fixes found on this machine:\n${saved.join('\n')}`);
  }
  if (doc) {
    if (anyFailed) out(`not added to ${doc}. Fix the flagged spans in ${draft}, then run the same command with ${draft} in place of the text on stdin.`);
    else {
      const old = existsSync(doc) ? readFileSync(doc, 'utf8').trimEnd() : '';
      mkdirSync(dirname(doc), { recursive: true });
      writeFileSync(doc, `${old ? `${old}\n\n---\n\n` : ''}${texts[0].trim()}\n`);
      if (basename(draft).endsWith('.draft.md')) rmSync(draft, { force: true });
      out(`added to ${doc}`);
    }
  }
  process.exit(anyFailed ? 1 : 0);
}

// Send a request to the running browser; null if there is none or it fails.
function ask(path, request) {
  return new Promise(resolve => {
    let buf = '';
    const sock = net.connect(path);
    const timer = setTimeout(() => { sock.destroy(); resolve(null); }, 60000);
    const done = v => { clearTimeout(timer); resolve(v); };
    sock.on('connect', () => sock.write(`${JSON.stringify(request)}\n`));
    sock.on('data', d => { buf += d; });
    sock.on('end', () => { try { done(JSON.parse(buf).results); } catch { done(null); } });
    sock.on('error', () => done(null));
  });
}

// --serve: load the browser once, then answer requests one at a time until idle.
async function serveChecks() {
  const app = appBundle();
  const engine = await createEngine(app);
  const path = address(app);
  // Another copy may have started meanwhile: then this one isn't needed.
  if (await ask(path, { texts: [] })) process.exit(0);
  if (process.platform !== 'win32') {
    mkdirSync(cacheRoot, { recursive: true });
    rmSync(path, { force: true });
    // Copies left by other app or checker versions: ask them to exit (an older copy that doesn't know
    // "quit" exits on the request anyway), and remove sockets nothing listens on any more.
    for (const f of ls(cacheRoot).filter(f => f.startsWith('browser-') && f.endsWith('.sock') && join(cacheRoot, f) !== path))
      if (!(await ask(join(cacheRoot, f), { quit: true }))) rmSync(join(cacheRoot, f), { force: true });
  }
  // Stopped by a signal: exit normally, so the socket is removed.
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => process.exit(0));
  let idle, queue = Promise.resolve();
  const touch = () => { clearTimeout(idle); idle = setTimeout(() => process.exit(0), IDLE_MS); };
  net.createServer(sock => {
    let buf = '';
    sock.on('error', () => {});
    sock.on('data', d => {
      buf += d;
      if (!buf.includes('\n')) return;
      touch();
      const req = JSON.parse(buf.slice(0, buf.indexOf('\n')));
      if (req.quit) { sock.end(`${JSON.stringify({ results: [] })}\n`, () => process.exit(0)); return; }
      queue = queue.then(async () => {
        const results = [];
        for (const text of req.texts) results.push(await engine.check(text, req.surface));
        sock.end(`${JSON.stringify({ results })}\n`);
      });
    });
  }).listen(path, touch);
  if (process.platform !== 'win32') process.on('exit', () => { try { rmSync(path, { force: true }); } catch {} });
}

// The app's transcript renderer in jsdom. Returns { check(text, surface) }, where check gives
// { lines, failed }: the problems found in text, and the summary line.
async function createEngine(app) {
  const bundle = openBundle(app.root);
  // The web UI's chunks: <ion-dist>/assets/<v>/*.js.
  const assets = (v => v && `assets/${v}`)(bundle.list('assets').find(d => bundle.list(`assets/${d}`).some(f => f.startsWith('vendor-frame-'))))
    ?? die(`no app bundle in ${app.root}`);
  const jsFiles = bundle.list(assets).filter(f => f.endsWith('.js'));
  const read = f => bundle.read(`${assets}/${f}`);

  // Which chunks hold what the checker needs. Finding them means reading every chunk, so the result
  // is saved per app version, in a small index in the cache folder, once a run has fully succeeded.
  const gbRe = /if\(!([\w$]+)\)throw [^;]{0,60}"Missing or invalid GrowthBookProvider"[^;]*;/;
  // Vite's chunk preloader: `<name>=function(a,b,c){let d=globalThis.__antChunkLoadCtx`, its names
  // changing between builds, and the function sometimes named too: `=function e(t,n,r){...`.
  const preloadRe = /([\w$]+)=function(?: [\w$]+)?\([\w$]+,[\w$]+,[\w$]+\)\{let [\w$]+=globalThis\.__antChunkLoadCtx/;
  const markers = {
    code: ['the Code tab\'s markdown component', s => s.includes('componentName:"EpitaxyAlluviumMarkdown"')],
    preload: ['the chunk preloader', s => preloadRe.test(s)],  // vite chunk preloader
    react: ['e.createRoot=function', s => s.includes('e.createRoot=function')],  // react + react-dom
    growthBook: ['the GrowthBook provider check', s => gbRe.test(s)],      // feature flags
    chat: ['the chat markdown component', s => /export\{[^}]*\bChatMarkdown\b/.test(s)],
    intl: ['React Intl\'s IntlProvider', s => s.includes('.displayName="IntlProvider"')],  // for the chat view's parts
  };
  const indexPath = join(cacheRoot, `${app.key}.json`);
  let index;
  try { index = JSON.parse(readFileSync(indexPath, 'utf8')); } catch {}
  const fresh = !index;
  if (fresh) {
    index = Object.fromEntries(Object.keys(markers).map(k => [k, []]));
    for (const f of jsFiles) {
      const s = read(f);
      for (const [k, [, test]] of Object.entries(markers)) if (test(s)) index[k].push(f);
    }
    for (const k of ['code', 'preload', 'react', 'chat', 'intl']) {
      if (index[k].length !== 1) die(`expected one bundle file containing ${markers[k][0]}, found ${index[k].length}`);
      index[k] = index[k][0];
    }
    if (!index.growthBook.length) die('GrowthBook provider check not found');
  }
  const files = index;

  // Patches, applied in memory as loader.mjs serves the chunks: { "assets/<v>/<file>": source }.
  const patched = {};
  const patch = (name, re, to, what) => {
    const s = patched[`${assets}/${name}`] ?? read(name);
    if (!re.test(s)) die(`can't ${what} in ${name}`);
    patched[`${assets}/${name}`] = s.replace(re, to);
  };
  {
    // Links, code blocks and other parts the app hands to the component need more of the app around
    // them: swap them for stand-ins. Links and mentions keep their text; the rest, never math, is empty.
    const parts = /\{get MarkdownLink\(\)\{[^{}]*\}(?:,get \w+\(\)\{[^{}]*\})+\}/;
    const own = read(files.code).match(parts)?.[0] ?? die(`can't find the component's parts in ${files.code}`);
    patch(files.code, parts, () => own.replace(/get ([A-Z]\w*)\(\)\{[^{}]*\}/g, (m, name) =>
      `get ${name}(){return globalThis.__latexCheckParts.${/Link|Mention|TaskBox/.test(name) ? 'text' : 'empty'}}`), 'swap the component\'s parts');
    // No GrowthBook provider outside the app: treat every flag as absent instead of throwing.
    for (const f of files.growthBook)
      patch(f, gbRe, 'if(!$1)return{on:!1,off:!0,value:null,source:"unknownFeature"};', 'stub GrowthBook');
    // Vite's preloader waits on <link> loads that never fire in jsdom: export a pass-through instead.
    const preloadFn = read(files.preload).match(preloadRe)?.[1]
      ?? die('chunk preloader not found');
    // Exported renamed (`export{...<fn> as x...}`) or under its own name: it varies by build.
    const renamed = new RegExp(`export\\{([^}]*)\\b${escapeRe(preloadFn)} as `);
    if (renamed.test(read(files.preload)))
      patch(files.preload, renamed, 'const __pass=f=>f();export{$1__pass as ', 'replace the chunk preloader');
    else
      patch(files.preload, new RegExp(`export\\{([^}]*?)(?<![\\w$])${escapeRe(preloadFn)}(?=[,}])`),
        `const __pass=f=>f();export{$1__pass as ${preloadFn}`, 'replace the chunk preloader');
  }
  // Serve the bundle's chunks to import() under file URLs inside the bundle.
  const prefix = pathToFileURL(app.root).href + '/';
  if (!nodeModule.register) die(`needs Node 18.19 or newer for module loader hooks, found ${process.version}`);
  nodeModule.register('./loader.mjs', import.meta.url, { data: { prefix, root: app.root, patched } });

  globalThis.__latexCheckParts = { text: ({ children }) => children ?? null, empty: () => null };
  const { setupBrowser } = await import('./env.mjs');
  setupBrowser(loadJsdom().JSDOM);
  // The app logs as it renders; problems are returned, not printed, so silence it for good.
  console.log = console.warn = console.info = console.debug = () => {};
  // [exportName, fn] pairs of a bundle file.
  const chunk = f => import(`${prefix}${assets}/${f}`);
  const load = async f => Object.entries(await chunk(f)).filter(([, v]) => typeof v === 'function');
  const src = f => Function.prototype.toString.call(f);
  const passes = (test, f) => { try { return test(f); } catch { return false; } };
  // Found by what they do: a matching pattern can be the wrong function after an update.
  const pickBy = (entries, test, what) => entries.find(([, f]) => passes(test, f)) ?? die(`${what} not found`);

  const reactFns = await load(files.react);
  const [, createRoot] = pickBy(reactFns, f => f.length === 2 && src(f).includes('(299)') &&
    typeof f(document.createElement('div'))?.render === 'function', 'createRoot');
  const [, jsx] = pickBy(reactFns.filter(([, f]) => src(f).length < 800 && f.length >= 2), f => {
    const T = () => null, e = f(T, { a: 1 });
    // Async functions found here reject later, which would otherwise end the run.
    if (e instanceof Promise) { e.catch(() => {}); return false; }
    return e?.$$typeof === Symbol.for('react.transitional.element') && e.type === T && e.props.a === 1;
  }, 'jsx');
  // Parts of both views read React Intl's context, which the app provides higher up.
  const IntlProvider = Object.values(await chunk(files.intl)).find(v => v?.displayName === 'IntlProvider') ?? die('IntlProvider not found');

  // The Code tab's markdown component, as exported once the app has handed it its parts:
  // `<name>=...({AlluviumFallback:...})`, then `export{...<name>...}`, maybe renamed.
  const codeSrc = read(files.code);
  const local = codeSrc.match(/[ ,;]([\w$]+)=[^;={}]*\{AlluviumFallback:/)?.[1] ?? die('the Code tab\'s markdown component not found');
  const exported = codeSrc.match(new RegExp(`export\\{(?:[^}]*,)?${escapeRe(local)}(?: as ([\\w$]+))?[,}]`)) ?? die('the Code tab\'s markdown component isn\'t exported');
  const name = exported[1] ?? local;
  const CodeMarkdown = (await chunk(files.code))[name];

  // Wiring check, once per app version: the transcript must still use this component. Otherwise the
  // app has moved to another renderer, and this one may be left over.
  if (fresh) {
    const importRe = new RegExp(`import\\{(?:[^}]*,)?${escapeRe(name)}(?: as ([\\w$]+))?(?:,[^}]*)?\\}from"\\./${escapeRe(files.code)}"`);
    const wired = jsFiles.some(f => {
      const s = read(f);
      if (!s.includes('epitaxy-virtual-transcript')) return false;
      const m = s.match(importRe);
      return m && new RegExp(`\\(${escapeRe(m[1] ?? name)},\\{isStreaming:`).test(s);
    });
    if (!wired) die('the Code tab\'s transcript no longer uses the markdown component this checker runs');
  }

  // --surface chat: the component claude.ai chats and Cowork render replies with. Loaded on first use.
  let ChatMarkdown;
  async function loadChat() {
    if (ChatMarkdown) return;
    ChatMarkdown = (await chunk(files.chat)).ChatMarkdown;
    await canary('chat');
  }

  // Render markdown the way the Code tab's transcript or the chat view does. Returns a detached copy
  // of the result.
  async function render(md, surface, waitForMath) {
    const el = document.createElement('div');
    document.body.append(el);
    const node = surface === 'chat' ? jsx(ChatMarkdown, { text: md, typography: 'prose', isStreaming: false })
      : jsx(CodeMarkdown, { isStreaming: false, mayGrow: false, typography: 'prose', smartQuotes: false, headingsUnder: 3, children: md });
    let crash;
    const root = createRoot(el, { onUncaughtError: e => { crash ??= e; }, onCaughtError: e => { crash ??= e; } });
    root.render(jsx(IntlProvider, { locale: 'en', messages: {}, onError: () => {}, children: node }));
    // The math code loads lazily on first use; wait until math shows up or time runs out.
    for (let t = 0; waitForMath && t < 100 && !crash && !el.querySelector('.katex, .katex-error'); t++) await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 300));
    // After a crash the app falls back to an older renderer, or to plain text: that's not what we check.
    if (crash || !el.querySelector('[data-alluvium]')) die(`the app's ${surface} renderer failed: ${crash?.stack ?? 'no output'}`);
    const copy = el.cloneNode(true);
    root.unmount();
    el.remove();
    return copy;
  }

  // Canary: math that must render if the pipeline is assembled right. Also loads the math plugins.
  async function canary(surface) {
    const el = await render('Canary $a^2$ inline.\n\n$$b^2$$\n', surface, true);
    const got = [...el.querySelectorAll('.katex annotation')].map(e => e.textContent.trim()).join(' ');
    if (got !== 'a^2 b^2') die(`canary rendered [${got}] in the ${surface} view; the pipeline no longer works`);
  }
  await canary('code');
  if (fresh) {
    // Everything checked out: save the index, replacing whatever older app versions left.
    for (const d of ls(cacheRoot)) if (d.endsWith('.json')) rmSync(join(cacheRoot, d), { force: true });
    mkdirSync(cacheRoot, { recursive: true });
    writeFileSync(indexPath, JSON.stringify(index));
  }

  async function check(text, surface) {
    if (!hasMath(text)) return { lines: ['ok: no math'], failed: false };
    if (surface === 'chat') await loadChat();
    const prose = proseOf(text);
    // Escaped \* and \_ outside math are meant to show; render them as look-alikes so the emphasis
    // check below doesn't take them for markers. They never pair, so nothing else changes.
    // Code blocks aren't math, and the chat view's code block needs app context jsdom lacks: blank
    // them out there, keeping the lines.
    if (surface === 'chat') text = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, m => m.replace(/[^\n]/g, ''));
    const el = await render(text.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]*\$)|\\([*_])/g,
      (m, keep, c) => keep ?? (c === '*' ? '\u2217' : '\uff3f')), surface, false);

    // Line breaks inside a paragraph are drawn as <br>, which has no text.
    el.querySelectorAll('br').forEach(e => e.replaceWith('\n'));
    const errors = [...el.querySelectorAll('.katex-error')];
    // The app's KaTeX shows an unknown command literally (e.g. "\notacommand" as plain text inside the
    // formula) instead of raising an error, so look for text runs that are just a \command.
    const tex = k => k.querySelector('annotation')?.textContent.trim() ?? k.textContent.trim();
    const unknown = [...el.querySelectorAll('.katex')].flatMap(k =>
      [...k.querySelectorAll('.katex-html .mord.text')].map(t => t.textContent.trim())
        .filter(t => /^\\[a-zA-Z]+$/.test(t)).map(cmd => [cmd, tex(k)]));
    const rendered = el.querySelectorAll('.katex').length - new Set(unknown.map(([, t]) => t)).size;
    const rest = el.cloneNode(true);
    rest.querySelectorAll('.katex, .katex-error, code, pre').forEach(e => e.remove());
    // Table cells run together in the text; keep them apart.
    rest.querySelectorAll('td, th').forEach(e => e.append(document.createTextNode(' ')));
    // Dollar amounts show as text, rightly: "$9.49 or $" (a closing $ never follows a space) and a
    // lone "$12" (a number with no closing $) aren't formulas left as text. With a ^ or a \, it's math.
    const isPrice = l => /^\$[^$\\^]*\s\$$/.test(l) || /^\$\d[^$]*$/.test(l);
    const leftover = (rest.textContent.match(/\$\$?[^$\n]+\$?\$?|\$\$|\\\(.+?\\\)|\\\[.+?\\\]|\\[a-zA-Z]{2,}/g) ?? [])
      .filter(l => !isPrice(l));
    // A rejected \(x\) shows as plain "(x)" (markdown eats the backslash), so it leaves no trace to find
    // above. Count each \(body\) / \[body\] whose "(body)" / "[body]" appears in the output more often
    // than the source has it written plainly.
    const count = (s, sub) => s.split(sub).length - 1;
    const bare = s => s.replace(/\\([()[\]])/g, '$1').replace(/\\,/g, ',');  // markdown's escape handling
    // Formulas that rendered aren't in the output's text, so leave them out of the source too, or the
    // "(x)" of a rendered $f(x)$ would hide an \(x\). Both are in document order.
    let unrendered = prose, from = 0;
    for (const k of el.querySelectorAll('.katex')) {
      const re = new RegExp(`(?:\\$\\$?|\\\\[(\\[])\\s*${escapeRe(tex(k))}\\s*(?:\\$\\$?|\\\\[)\\]])`, 'g');
      re.lastIndex = from;
      const m = re.exec(unrendered);
      if (m) { unrendered = `${unrendered.slice(0, m.index)} ${unrendered.slice(re.lastIndex)}`; from = m.index; }
    }
    const plainProse = unrendered.replace(/\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/g, '');
    const seen = new Set();
    for (const m of prose.matchAll(/\\(\()([\s\S]+?)\\\)|\\(\[)([\s\S]+?)\\\]/g)) {
      const open = m[1] ?? m[3], shown = bare(open + (m[2] ?? m[4]) + (open === '(' ? ')' : ']'));
      if (seen.has(shown)) continue;
      seen.add(shown);
      const extra = count(rest.textContent, shown) - count(bare(plainProse), shown);
      for (let k = 0; k < extra; k++) leftover.push(m[0]);
    }

    // Emphasis markers left visible. A __ inside a word, as in a file name, isn't one.
    const shown = el.cloneNode(true);
    shown.querySelectorAll('.katex').forEach(k => k.replaceWith(`$${tex(k)}$`));
    shown.querySelectorAll('code, pre').forEach(e => e.remove());
    const flat = shown.textContent.replace(/\s+/g, ' ');
    const emphasis = [];
    let end = -1;
    for (const m of flat.matchAll(/\*\*|(?<!\w)__|__(?!\w)/g)) {
      if (m.index < end) continue;
      end = m.index + 40;
      emphasis.push(flat.slice(Math.max(0, m.index - 20), end).trim());
    }

    const lines = [
      ...errors.map(e => `FAIL  KaTeX error in ${e.textContent.trim()}: ${(e.getAttribute('title') ?? '').replace(/^ParseError: KaTeX parse error: /, '').split('\n')[0]}`),
      ...unknown.map(([cmd, t]) => `FAIL  unknown command ${cmd} shown literally in ${t}`),
      ...leftover.map(s => `FAIL  shown as text: ${s}`),
      ...emphasis.map(s => `FAIL  emphasis shown as text: ${s}`),
    ];
    const failed = lines.length;
    lines.push(failed ? `${failed} failed, ${rendered} rendered` : `ok: ${rendered} rendered`);
    return { lines, failed: failed > 0 };
  }
  return { check };
}

// jsdom: the repo's own node_modules in a dev checkout, else the data folder (installed there once).
// Only these exact folders count: Node's normal lookup would also take a jsdom of any version from
// a parent folder, such as the user's home. In a clone, jsdom sits at the repository root, three
// levels up, recognized by this project's package.json.
function loadJsdom() {
  const req = createRequire(import.meta.url);
  const root = join(here, '..', '..', '..');
  let isRepo = false;
  try { isRepo = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name === 'claude-latex-check'; } catch {}
  for (const base of [...(isRepo ? [root] : []), here, dataDir]) {
    const pkg = join(base, 'node_modules', 'jsdom');
    if (existsSync(join(pkg, 'package.json'))) return req(pkg);
  }
  mkdirSync(dataDir, { recursive: true });
  console.error('claude-latex-check: installing jsdom into the data folder (one time)...');
  const r = spawnSync('npm', ['install', '--prefix', dataDir, '--no-audit', '--no-fund', '--silent', 'jsdom@24.1.3'],
    { stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' });
  if (r.status !== 0) die(`couldn't install jsdom into ${dataDir} (npm exit ${r.status})`);
  return req(join(dataDir, 'node_modules', 'jsdom'));
}
