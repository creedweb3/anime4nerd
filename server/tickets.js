// Anonymous tickets: one secret code per report (and per uninstall answer with a note), and the
// conversation about it. Shared by /api/send, /api/tickets, /api/reply and /admin.
//
// The code is the only key to a ticket: whoever has it can read and write the conversation. It is
// shown once, on the thank-you screen, and never stored: KV keeps only "tk:<SHA-256 of the code>",
// whose value is the answer's key. A code has 60 random bits (12 Crockford base-32 characters),
// far too many to guess at KV's read rate, so lookups are not counted (counting would cost writes).
//
// Keys, next to the answer "<kind>:<id>" and its admin mark "mark:<kind>:<id>":
//   tk:<sha256 hex>        value: the answer key
//   msgu:<kind>:<id>       the reporter's messages, value {"m":[{t,at,ts,s?}]}, metadata {n, ts}
//   msga:<kind>:<id>       our messages, same shape; ours may also carry e (when last edited, ms),
//                          and an unsent one is kept as {x:1,at,ts} so later numbers don't shift
//                          Each side's value may also hold r, that side's reactions to the other
//                          side's messages: {"a3":"heart"} (the reporter on our 3rd message) or
//                          {"u2":"up","u0":"check"} (us on their 2nd message, or u0: their report),
//                          and the reporter's holds q {d, n}: reactions written that day (a cap)
//   seen:<kind>:<id>       metadata {ts}: when the reporter last read the ticket
//   rshot:<id>:<k>:<i>     JPEG i (1-3) of the reporter's k-th message (60-day TTL)
//   ashot:<id>:<k>:<i>     JPEG i (1-3) of our k-th message (60-day TTL), shown via /api/shot
// Each side writes only its own key, and reading never rewrites a message key: KV has no
// compare-and-swap, so a shared key would let one writer replace the other's newer copy.
// "at" is the minute shown on screen; "ts" (milliseconds) orders the two sides.
//
// Nothing here touches KV: callers read and write, so their own error handling applies.

// Crockford base 32: no I, L, O or U, so a code read aloud or typed by hand survives.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const GROUP = `[${ALPHABET}]{4}`;
const CODE = new RegExp(`^A4N-${GROUP}-${GROUP}-${GROUP}$`);

export const MAX_MSGS = 50; // per ticket, both sides together
export const MAX_REPORTER_TEXT = 1000;
export const MAX_ADMIN_TEXT = 2000;
export const STATUSES = ['open', 'progress', 'needinfo', 'done', 'wontfix', 'cantfix'];

export function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = [...bytes].map((b) => ALPHABET[b & 31]).join('');
  return `A4N-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

// The code as typed or pasted (any case, spaces, the whole /r/ link, O for 0, I or L for 1), or null.
export function normCode(value) {
  if (typeof value !== 'string' || value.length > 200) return null;
  const tail = value.trim().split('/').pop().toUpperCase().replace(/\s+/g, '');
  const [prefix, ...groups] = tail.split('-');
  if (prefix !== 'A4N') return null;
  const code = `A4N-${groups.map((g) => g.replace(/O/g, '0').replace(/[IL]/g, '1')).join('-')}`;
  return CODE.test(code) ? code : null;
}

export async function ticketKey(code) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`a4n-ticket|${code}`));
  return `tk:${[...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

// The admin mark of one answer, from its mark metadata or an old "done:" key.
export function markOf(meta, isDone) {
  return {
    status: STATUSES.includes(meta?.s) ? meta.s : isDone ? 'done' : 'open',
    star: meta?.st === 1,
    archived: meta?.a === 1,
    since: typeof meta?.at === 'string' ? meta.at.slice(0, 17) : '',
  };
}

// Mark metadata for a mark; null when it is back to all defaults (the key can then be deleted).
export function markMetadata({ status, star, archived, since }, memo) {
  if (status === 'open' && !star && !archived && !memo) return null;
  return { s: status, ...(star ? { st: 1 } : {}), ...(archived ? { a: 1 } : {}), ...(since ? { at: since } : {}) };
}

// One side's messages from its stored value; anything unreadable counts as none.
export function sideFrom(raw, f) {
  if (raw === null || raw === undefined) return [];
  try {
    const m = JSON.parse(raw)?.m;
    if (!Array.isArray(m)) return [];
    // k is the stored position, which names the message's screenshots; unsent ones keep theirs.
    return m.map((x, i) => {
      if (!x || typeof x.at !== 'string' || !Number.isFinite(x.ts)) return null;
      if (x.x === 1) return { f, t: '', at: x.at, ts: x.ts, k: i + 1, gone: true };
      if (typeof x.t !== 'string') return null;
      return { f, t: x.t, at: x.at, ts: x.ts, k: i + 1, ...(Number.isInteger(x.s) && x.s > 0 ? { s: Math.min(x.s, 3) } : {}), ...(Number.isFinite(x.e) ? { e: x.e } : {}) };
    }).filter(Boolean);
  } catch {
    return [];
  }
}

// Reactions: one per side per message; a new one replaces the old, '' takes it back.
export const REACTIONS = ['up', 'heart', 'check', 'smile', 'yay'];
export const REACTIONS_PER_TICKET_PER_DAY = 30; // the reporter's, each one KV write

// What a side's value keeps besides its messages: its reactions (r) and the reporter's daily count (q).
export function sideExtras(raw) {
  if (raw === null || raw === undefined) return {};
  try {
    const { r, q } = JSON.parse(raw) ?? {};
    const out = {};
    if (r && typeof r === 'object' && !Array.isArray(r)) {
      const kept = Object.entries(r).filter(([to, x]) => /^[au]\d{1,2}$/.test(to) && REACTIONS.includes(x));
      if (kept.length) out.r = Object.fromEntries(kept);
    }
    if (q && typeof q.d === 'string' && Number.isInteger(q.n)) out.q = { d: q.d, n: q.n };
    return out;
  } catch {
    return {};
  }
}

// The extras after setting (or, with '', taking back) one reaction.
export function withReaction(extras, to, x) {
  const r = { ...extras.r };
  if (x) r[to] = x;
  else delete r[to];
  const { r: _old, ...rest } = extras;
  return Object.keys(r).length ? { ...rest, r } : rest;
}

const stored = ({ t, at, ts, s, e, gone }) => (gone ? { x: 1, at, ts } : { t, at, ts, ...(s ? { s } : {}), ...(e ? { e } : {}) });

// The value and metadata to store for one side. n counts every slot (unsent ones too, so the
// thread cap and message numbers hold); ts is the newest message still shown.
// extras (sideExtras) ride along unchanged: rewriting messages never drops reactions.
export function sideValue(side, extras = {}) {
  const live = side.filter((m) => !m.gone);
  return { value: JSON.stringify({ m: side.map(stored), ...(extras.r ? { r: extras.r } : {}), ...(extras.q ? { q: extras.q } : {}) }), metadata: { n: side.length, ts: live.length ? Math.max(...live.map((m) => m.ts)) : 0 } };
}

// The value and metadata to store after adding one message to a side.
export const withMessage = (side, msg, extras) => sideValue([...side, msg], extras);

// Each message with the other side's reaction to it (rx). uR/aR: the reporter's and our reactions.
export const withReactions = (msgs, uR = {}, aR = {}) =>
  msgs.map((m) => {
    const rx = m.f === 'a' ? uR[`a${m.k}`] : aR[`u${m.k}`];
    return rx ? { ...m, rx } : m;
  });

// Both sides in time order (the reporter's first on a tie: they wrote what we answered).
export function merged(mine, ours) {
  return [...mine, ...ours].filter((m) => !m.gone).sort((a, b) => a.ts - b.ts || (a.f === b.f ? a.k - b.k : a.f === 'u' ? -1 : 1));
}

// Our messages the reporter has not read: newer than their last visit and their last message.
export function unseenCount(ours, mineTs, seenTs) {
  const read = Math.max(Number(mineTs) || 0, Number(seenTs) || 0);
  return ours.filter((m) => !m.gone && m.ts > read).length;
}

// The same from list metadata alone (admin list): whether our latest message was read.
export function threadSummary(uMeta, aMeta, seenMeta) {
  const nu = Number.isInteger(uMeta?.n) ? uMeta.n : 0;
  const na = Number.isInteger(aMeta?.n) ? aMeta.n : 0;
  if (!nu && !na) return null;
  const uts = Number(uMeta?.ts) || 0;
  const ats = Number(aMeta?.ts) || 0;
  return { n: nu + na, last: uts >= ats && nu ? 'u' : 'a', seen: !na || Math.max(uts, Number(seenMeta?.ts) || 0) >= ats };
}

// Messages as clients see them: who, text, minute, screenshot count, for our messages the number
// /api/shot and /api/react need; e: 1 marks one we edited, rx the other side's reaction.
export const shown = (msgs) => msgs.map(({ f, t, at, s, k, e, rx }) => ({ f, t, at, ...(s ? { s } : {}), ...(f === 'a' ? { k } : {}), ...(e ? { e: 1 } : {}), ...(rx ? { rx } : {}) }));

// What the reporter sees: their own answer, the status, and the conversation. Never the private note.
// noteRx: our reaction to their report itself.
export function publicView(code, answerRaw, mark, msgs, unseen, noteRx) {
  let a = {};
  try {
    a = JSON.parse(answerRaw) ?? {};
  } catch { /* an unreadable answer still shows its status and messages */ }
  const kind = a.kind === 'uninstall' ? 'uninstall' : a.type === 'idea' ? 'idea' : 'bug';
  return {
    code,
    type: kind,
    at: typeof a.at === 'string' ? a.at.slice(0, 17) : '',
    v: typeof a.v === 'string' ? a.v.slice(0, 20) : '',
    b: a.b === 'chrome' || a.b === 'firefox' ? a.b : '',
    ...(typeof a.subject === 'string' && a.subject ? { subject: a.subject.slice(0, 80) } : {}),
    note: typeof a.note === 'string' ? a.note.slice(0, 2000) : '',
    shots: Number.isInteger(a.shots) ? Math.min(Math.max(a.shots, 0), 3) : 0,
    status: mark.status,
    since: mark.since,
    closed: mark.archived,
    msgs: shown(msgs),
    ...(noteRx ? { noteRx } : {}),
    unseen,
  };
}
