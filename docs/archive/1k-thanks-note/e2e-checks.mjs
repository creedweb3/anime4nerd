// From test/firefox-manga-e2e.mjs.
// 1) In the testOps object of the test extension's background:
  note: async (v) => { if (v) await browser.storage.local.set({ 'anime4k-1k-note': v }); return (await browser.storage.local.get('anime4k-1k-note'))['anime4k-1k-note']; },

// 2) In the popup part of the test, after the manga mode checks:
  // The one-time 1k-users note: skipped on a fresh install; when pending, the ASCII intro, then the note.
  check('1k note: fresh install skips it', (await bg('note')) === 'skip', String(await bg('note')));
  await bg('note', 'pending');
  await host.evaluate((u) => { document.querySelector('iframe').src = `${u}&note=1`; }, popupUrl);
  await host.waitForTimeout(1500);
  const nf = host.frames().find((f) => f.url().includes('&note=1'));
  const n1 = await nf.evaluate(() => {
    const cv = document.getElementById('thanks-ascii');
    let lit = 0;
    if (cv) { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; for (let i = 3; i < d.length; i += 4) if (d[i]) lit++; }
    return { ov: !document.getElementById('thanks-ov').hidden, lit, op: getComputedStyle(document.getElementById('thanks')).opacity, top: document.getElementById('thanks-ov').getBoundingClientRect().top };
  });
  check('1k note: ASCII intro draws over the whole popup', n1.ov && n1.lit > 500 && n1.op === '0' && n1.top === 0, JSON.stringify(n1));
  await host.waitForTimeout(4800);
  const n2 = await nf.evaluate(() => ({ cv: !!document.getElementById('thanks-ascii'), op: getComputedStyle(document.getElementById('thanks')).opacity,
    top: Math.round(document.getElementById('thanks-ov').getBoundingClientRect().top), bar: Math.round(document.querySelector('header.bar').getBoundingClientRect().bottom),
    inert: document.querySelector('header.bar').inert, focus: document.activeElement?.id,
    btns: [...document.querySelectorAll('.thanks-row > *')].map((b) => Math.round(b.getBoundingClientRect().height)) }));
  check('1k note: note shows after the intro, top bar in view', !n2.cv && n2.op === '1' && n2.top > n2.bar && n2.inert && n2.focus === 'thanks', JSON.stringify(n2));
  check('1k note: buttons the same height', n2.btns.length === 2 && n2.btns[0] === n2.btns[1], JSON.stringify(n2.btns));
  await nf.click('#thanks-close');
  await host.waitForTimeout(500);
  const n3 = await nf.evaluate(() => ({ gone: !document.getElementById('thanks-ov'), inert: document.querySelector('header.bar').inert }));
  check('1k note: close puts it away for good', n3.gone && !n3.inert && (await bg('note')) === 'seen', JSON.stringify(n3));
  await host.evaluate((u) => { document.querySelector('iframe').src = `${u}&note=2`; }, popupUrl);
  await host.waitForTimeout(1200);
  const nf2 = host.frames().find((f) => f.url().includes('&note=2'));
  check('1k note: never shows again', await nf2.evaluate(() => document.getElementById('thanks-ov').hidden), '');
