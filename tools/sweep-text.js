/* =============================================================================
   Matching and redaction for the daily sweep
   -----------------------------------------------------------------------------
   Kept apart from tools/sweep.js so that tools/check.js can run the same code
   against fixed lines on every push. sweep.js fetches when it is loaded, so it
   cannot be required for a test.

   Two things live here.

   A CASE NUMBER IS MATCHED WITH ITS CASE TYPE. Until 9 December 2026 the
   watchlist carried "917/2026" on its own, and on 8 December it matched
   "CS(OS)-917/2026", a civil suit between two private parties that has nothing
   to do with W.P.(C) 917/2026. A Delhi High Court cause list holds hundreds of
   numbers ending in /2026, so a bare number matches some other case most days.
   A term that ends in number/year is now matched only with the letters written
   before it, and the cause list's own formatting between them (dots, brackets,
   hyphens, spaces) is allowed: "W.P.(C) 917/2026" matches "W.P.(C)-917/2026"
   and "WP (C) 917 / 2026", and does not match "CS(OS)-917/2026" or
   "W.P.(CRL)-917/2026". A bare number/year is refused outright.

   AN EXCERPT CARRIES NO EMAIL ADDRESS OR PHONE NUMBER. The cause list prints
   each advocate's email address and mobile number beside the name, and the
   sweep's excerpts reprinted them into a public issue and into sweep.json,
   which is committed. The excerpt exists to show a person where to look in the
   document. It does not need anyone's contact details, so they are removed
   before anything is written. The fingerprint that decides whether a match
   changed is taken from the text as fetched, so removing them does not make
   every listing look new.
   ========================================================================== */

'use strict';

/* A term that is only a number and a year: "917/2026". */
const BARE_CASE_NUMBER = /^\s*\d{1,6}\s*\/\s*\d{4}\s*$/;

/* A term that ends in number/year with letters before it: a case designation. */
const DESIGNATION = /^(.*[A-Za-z].*?)[\s.\-]*(\d{1,6})\s*\/\s*(\d{4})\s*$/;

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function compileTerm(term) {
  if (BARE_CASE_NUMBER.test(term)) {
    throw new Error(`"${term}" is a case number with no case type. ` +
      'It matches any case of that number, such as CS(OS)-917/2026 for W.P.(C) 917/2026. ' +
      'Write the full designation, for example "W.P.(C) 917/2026".');
  }
  const d = term.match(DESIGNATION);
  if (d) {
    const letters = d[1].match(/[A-Za-z]+/g);
    const sep = '[\\s.()\\[\\]\\-]*';
    const source = '(?<![A-Za-z0-9])' + letters.map(escape).join(sep) + sep +
      escape(d[2]) + '\\s*\\/\\s*' + escape(d[3]) + '(?!\\d)';
    return { term, re: new RegExp(source, 'i'), designation: true };
  }
  return { term, re: new RegExp(escape(term), 'i'), designation: false };
}

/* One excerpt per term. The finding is a pointer to go and look, not a
   substitute for reading the document. */
function matches(text, terms) {
  const found = [];
  for (const t of terms) {
    const c = typeof t === 'string' ? compileTerm(t) : t;
    const m = c.re.exec(text);
    if (!m) { continue; }
    const from = Math.max(0, m.index - 100);
    found.push({ term: c.term, snippet: text.slice(from, m.index + m[0].length + 160).trim() });
  }
  return found;
}

/* Email addresses, and phone numbers as the cause list and the press print
   them: a ten-digit mobile with or without +91 or 0 before it, a landline with
   its code ("011-23384193", "0124 4567890"), and a run of ten to thirteen
   digits, which is how a landline appears with the code run in
   ("1123384193"). Dates, case numbers written with a slash and the five-digit
   I.A. numbers are left alone. */
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONES = [
  /(?<![\w/])(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?![\w/])/g,
  /(?<![\w/])0\d{2,4}[\s-]\d{6,8}(?![\w/])/g,
  /(?<![\w/])\d{10,13}(?![\w/])/g
];

function redact(text) {
  if (typeof text !== 'string') { return text; }
  let out = text.replace(EMAIL, '[email removed]');
  for (const re of PHONES) { out = out.replace(re, '[phone removed]'); }
  return out;
}

/* What tools/check.js asks of every excerpt that has been written. */
function contactDetails(text) {
  const found = [];
  if (typeof text !== 'string') { return found; }
  for (const m of text.matchAll(EMAIL)) { found.push(m[0]); }
  for (const re of PHONES) { for (const m of text.matchAll(re)) { found.push(m[0]); } }
  return found;
}

module.exports = { compileTerm, matches, redact, contactDetails, BARE_CASE_NUMBER };
