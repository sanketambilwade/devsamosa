#!/usr/bin/env node
/*
 * set-viewer-password.js — a read-only sign-in to the REAL board.
 *
 *   node set-viewer-password.js          set or change the viewer password
 *   node set-viewer-password.js --off    remove viewer sign-in from this build
 *
 * A viewer sees the team's real board on the Reports tab only, and can copy a
 * report for Teams or download it as Excel. Nothing else.
 *
 * It needs a SECOND GitHub token: fine-grained, only the data repository,
 * Contents: Read-only. GitHub then refuses every write made with it, whatever
 * the page does. This script tries a harmless write with the token and refuses
 * it if the write goes through.
 *
 * The token is sealed under the viewer password into one line of index.html,
 * `const GHREAD=...;`. The team password (GHENC) and the guest password (GHVIEW)
 * are not touched.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const FILE = path.join(__dirname, 'index.html');
const API = process.env.GH_API || 'https://api.github.com';   /* the harness points this at a fake */
const ITERATIONS = 600000;
const OFF = process.argv.includes('--off');

/* The same word list as the other two scripts. Seven words, 52 bits, like the team password:
   this blob holds a real token, and reading the board is worth something to somebody. */
const WORDS = ('able acorn amber anchor apple arrow autumn badge bamboo basket beacon birch ' +
  'bishop bloom bottle branch bridge bronze butter cactus candle canvas canyon carbon castle ' +
  'cedar cherry cinder circle citrus cloud clover cobalt copper coral cotton cradle crater ' +
  'crimson crystal cypress daisy dagger dawn delta denim desert diamond dolphin domino ember ' +
  'emerald falcon fable feather fennel fiddle flame flint forest fossil garnet ginger glacier ' +
  'granite gravel harbor hazel helix hollow indigo ivory jasmine jasper jungle juniper kettle ' +
  'lagoon lantern lattice lemon lichen lilac linen lotus lumber magnet mango maple marble ' +
  'marigold meadow mellow meteor mint mirror monsoon mosaic myrtle nectar nickel noble ' +
  'nutmeg oasis olive onyx opal orbit orchid osprey otter paisley pebble pepper pewter ' +
  'pigment pillar pine pistachio pollen poplar prairie prism pumpkin quarry quartz quiver ' +
  'radish rapid raven ribbon ripple river rosemary rust saffron sage salmon sandal sapphire ' +
  'satin scarlet sequoia shadow shale silver slate solar sorrel spruce stellar sterling ' +
  'stone summit sunset syrup tamarind tangent teal tender thistle thunder timber topaz ' +
  'torch trellis tulip tundra turquoise umber valley velvet vermilion violet walnut willow ' +
  'wicker wisp yarrow zephyr zenith').split(/\s+/);
const makePass = () => { const p = new Set();
  while (p.size < 7) p.add(WORDS[crypto.randomInt(0, WORDS.length)]);
  return [...p].join('-'); };

/* From a terminal, with the token typed hidden. From a pipe, read the lines directly: node's
   readline answers the first question and then hangs, and the pipe is how this gets tested. */
const TTY = Boolean(process.stdin.isTTY);
let rl = null, masking = false, prompt = '', piped = null, pipeAt = 0;
if (TTY) {
  rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = s => {
    if (!masking) return process.stdout.write(s);
    if (s.includes('\n')) process.stdout.write('\n');
    else if (s.startsWith(prompt)) process.stdout.write(prompt);
  };
} else { try { piped = fs.readFileSync(0, 'utf8').split(/\r?\n/); } catch (e) { piped = []; } }
const closeInput = () => { if (rl) rl.close(); };
const ask = (q, hidden) => {
  if (!TTY) { const a = (piped[pipeAt++] || '').trim(); process.stdout.write(q + '\n'); return Promise.resolve(a); }
  return new Promise(res => { masking = Boolean(hidden); prompt = q;
    rl.question(q, a => { masking = false; res(a.trim()); }); });
};
/* thrown, not process.exit(): on Windows, exiting with fetch's connection still open trips a
   libuv assertion and the script dies with a crash dump instead of the message */
const die = (...lines) => { throw new Error(lines.join('\n')); };

const seal = (secret, obj) => {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(secret, salt, ITERATIONS, 32, 'sha256');
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  /* the auth tag is appended to the ciphertext, which is what WebCrypto expects on the way back */
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()]);
  return JSON.stringify({ salt: salt.toString('base64'), iv: iv.toString('base64'),
    ct: ct.toString('base64'), it: ITERATIONS });
};

/* Would this password also open one of the other two blobs? The app tries team, then guest,
   then viewer, so a shared password would never reach this one. GCM throws on a wrong key. */
function opens(html, name, pass) {
  const m = html.match(new RegExp('^const ' + name + '=(\\{.*\\});$', 'm'));
  if (!m) return false;
  try {
    const b = JSON.parse(m[1]);
    const key = crypto.pbkdf2Sync(pass, Buffer.from(b.salt, 'base64'), b.it || ITERATIONS, 32, 'sha256');
    const raw = Buffer.from(b.ct, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(b.iv, 'base64'));
    d.setAuthTag(raw.slice(raw.length - 16));
    Buffer.concat([d.update(raw.slice(0, raw.length - 16)), d.final()]);
    return true;
  } catch (e) { return false; }
}

(async () => {
  if (!fs.existsSync(FILE)) { console.error('No index.html next to this script.'); process.exit(1); }
  const html = fs.readFileSync(FILE, 'utf8');
  if (!/^const GHREAD=.*;$/m.test(html)) die('Could not find the "const GHREAD=...;" line in index.html.');

  if (OFF) {
    fs.writeFileSync(FILE, html.replace(/^const GHREAD=.*;$/m, 'const GHREAD=null;'), 'utf8');
    console.log('\nViewer sign-in removed from index.html. Commit and push to take it off the');
    console.log('live app, then delete the read-only token on GitHub.');
    closeInput(); return;
  }

  console.log('\nViewer sign-in');
  console.log('A password for people who should see the real reports and change nothing.');
  console.log('It needs a read-only GitHub token — see GITHUB-SETUP.md, "Read-only viewers".\n');

  const repo = await ask('Data repository (owner/name): ');
  const m = /^([\w.-]+)\/([\w.-]+)$/.exec(repo);
  if (!m) die('Write it as owner/name, the same repository the team password uses.');
  const token = await ask('Read-only GitHub token (input hidden): ', true);
  if (token.length < 20) die('That token looks too short.');

  const gh = (p, opt = {}) => fetch(`${API}/repos/${m[1]}/${m[2]}${p}`, { ...opt,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json' } });

  process.stdout.write('\nChecking the token can read the board... ');
  const r = await gh('');
  if (!r.ok) die(`failed (HTTP ${r.status}).`, r.status === 404 ? 'No such repository, or the token cannot see it.'
    : r.status === 401 ? 'The token was rejected — it may have expired.' : '');
  const info = await r.json();
  const branch = info.default_branch || 'main';
  const head = await gh(`/git/ref/heads/${branch}`);
  if (!head.ok) die(`failed (HTTP ${head.status}).`, 'The token can see the repository but not its files.',
    'Give it Repository permissions → Contents: Read-only.');
  console.log('ok');

  /* The one thing that matters: GitHub must refuse this token a write. Creating a git blob is
     a write that needs Contents: write and changes nothing anybody can see — a blob no commit
     points at is never shown and is cleaned up by GitHub. */
  process.stdout.write('Checking the token cannot change it... ');
  const w = await gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: 'read-only check', encoding: 'utf-8' }) });
  if (w.ok) die('REFUSED.', 'That token can WRITE to the board. Anyone with the viewer password could take it',
    'out of the page and change your data. Make a new fine-grained token with',
    'Contents: Read-only, and delete this one if you made it for viewers.');
  if (![401, 403, 404].includes(w.status)) die(`could not tell (HTTP ${w.status}). Try again in a minute.`);
  console.log('ok — read-only');

  const suggested = makePass();
  console.log('\nSuggested viewer password:  ' + suggested);
  const typed = await ask('Press Enter to use it, or type your own: ');
  const pass = typed || suggested;
  if (pass.length < 12) die('Too short. The sealed token is published in index.html, so the password is',
    'the whole of the protection — twelve characters is the floor.');
  if (opens(html, 'GHENC', pass)) die('That is the team password. Viewers would get full access.');
  if (opens(html, 'GHVIEW', pass)) die('That is the guest password. Viewers would land on the sample board.');

  const out = html.replace(/^const GHREAD=.*;$/m, ('const GHREAD=' +
    seal(pass, { owner: m[1], repo: m[2], branch, token }) + ';').replace(/\$/g, '$$$$'));
  const line = n => s => (s.match(new RegExp('^const ' + n + '=.*;$', 'm')) || [''])[0];
  if (line('GHENC')(out) !== line('GHENC')(html) || line('GHVIEW')(out) !== line('GHVIEW')(html))
    die('ABORT: another password line changed. Nothing written.');
  if (out.includes(token)) die('ABORT: the raw token ended up in the file. Nothing written.');
  fs.writeFileSync(FILE, out, 'utf8');

  console.log('\n  VIEWER PASSWORD:  ' + pass);
  console.log('\nWritten into index.html. Commit and push, then send people the link and that');
  console.log('password. They see Reports only and can copy it for Teams or download Excel.');
  console.log('\nTo cut everyone off: delete the token on GitHub. To change the password, run');
  console.log('this again. To remove viewer sign-in:  node set-viewer-password.js --off');
  closeInput();
})().catch(e => { console.error('\n' + (e && e.message || e)); closeInput(); process.exitCode = 1; });
