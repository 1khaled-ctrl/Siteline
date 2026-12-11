// Makes Luna's fixed lines (apps/web/src/lunaLines.ts: her greeting, her goodbye and the search's progress lines) into
// MP3 files under apps/web/public/luna/, with an index (lines.json), so the site plays them at once and spends no voice
// quota on them. Commit the folder afterwards.
//
// Usage, from apps/web:
//   node scripts/luna-voice-lines.mjs [speak-url] [--max-chars N]
//
// - speak-url: the /api/speak to ask, as the browser does; no key is needed. Defaults to the live site,
//   https://siteline-a1a.pages.dev/api/speak. The files come out in whichever voice that site speaks in, so run it
//   against the site whose voice they should match.
// - --deepgram instead of a URL: asks Deepgram's Aura 2 "luna" directly with the key in the environment variable
//   DEEPGRAM_API_KEY (never printed or written anywhere).
// - --max-chars N: stops after about N characters, keeping what it has made. Lines go in order of importance (greeting
//   first). Lines already made in the same voice are kept and not made again, so a later run finishes the set.
//
// Every voice service has a small free allowance: the whole set is about 1,300 characters (29 lines).
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const outDir = here('../public/luna/');
const args = process.argv.slice(2);
const maxAt = args.indexOf('--max-chars');
const maxChars = maxAt >= 0 ? Number(args[maxAt + 1]) : Number.POSITIVE_INFINITY;
const deepgram = args.includes('--deepgram');
const speakUrl = args.find((a) => /^https?:\/\//.test(a)) ?? 'https://siteline-a1a.pages.dev/api/speak';
const DEEPGRAM_URL = 'https://api.deepgram.com/v1/speak?model=aura-2-luna-en&encoding=mp3';

const { module: lines } = await runnerImport(here('../src/lunaLines.ts'));
const wanted = lines.fixedLines();

/** One line's MP3 and its voice, or an error message without any key or response body in it. */
async function make(words) {
  const res = deepgram
    ? await fetch(DEEPGRAM_URL, {
        method: 'POST',
        headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY ?? ''}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: words }),
      })
    : await fetch(speakUrl, {
        method: 'POST',
        headers: { Origin: new URL(speakUrl).origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: words }),
      });
  if (!res.ok || !(res.headers.get('Content-Type') ?? '').startsWith('audio/')) {
    return { error: `${res.status} ${res.headers.get('Content-Type') ?? ''}`.trim() };
  }
  const voice = deepgram ? 'aura' : res.headers.get('X-Luna-Voice') === 'cartesia' ? 'cartesia' : 'aura';
  return { bytes: Buffer.from(await res.arrayBuffer()), voice };
}

if (deepgram && !process.env.DEEPGRAM_API_KEY) {
  console.error('Set DEEPGRAM_API_KEY in the environment first (it is never printed).');
  process.exit(1);
}

await mkdir(outDir, { recursive: true });
const before = await readFile(`${outDir}lines.json`, 'utf8')
  .then((t) => JSON.parse(t))
  .catch(() => null);
const index = { voice: before?.voice ?? null, lines: {} };
let spent = 0;
let made = 0;
for (const words of wanted) {
  const key = lines.lineKey(words);
  if (before?.lines?.[key] === words) {
    index.lines[key] = words;
    continue;
  }
  if (spent + words.length > maxChars) break;
  const out = await make(words);
  if (out.error) {
    console.error(`Stopped: the voice answered ${out.error}. Kept the ${made} line(s) made so far.`);
    break;
  }
  if (index.voice && out.voice !== index.voice) {
    console.error(`Stopped: this voice is ${out.voice}, the lines already made are ${index.voice}.`);
    console.error('Delete apps/web/public/luna/ to make them all again in one voice.');
    break;
  }
  index.voice = out.voice;
  await writeFile(`${outDir}${key}.mp3`, out.bytes);
  index.lines[key] = words;
  spent += words.length;
  made++;
}

// Files for lines that no longer exist (their words changed) go.
for (const file of await readdir(outDir)) {
  if (file.endsWith('.mp3') && !index.lines[file.slice(0, -4)]) await rm(`${outDir}${file}`);
}
if (index.voice) await writeFile(`${outDir}lines.json`, `${JSON.stringify(index, null, 2)}\n`);
const have = Object.keys(index.lines).length;
console.log(
  `${made} line(s) made (${spent} characters); ${have} of ${wanted.length} ready, in the ${index.voice} voice.`,
);
