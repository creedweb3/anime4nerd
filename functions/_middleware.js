// The site lives at anime4nerd.com. Visits to the old address (anime4nerd.pages.dev, which
// extension 1.6.0 and older still link to) and to www are sent there, keeping the path, query and
// fragment (/report?v=…, /r/<ticket>, /#changes). Preview deploys (<hash>.anime4nerd.pages.dev)
// stay put. Only GET and HEAD move: a POST to /api/* from a page still open on the old address
// keeps working.
//
// A page opened on the old address gets a tiny forwarding page instead of a bare 301: the ticket
// codes a browser saved there live in that address's localStorage, which anime4nerd.com cannot
// read, so the page passes them on in the fragment (#a4n-move=…, never sent to a server) and
// site/assets/tickets.js on the new address adds them to its own list.
export const SITE_HOST = 'anime4nerd.com';
const OLD_HOST = 'anime4nerd.pages.dev';
const WWW_HOST = 'www.anime4nerd.com';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Runs on the old address: reads its saved codes and forwards with them.
const FORWARD_JS = `(function () {
  var to = 'https://${SITE_HOST}' + location.pathname + location.search;
  var h = location.hash.slice(1), codes = [];
  var CODE = /^A4N-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
  try {
    var v = JSON.parse(localStorage.getItem('a4n-tickets') || '[]');
    if (Array.isArray(v)) codes = v.filter(function (c) { return typeof c === 'string' && CODE.test(c); }).slice(0, 20);
  } catch (e) { /* storage blocked: forward without codes */ }
  location.replace(to + (codes.length ? '#a4n-move=' + codes.join(',') + (h ? '|' + h : '') : (h ? '#' + h : '')));
})();`;

function forwardPage(target) {
  const t = esc(target);
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Anime4Nerd has moved</title>
<meta name="robots" content="noindex"><noscript><meta http-equiv="refresh" content="0;url=${t}"></noscript>
<script>${FORWARD_JS}</script></head><body style="background:#0b0b0b;color:#ccc;font:14px monospace;padding:24px">
Anime4Nerd moved to <a style="color:#9fd3a8" href="${t}">anime4nerd.com</a>.</body></html>`, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-robots-tag': 'noindex',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

export function redirectFor(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const url = new URL(request.url);
  if (url.hostname !== OLD_HOST && url.hostname !== WWW_HOST) return null;
  const target = `https://${SITE_HOST}${url.pathname}${url.search}`;
  // A page view on the old address (not an image, script or API read): the forwarding page.
  const page = request.headers.get('sec-fetch-dest') === 'document' || (request.headers.get('accept') ?? '').includes('text/html');
  if (url.hostname === OLD_HOST && page) return forwardPage(target);
  return Response.redirect(target, 301);
}

export const onRequest = ({ request, next }) => redirectFor(request) ?? next();
