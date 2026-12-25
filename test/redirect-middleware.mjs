// functions/_middleware.js: the old address and www send page visits to anime4nerd.com.
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/_middleware.js';

const run = (url, method = 'GET', headers = {}) => onRequest({ request: new Request(url, { method, headers }), next: async () => new Response('site') });

test('old address and www go to anime4nerd.com, path and query kept', async () => {
  for (const [from, to] of [
    ['https://anime4nerd.pages.dev/report?v=1.6.0&b=chrome', 'https://anime4nerd.com/report?v=1.6.0&b=chrome'],
    ['https://anime4nerd.pages.dev/uninstalled?v=1.6.0', 'https://anime4nerd.com/uninstalled?v=1.6.0'],
    ['https://anime4nerd.pages.dev/r/ABC123', 'https://anime4nerd.com/r/ABC123'],
    ['https://www.anime4nerd.com/', 'https://anime4nerd.com/'],
    ['http://www.anime4nerd.com/privacy', 'https://anime4nerd.com/privacy'],
  ]) {
    const r = await run(from);
    assert.equal(r.status, 301, from);
    assert.equal(r.headers.get('location'), to);
  }
  assert.equal((await run('https://anime4nerd.pages.dev/', 'HEAD')).status, 301);
});

test('a page view on the old address gets the forwarding page that carries ticket codes', async () => {
  const r = await run('https://anime4nerd.pages.dev/report?v=1.6.0&x="<b>"', 'GET', { accept: 'text/html,*/*', 'sec-fetch-dest': 'document' });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await r.text();
  assert.match(html, /localStorage\.getItem\('a4n-tickets'\)/);
  assert.match(html, /#a4n-move=/);
  assert.ok(html.includes('url=https://anime4nerd.com/report?v=1.6.0&amp;x=%22%3Cb%3E%22'), 'fallback link escaped');
  assert.ok(!html.includes('<b>'));
  // www has no saved codes of its own: a plain 301 even for pages.
  assert.equal((await run('https://www.anime4nerd.com/report', 'GET', { accept: 'text/html' })).status, 301);
});

test('the site itself, previews and API posts are left alone', async () => {
  for (const [url, method] of [
    ['https://anime4nerd.com/report', 'GET'],
    ['https://0ae6e265.anime4nerd.pages.dev/', 'GET'],
    ['https://test-firefox-new-features.anime4nerd.pages.dev/', 'GET'],
    ['https://anime4nerd.pages.dev/api/send', 'POST'],
  ]) assert.equal(await (await run(url, method)).text(), 'site', `${method} ${url}`);
});
