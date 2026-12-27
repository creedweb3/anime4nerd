// POST /api/react: the reporter reacts to one of our messages on their ticket, from the /tickets page.
//
// Body: {"code", "to": "a<k>", "r": "up" | "heart" | "check" | "smile" | "yay" | ""}. One reaction
// per message: a new one replaces the old, "" takes it back. Stored with the reporter's own
// messages (msgu:), the only key written, and it does not count as a message or a read.
// No Turnstile: the code is the key (server/tickets.js), and a tap must feel instant. Each ticket
// takes at most REACTIONS_PER_TICKET_PER_DAY, counted in the same write, so no extra KV writes.
import { Rejected, kvCall, logOutcome, readCapped, reply } from './send.js';
import { REACTIONS, REACTIONS_PER_TICKET_PER_DAY, markOf, normCode, sideExtras, sideFrom, sideValue, ticketKey, withReaction } from '../../server/tickets.js';

const MAX_BODY = 512;

const reject = (status, code) => {
  throw new Rejected(status, code);
};

function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject(400, 'bad_body');
  for (const k of Object.keys(input)) if (!['code', 'to', 'r'].includes(k)) reject(400, 'unknown_field');
  const code = normCode(input.code);
  if (!code) reject(400, 'bad_code');
  if (typeof input.to !== 'string' || !/^a\d{1,2}$/.test(input.to)) reject(400, 'bad_message');
  if (input.r !== '' && !REACTIONS.includes(input.r)) reject(400, 'bad_reaction');
  return { code, to: input.to, r: input.r };
}

export async function handle(request, env) {
  try {
    if (!env.FEEDBACK) reject(503, 'not_configured');
    const url = new URL(request.url);
    if (request.headers.get('origin') !== url.origin) reject(403, 'bad_origin');
    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) reject(415, 'bad_type');
    let input;
    try {
      input = JSON.parse(await readCapped(request, MAX_BODY));
    } catch (e) {
      if (e instanceof Rejected) throw e;
      reject(400, 'bad_json');
    }
    const { code, to, r } = validate(input);

    const kv = env.FEEDBACK;
    const key = await kvCall(async () => kv.get(await ticketKey(code)));
    if (!key) reject(404, 'unknown');
    const [answer, mark, done, mine, ours] = await Promise.all([
      kvCall(() => kv.get(key)),
      kvCall(() => kv.getWithMetadata(`mark:${key}`)),
      kvCall(() => kv.get(`done:${key}`)),
      kvCall(() => kv.getWithMetadata(`msgu:${key}`)),
      kvCall(() => kv.get(`msga:${key}`)),
    ]);
    if (answer === null) reject(404, 'gone');
    if (markOf(mark.metadata, done !== null).archived) reject(403, 'closed');
    const k = Number(to.slice(1));
    if (!sideFrom(ours, 'a').some((m) => m.k === k && !m.gone)) reject(404, 'no_message');

    const extras = sideExtras(mine.value);
    if ((extras.r?.[to] ?? '') === r) return reply(200, { ok: true }); // nothing changes: no write
    const day = new Date().toISOString().slice(0, 10);
    const n = extras.q?.d === day ? extras.q.n : 0;
    if (n >= REACTIONS_PER_TICKET_PER_DAY) reject(429, 'rate_limited');
    // The messages and their metadata stay as they were: a reaction is not a message.
    const next = sideValue(sideFrom(mine.value, 'u'), { ...withReaction(extras, to, r), q: { d: day, n: n + 1 } });
    await kvCall(() => kv.put(`msgu:${key}`, next.value, { metadata: mine.metadata ?? next.metadata }));
    return reply(200, { ok: true });
  } catch (e) {
    if (e instanceof Rejected) {
      logOutcome(e.status, e.message);
      return reply(e.status, { ok: false, error: e.message });
    }
    logOutcome(500, `error:${e?.name ?? 'Error'}`);
    return reply(500, { ok: false, error: 'error' });
  }
}

export const onRequestPost = ({ request, env }) => handle(request, env);
