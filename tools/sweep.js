#!/usr/bin/env node
/* =============================================================================
   The daily sweep
   -----------------------------------------------------------------------------
   Goes to the places a document about these incidents could appear: court
   listings, the Commission's press page, the parliamentary library, legal
   reporting, news: and reports what is new since yesterday.

   THE SWEEP NEVER WRITES A RECORD. It writes candidates and a dated log, and a
   person decides what becomes evidence and at what confidence. That is not
   caution for its own sake. Assigning a state means judging whether two sources
   are actually independent, and what a document does and does not establish;
   a feed that could set a state would be a route for laundering an unsourced
   claim into a fact, which is the one thing this archive exists to prevent.

   What it does record, every run, is that it looked. A search that finds
   nothing is a dated negative, and this archive treats those as findings:
   PROC-BIH-001 and LEG-010 are both absences with a date on them.

       node tools/sweep.js                 # human summary
       node tools/sweep.js --json          # machine-readable, to stdout
       node tools/sweep.js --json-file F   # machine-readable to F, summary to stdout
       node tools/sweep.js --date 2026-09-11
       node tools/sweep.js --no-write      # do not touch the log

   --json-file exists so the workflow can take both outputs from ONE run. It
   used to take them from two:

       node tools/sweep.js | tee sweep.txt
       node tools/sweep.js --no-write --json > sweep.json

   The first run records every item it saw in the log. The second run therefore
   sees no new item, and sweep.json, the file the workflow opens its issue
   from, is empty by construction. Every candidate was found by the run whose
   output went to a text file nobody reads, and the issue was opened from the
   run that could not find anything.

   It ran that way for ten days, 13 to 22 September 2026, reporting
   "0 candidate(s)" every morning while the seen-list grew by about fifteen
   items a day and the Supreme Court quashed every protest FIR in the country.
   Nothing errored. A job that cannot find anything and a quiet week look
   identical in the issue it files.
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { ROOT, load } = require('./archive');
const { compileTerm, matches, redact, contactDetails } = require('./sweep-text');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const noWrite = args.includes('--no-write');
const jsonFile = flag('--json-file');
const DATE = flag('--date') || new Date().toISOString().slice(0, 10);

const WATCHLIST = path.join(ROOT, 'tools/watchlist.json');
const LOG = path.join(ROOT, 'sourcemap/watch-log.json');
const KEEP_DAYS = 90;
const TIMEOUT_MS = 30000;

function flag(name) {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
}

/* --- fetching ------------------------------------------------------------- *
   A polite identified agent, one retry, and a timeout. Everything here is a
   public page; nothing is fetched that a person could not open. */

async function fetchTarget(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      const res = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'WhoGaveTheOrder.in daily sweep (+https://www.whogavetheorder.in/about.html)',
          'Accept': '*/*'
        }
      });
      clearTimeout(timer);
      const buffer = Buffer.from(await res.arrayBuffer());
      return { ok: res.ok, status: res.status, buffer };
    } catch (err) {
      if (attempt) { return { ok: false, status: 0, error: err.message, buffer: Buffer.alloc(0) }; }
      await new Promise(r => setTimeout(r, 2000));
    }
  }
}

/* --- extraction ----------------------------------------------------------- */

function textFromHtml(buffer) {
  return buffer.toString('utf8')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* Feeds are handled as items rather than as a blob, so a new article is
   reported once and never again. */
function itemsFromRss(buffer) {
  const xml = buffer.toString('utf8');
  const items = [];
  const blocks = xml.split(/<item[\s>]/i).slice(1);
  for (const block of blocks) {
    const title = tag(block, 'title');
    const link = tag(block, 'link') || tag(block, 'guid');
    const date = tag(block, 'pubDate');
    if (title || link) { items.push({ title: clean(title), link: clean(link), date: clean(date) }); }
  }
  return items;
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
  return m ? m[1] : '';
}

function clean(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/* PDF text needs a reader. If one is not installed the sweep still works: it
   falls back to the checksum, which detects that the file changed without
   being able to say what matched. Saying which is which matters, so the
   finding records the method. */
function textFromPdf(buffer) {
  const tmp = path.join(require('os').tmpdir(), `sweep-${Date.now()}.pdf`);
  fs.writeFileSync(tmp, buffer);
  try {
    const out = execFileSync('python3', ['-c', `
import sys
sys.modules['cryptography'] = None
from pypdf import PdfReader
r = PdfReader(sys.argv[1])
print('\\n'.join((p.extract_text() or '') for p in r.pages))
`, tmp], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return { text: out.replace(/\s+/g, ' ').trim(), extracted: true };
  } catch (err) {
    return { text: '', extracted: false };
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* nothing to clean up */ }
  }
}

function sha(value) {
  return require('crypto').createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/* --- matching ------------------------------------------------------------- *
   matches() and redact() are in tools/sweep-text.js, where tools/check.js
   tests them: a case number matches only with its case type, and no excerpt
   carries an email address or a phone number. */

function expand(url, date) {
  const [Y, M, D] = date.split('-');
  return url
    .replace(/\{YYYY\}/g, Y).replace(/\{MM\}/g, M).replace(/\{DD\}/g, D)
    .replace(/\{DD\.MM\.YYYY\}/g, `${D}.${M}.${Y}`)
    .replace(/\{DDMMYYYY\}/g, `${D}${M}${Y}`);
}

/* --- the archive's own watch dates ---------------------------------------- *
   Terms come from the watchlist and from the records themselves, so a new
   incident or case number starts being watched without anyone remembering to
   update a list. */
/* A city or a state is not a search term. "New Delhi" matches every article
   filed from New Delhi and "Patna" matched a story about a job quota in the
   Patna High Court on the first run: a sweep that reports everything reports
   nothing. Only the specific sites are watched; the jurisdictions are already
   covered by the news queries in the watchlist, which pair them with a verb.

   Until 9 December 2026 that rule was a list of eight names written when the
   archive had three incidents. It now has more than ninety, in more than forty
   cities, and every city and state the list did not name became a term:
   Mumbai, Hyderabad, Bengaluru, Lucknow, Kolkata, West Bengal and Madhya
   Pradesh matched the Delhi High Court cause list or the NHRC page nearly
   every day, in advocates' addresses and party names. So the rule now reads
   the structure of the place field, which names the site first and the city
   last ("Jantar Mantar, New Delhi"): the last part of each place is the city or
   the state and is never a term, and a place that is a single name ("Patna",
   "Lucknow") is a city. States are named in full below, because a few places
   end in one ("Darbhanga, Bihar"), and then the part before the state is the
   town. TOWNS holds towns that sit first in a list of several, where the
   structure cannot tell, and NEIGHBOURHOODS holds residential areas that
   appear in addresses on the cause list (all five matched it on 8 December
   2026). After adding an incident in a new city, run
   `node tools/sweep.js --no-write` and read the count of watch terms it prints. */
const TOO_GENERIC = new Set([
  'delhi', 'new delhi', 'bihar', 'maharashtra', 'patna', 'india', 'union of india',
  'supreme court', 'high court', 'police'
]);
const STATES = new Set([
  'andhra pradesh', 'arunachal pradesh', 'assam', 'bihar', 'chhattisgarh', 'goa', 'gujarat',
  'haryana', 'himachal pradesh', 'jharkhand', 'karnataka', 'kerala', 'madhya pradesh',
  'maharashtra', 'manipur', 'meghalaya', 'mizoram', 'nagaland', 'odisha', 'punjab',
  'rajasthan', 'sikkim', 'tamil nadu', 'telangana', 'tripura', 'uttar pradesh',
  'uttarakhand', 'west bengal', 'andaman and nicobar islands', 'chandigarh',
  'dadra and nagar haveli and daman and diu', 'delhi', 'jammu and kashmir', 'ladakh',
  'lakshadweep', 'puducherry'
]);
const TOWNS = new Set(['mohali', 'shivamogga', 'harihar', 'ballia', 'islampur']);
const NEIGHBOURHOODS = new Set(['dadar', 'okhla', 'civil lines', 'ashok nagar', 'jamia nagar']);

function placeTerms(places) {
  const generic = new Set([...TOO_GENERIC, ...STATES, ...TOWNS, ...NEIGHBOURHOODS]);
  const parts = [];
  for (const place of places) {
    for (const group of place.split(';')) {
      const bits = group.split(',').map(b => b.trim().replace(/^and\s+/i, '')).filter(Boolean);
      if (!bits.length) { continue; }
      const last = bits[bits.length - 1].toLowerCase();
      generic.add(last);
      if (STATES.has(last) && bits.length > 1) { generic.add(bits[bits.length - 2].toLowerCase()); }
      parts.push(...bits.slice(0, -1));
    }
  }
  return [...new Set(parts.filter(p => p.length > 4 && !generic.has(p.toLowerCase())))];
}

function termsFromArchive(WGO) {
  const terms = new Set(placeTerms(WGO.model.incidents
    .map(inc => inc.place)
    .filter(place => place && !/to be established/i.test(place))));
  /* Case numbers as they are written in the records. */
  for (const e of WGO.model.publishedEvidence) {
    const text = `${e.title || ''} ${e.establishes || ''}`;
    for (const m of text.matchAll(/\bW\.P\.\s*\(?(?:CRL|C)\)?\.?\s*-?\s*\d{1,5}\/\d{4}/gi)) {
      terms.add(m[0].replace(/\s+/g, ' ').trim());
    }
  }
  return [...terms];
}

/* --- main ----------------------------------------------------------------- */

async function main() {
  const config = JSON.parse(fs.readFileSync(WATCHLIST, 'utf8'));
  const WGO = load();
  const terms = [...new Set([...(config.terms || []), ...termsFromArchive(WGO)])];
  /* Compiled once. A bare case number in the watchlist stops the run here
     rather than matching some other case on the cause list. */
  const compiled = terms.map(compileTerm);
  const log = fs.existsSync(LOG) ? JSON.parse(fs.readFileSync(LOG, 'utf8')) : { runs: [], seen: {} };
  log.seen = log.seen || {};

  const findings = [];
  const checked = [];

  for (const target of config.targets) {
    const url = expand(target.url, DATE);
    const res = await fetchTarget(url);
    const state = log.seen[target.id] || {};

    if (!res.ok) {
      /* A dated 404 on a cause list means nothing was listed that day, which is
         not a failure. Anything else is recorded as unreachable, with the date,
         because "we could not look" is different from "we looked and it was
         empty" and the archive should not blur them. */
      const expected404 = res.status === 404 && /\{/.test(target.url);
      checked.push({ id: target.id, url, status: res.status, outcome: expected404 ? 'nothing-published' : 'unreachable' });
      if (!expected404) {
        findings.push({
          kind: 'UNREACHABLE', target: target.id, label: target.label, url,
          detail: res.error || `HTTP ${res.status}`,
          note: 'Recorded rather than retried silently. If this persists the route needs replacing.'
        });
      }
      continue;
    }

    if (target.kind === 'rss') {
      const items = itemsFromRss(res.buffer);
      const seenLinks = new Set(state.items || []);
      /* First sight of a feed has no yesterday to compare with, so everything in
         it is "new" and the report would be a wall. The baseline run is capped
         and labelled; from the second run on, a finding is genuinely new. */
      const baseline = !state.items;
      const fresh = items.filter(i => i.link && !seenLinks.has(sha(i.link)));
      const allHits = fresh
        .map(i => ({
          item: i,
          /* A target whose URL is itself a search (the parliamentary library)
             has already filtered its feed: every new item is a result of the
             query, and its title ("Lok Sabha Debates") will not carry the
             phrase the full text matched. */
          hits: target.search ? [{ term: target.search }] : matches(`${i.title} ${i.link}`, compiled)
        }))
        .filter(x => x.hits.length);
      const hits = baseline ? allHits.slice(0, 8) : allHits;

      for (const { item, hits: h } of hits) {
        findings.push({
          kind: baseline ? 'BASELINE_ITEM' : 'NEW_ITEM', target: target.id, label: target.label,
          title: redact(item.title), url: item.link, date: item.date,
          terms: h.map(x => x.term),
          note: target.why
        });
      }
      if (baseline && allHits.length > hits.length) {
        findings.push({
          kind: 'BASELINE_TRIMMED', target: target.id, label: target.label,
          detail: `${allHits.length - hits.length} further matching item(s) in the first run were not listed. From tomorrow only genuinely new items are reported.`
        });
      }
      if (!noWrite) {
        log.seen[target.id] = {
          items: [...new Set([...(state.items || []), ...items.map(i => sha(i.link || i.title))])].slice(-800),
          lastChecked: DATE
        };
      }
      checked.push({ id: target.id, url, status: res.status, outcome: 'ok', items: items.length, matched: hits.length });
      continue;
    }

    /* html and pdf: report when the matched text changes. */
    let outcome = null;
    let text = '';
    let method = target.kind;
    if (target.kind === 'pdf') {
      const out = textFromPdf(res.buffer);
      text = out.text;
      method = out.extracted ? 'pdf-text' : 'pdf-checksum';
      if (!out.extracted) { text = sha(res.buffer); }
    } else {
      text = textFromHtml(res.buffer);
    }

    const hits = matches(text, compiled);
    const fingerprint = sha(hits.length ? hits.map(h => h.snippet).join('|') : text.slice(0, 20000));

    const firstSight = !state.fingerprint;
    if (hits.length && firstSight) {
      /* Nothing to compare against yet. The baseline is taken silently and
         reported as such in the outcome line, not as a finding. */
      outcome = 'baseline-taken';
    } else if (hits.length && fingerprint !== state.fingerprint) {
      findings.push({
        kind: 'CHANGED_MATCH', target: target.id, label: target.label, url,
        terms: hits.map(h => h.term),
        /* The excerpts are cut from the text with contact details already
           removed, so a number cannot survive half cut at the edge of an
           excerpt. The fingerprint above is taken from the text as fetched, so
           it still follows the document. */
        snippets: matches(redact(text), compiled).slice(0, 4).map(h => h.snippet.slice(0, 300)),
        method,
        note: target.why
      });
    } else if (!hits.length && state.fingerprint && fingerprint !== state.fingerprint) {
      outcome = 'changed-no-match';
    }

    if (!noWrite) { log.seen[target.id] = { fingerprint, lastChecked: DATE, method }; }
    checked.push({
      id: target.id, url, status: res.status, method,
      outcome: outcome || (hits.length ? 'matched' : 'no-match')
    });
  }

  const run = {
    date: DATE,
    targets: config.targets.length,
    findings: findings.length,
    outcomes: checked.reduce((acc, c) => { acc[c.outcome] = (acc[c.outcome] || 0) + 1; return acc; }, {})
  };

  if (!noWrite) {
    log.runs = [...(log.runs || []).filter(r => r.date !== DATE), run].slice(-KEEP_DAYS);
    fs.writeFileSync(LOG, JSON.stringify(log, null, 2) + '\n');
  }

  /* Last line of defence: nothing with an email address or a phone number in
     it is written to sweep.json, the log or the issue. A finding that still
     carries one stops the run, which is louder than publishing it. */
  for (const f of findings) {
    const leaked = [f.title, f.detail, ...(f.snippets || [])].flatMap(contactDetails);
    if (leaked.length) {
      throw new Error(`a finding from ${f.target} still carries ${leaked.length} contact detail(s) after redaction`);
    }
  }

  const payload = JSON.stringify({ run, findings, checked }, null, 2) + '\n';

  if (jsonFile) { fs.writeFileSync(jsonFile, payload); }

  if (asJson) {
    process.stdout.write(payload);
    return;
  }

  console.log(`Sweep ${DATE}: ${config.targets.length} targets, ${terms.length} watch terms.`);
  /* The item counts are printed because "the feed was empty" and "the feed was
     full and nothing matched" are the same line without them, and one of those
     is a broken route. */
  for (const c of checked) {
    const seen = c.items === undefined ? '' : `  ${c.items} item(s), ${c.matched} matched`;
    console.log(`  ${c.outcome.padEnd(18)} ${c.id}${seen}`);
  }
  if (!findings.length) {
    console.log('\nNothing new. The date is logged: a search that found nothing is a finding.');
    return;
  }
  console.log(`\n${findings.length} thing(s) to look at:\n`);
  for (const f of findings) {
    console.log(`· [${f.kind}] ${f.label}`);
    if (f.title) { console.log(`  ${f.title}`); }
    if (f.url) { console.log(`  ${f.url}`); }
    if (f.terms) { console.log(`  matched: ${f.terms.join(', ')}`); }
    if (f.detail) { console.log(`  ${f.detail}`); }
    console.log('');
  }
}

main().catch(err => { console.error('sweep failed:', err.message); process.exit(1); });
