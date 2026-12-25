// functions/_middleware.js: the old address and www send page visits to anime4nerd.com.
import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequest } from '../functions/_middleware.js';

const run = (url, method = 'GET') => onRequest({ request: new Request(url, { method }), next: async () => new Response('site') });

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

test('the site itself, previews and API posts are left alone', async () => {
  for (const [url, method] of [
    ['https://anime4nerd.com/report', 'GET'],
    ['https://0ae6e265.anime4nerd.pages.dev/', 'GET'],
    ['https://test-firefox-new-features.anime4nerd.pages.dev/', 'GET'],
    ['https://anime4nerd.pages.dev/api/send', 'POST'],
  ]) assert.equal(await (await run(url, method)).text(), 'site', `${method} ${url}`);
});
