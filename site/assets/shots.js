// Screenshot picker for the site's forms (/report, /uninstalled): up to 3 png, jpg or webp
// images, shown as thumbnails. Nothing leaves the browser until the form is sent; then each image
// is re-encoded to a JPEG of at most ~250 KB (drawing through a canvas also drops EXIF and other
// metadata; the white fill keeps transparent PNG areas from turning black).
//
//   var picker = window.a4nShots({ input, drop, thumbs, err, busy: () => sending });
//   picker.encodeAll().then((base64List) => …);   picker.clear();
(function () {
  var MAX = 3;
  var LIMIT = 250000;
  var MAX_SIDE = 1600;

  // Some systems give webp files no MIME type, so the file name counts too.
  var isImage = function (file) {
    return ['image/png', 'image/jpeg', 'image/webp'].indexOf(file.type) >= 0 || (!file.type && /\.(png|jpe?g|webp)$/i.test(file.name));
  };
  var jpeg = function (bmp, scale, quality) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    var g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    return new Promise(function (ok) { c.toBlob(ok, 'image/jpeg', quality); });
  };
  var shrink = function (file) {
    return createImageBitmap(file).then(function (bmp) {
      var attempt = function (scale, quality) {
        return jpeg(bmp, scale, quality).then(function (blob) {
          if (blob && blob.size <= LIMIT) return blob;
          if (scale < 0.1) throw new Error('image_too_big');
          return quality > 0.5 ? attempt(scale, quality - 0.15) : attempt(scale * 0.75, 0.8);
        });
      };
      var done = function () { bmp.close(); };
      return attempt(Math.min(1, MAX_SIDE / bmp.width, MAX_SIDE / bmp.height), 0.8).finally(done);
    });
  };
  var base64 = function (blob) {
    return new Promise(function (ok, no) {
      var r = new FileReader();
      r.onload = function () { ok(String(r.result).split(',')[1]); };
      r.onerror = function () { no(r.error); };
      r.readAsDataURL(blob);
    });
  };

  window.a4nShots = function (o) {
    var files = [];
    var urls = new Map(); // file -> object URL of its thumbnail
    var draw = function () {
      urls.forEach(function (url, file) { if (files.indexOf(file) < 0) { URL.revokeObjectURL(url); urls.delete(file); } });
      o.thumbs.replaceChildren.apply(o.thumbs, files.map(function (file, i) {
        if (!urls.has(file)) urls.set(file, URL.createObjectURL(file));
        var fig = document.createElement('figure');
        fig.style.backgroundImage = 'url("' + urls.get(file) + '")';
        var x = document.createElement('button');
        x.type = 'button'; x.textContent = '✕'; x.setAttribute('aria-label', 'Remove screenshot ' + (i + 1));
        x.addEventListener('click', function (e) { e.preventDefault(); if (o.busy()) return; files.splice(i, 1); draw(); });
        fig.append(x);
        return fig;
      }));
      o.drop.style.display = files.length >= MAX ? 'none' : '';
    };
    var add = function (list) {
      if (o.busy()) return;
      var skipped = 0;
      [].forEach.call(list, function (file) { if (files.length < MAX && isImage(file)) files.push(file); else skipped++; });
      o.err.textContent = 'Up to 3 screenshots, as png, jpg or webp. ' + skipped + (skipped === 1 ? ' file was' : ' files were') + ' left out.';
      o.err.hidden = !skipped;
      draw();
    };
    o.input.addEventListener('change', function (e) { add(e.target.files); e.target.value = ''; });
    o.drop.addEventListener('dragover', function (e) { e.preventDefault(); o.drop.classList.add('over'); });
    o.drop.addEventListener('dragleave', function () { o.drop.classList.remove('over'); });
    o.drop.addEventListener('drop', function (e) { e.preventDefault(); o.drop.classList.remove('over'); add(e.dataTransfer.files); });

    // A screenshot that can't be read is removed, so pressing send again works.
    var encode = function (file, i) {
      return shrink(file).then(base64).catch(function () {
        files.splice(files.indexOf(file), 1);
        draw();
        throw new Error('shot_' + (i + 1));
      });
    };
    return {
      // The images on screen when send was pressed, one after another (to keep memory low).
      encodeAll: function () {
        return files.slice().reduce(function (prev, file, i) {
          return prev.then(function (out) { return encode(file, i).then(function (s) { return out.concat(s); }); });
        }, Promise.resolve([]));
      },
      clear: function () { files = []; draw(); },
    };
  };
})();
