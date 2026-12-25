// The site lives at anime4nerd.com. Page visits to the old address (anime4nerd.pages.dev, which
// extension 1.6.0 and older still link to) and to www are sent there, keeping the path and query
// (/report?v=…, /r/<ticket>, /#changes). Preview deploys (<hash>.anime4nerd.pages.dev) stay put.
// Only GET and HEAD move: a POST to /api/* from a page still open on the old address keeps working.
export const SITE_HOST = 'anime4nerd.com';
const OLD_HOSTS = new Set(['anime4nerd.pages.dev', 'www.anime4nerd.com']);

export function redirectFor(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const url = new URL(request.url);
  if (!OLD_HOSTS.has(url.hostname)) return null;
  url.protocol = 'https:';
  url.hostname = SITE_HOST;
  url.port = '';
  return Response.redirect(url.toString(), 301);
}

export const onRequest = ({ request, next }) => redirectFor(request) ?? next();
