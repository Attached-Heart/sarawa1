/* صفحة صورة النعي — كل المنطق: المعاينة، تبديل ذكر/أنثى، ضبط الصورة، التصدير.
   كل الأرقام من assets/obituary/spec.json حرفيًا (على كانفس 1344×756). */
(function () {
  'use strict';

  /* ---------- الثوابت (من spec.json) ---------- */
  var W = 1344, H = 756, EXPORT_SCALE = 2;
  var TX = 566, TW = 548, CX = TX + TW / 2;              /* منطقة النص: x=566 عرض 548، المنتصف 840 */
  var MIN = 24;                                           /* أقل حجم خط عند التصغير التلقائي */
  var PB = { x: 82, y: 32, w: 432, h: 632 };              /* photo_box */
  var PB_CX = PB.x + PB.w / 2, PB_CY = PB.y + PB.h / 2;   /* 298 , 348 */
  /* interior_bbox للفتحة (92,42,412×612) + 2px أمان: الصورة لازم تغطيه كله في أي حركة */
  var COVER = { x: 90, y: 40, w: 416, h: 616 };
  var MIN_SCALE = 1, MAX_SCALE = 4;

  var F = {
    headline: { y: 20,  h: 60, wt: 700, size: 52, color: '#E7C05E' },
    baqaa:    { y: 84,  h: 46, wt: 700, size: 38, color: '#F3E6C8' },
    date:     { y: 132, h: 38, wt: 600, size: 30, color: '#E8D7B2' },
    mercy:    { y: 172, h: 42, wt: 600, size: 32, color: '#E8D7B2' },
    name:     { y: 218, h: 74, wt: 700, size: 58, color: '#FFF4DE' },
    funeral:  { y: 308, h: 72, wt: 600, size: 27, lh: 36, color: '#DCCCA8', gold: '#E7C05E' },
    closing:  { x: 536, y: 564, w: 740, h: 150, wt: 700, size: 36, lh: 46, maxLines: 3, ink: '#0A0602', red: '#81150F' }
  };
  F.closing.cx = F.closing.x + F.closing.w / 2;           /* 906 */
  F.closing.cy = F.closing.y + F.closing.h / 2;           /* 639 */

  var SIG = { y: 742, mark: 24, gap: 8, size: 20, wt: 600, color: '#C9B896', rightX: 1310, leftX: 440, maxTextW: 380 };

  var DEFAULTS = {
    headline: 'متوفى',
    baqaa: 'البقاء لله والدوام لله',
    date: 'توفي اليوم الأربعاء (2026/11/18)',
    mercy: 'إلى رحمة الله تعالى المغفور له بإذن الله تعالى',
    name: 'الحاج/ عبد الرحمن محمد',
    funeral: 'وتشييع الجنازة عقب صلاة العصر من المسجد الكبير\nوالدفنه بالمقابر القديمة',
    closing: 'هذا وتتقدم (صفحة مناسبات صراوة)\nبخالص التعازي لجميع الأسرة وإلى جميع الأهل والأقارب\nوندعو المولى عز وجل أن يتغمد الفقيد بواسع رحمته',
    sigFb: 'صفحة مناسبات صراوة',
    sigMg: 'مجلة مناسبات صراوة'
  };

  /* ---------- مساعدات ---------- */
  var $ = function (id) { return document.getElementById(id); };
  var KUFI = '"Noto Kufi Arabic","Noto Naskh Arabic",serif';
  var NASKH = '"Noto Naskh Arabic","Noto Kufi Arabic",serif';
  function font(kind, wt, s) { return wt + ' ' + s + 'px ' + (kind === 'k' ? KUFI : NASKH); }

  /* ---------- الحالة ---------- */
  var bg = null, logo = null, ready = false, fontsOK = true;
  var photo = { img: null, iw: 0, ih: 0, offsetX: 0, offsetY: 0, scale: 1 };
  var ui = {};

  /* ---------- ذكر ↔ أنثى ---------- */
  var PAIRS = [['متوفى', 'متوفاة'], ['توفي', 'توفيت'], ['المغفور له', 'المغفور لها'],
               ['والدفنه', 'ودفنها'], ['الحاج', 'الحاجة'], ['الفقيد', 'الفقيدة']];
  var AR = '\\u0621-\\u064A\\u0671';
  function swapSex(text, toFemale) {
    var t = text;
    PAIRS.forEach(function (p) {
      var from = toFemale ? p[0] : p[1], to = toFemale ? p[1] : p[0];
      var re = new RegExp('(^|[^' + AR + '])' + from.replace(/ /g, '\\s+') + '(?![' + AR + '])', 'g');
      t = t.replace(re, function (a, pre) { return pre + to; });
    });
    return t;
  }

  /* ---------- تلوين الكلمات وتقسيم الأسطر لأجزاء ---------- */
  function colorWords(par, rules, base) {
    var marks = new Array(par.length), i, m;
    rules.forEach(function (r) {
      r.re.lastIndex = 0;
      while ((m = r.re.exec(par))) {
        for (i = m.index; i < m.index + m[0].length; i++) marks[i] = r.color;
        if (!m[0].length) r.re.lastIndex++;
      }
    });
    var words = [], re = /\S+/g;
    while ((m = re.exec(par))) {
      words.push({ t: m[0], c: marks[m.index] || marks[m.index + m[0].length - 1] || base });
    }
    return words;
  }
  function segsOf(words) {
    var segs = [];
    words.forEach(function (w) {
      var last = segs[segs.length - 1];
      if (last && last.c === w.c) last.t += ' ' + w.t; else segs.push({ t: w.t, c: w.c });
    });
    return segs;
  }
  function spaceW(ctx) { return ctx.measureText('ب ب').width - 2 * ctx.measureText('ب').width; }
  function segsW(ctx, segs, sp) {
    var w = 0;
    segs.forEach(function (s) { w += ctx.measureText(s.t).width; });
    return w + sp * Math.max(0, segs.length - 1);
  }
  /* يرسم الأجزاء من اليمين للشمال بحيث السطر كله يفضل متوسّط على cx */
  function drawSegs(ctx, segs, cx, cy, sp) {
    var x = cx + segsW(ctx, segs, sp) / 2;
    segs.forEach(function (s) {
      var w = ctx.measureText(s.t).width;
      ctx.fillStyle = s.c;
      ctx.fillText(s.t, x - w / 2, cy);
      x -= w + sp;
    });
  }
  function paras(id) {
    return $(id).value.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
  }
  function textState(ctx) { ctx.direction = 'rtl'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; }

  /* ---------- الصورة: هندسة وحدود ---------- */
  function photoDims() {
    var k = Math.max(PB.w / photo.iw, PB.h / photo.ih) * photo.scale;  /* cover من غير تشويه */
    return { w: photo.iw * k, h: photo.ih * k };
  }
  function clampPhoto() {
    photo.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, photo.scale));
    var d = photoDims();
    /* الصورة لازم تغطي COVER كله: نص عرض/ارتفاع الصورة ناقص نص عرض/ارتفاع COVER (COVER متماثل حوالين مركز photo_box) */
    var mx = Math.max(0, d.w / 2 - COVER.w / 2),
        my = Math.max(0, d.h / 2 - COVER.h / 2);
    photo.offsetX = Math.min(mx, Math.max(-mx, photo.offsetX));
    photo.offsetY = Math.min(my, Math.max(-my, photo.offsetY));
  }
  function photoRect() {
    var d = photoDims();
    return { x: PB_CX + photo.offsetX - d.w / 2, y: PB_CY + photo.offsetY - d.h / 2, w: d.w, h: d.h };
  }
  function zoomAt(p, ratio) {
    var ns = Math.min(MAX_SCALE, Math.max(MIN_SCALE, photo.scale * ratio)), r = ns / photo.scale;
    var cx = PB_CX + photo.offsetX, cy = PB_CY + photo.offsetY;
    photo.offsetX = p.x + (cx - p.x) * r - PB_CX;
    photo.offsetY = p.y + (cy - p.y) * r - PB_CY;
    photo.scale = ns;
    clampPhoto();
  }

  /* ---------- علامات التوقيعات ---------- */
  var cache = {};
  var FB_PATH = 'M13.4 24V13.6H15.6L15.9 10.9H13.4V9.3C13.4 8.6 13.7 8.2 14.5 8.2H16V5.9C15.7 5.85 14.9 5.75 14 5.75C11.9 5.75 10.5 7 10.5 9.1V10.9H8.2V13.6H10.5V24Z';
  function fbMark(s) {
    var k = 'fb' + s;
    if (cache[k]) return cache[k];
    var c = document.createElement('canvas'), n = Math.round(SIG.mark * s);
    c.width = c.height = n;
    var g = c.getContext('2d');
    g.scale(n / 24, n / 24);
    g.fillStyle = SIG.color;
    g.beginPath(); g.arc(12, 12, 12, 0, Math.PI * 2); g.fill();      /* دايرة مليانة بلون التوقيع */
    g.globalCompositeOperation = 'destination-out';
    g.fill(new Path2D(FB_PATH));                                      /* حرف f مفرّغ */
    return (cache[k] = c);
  }
  function logoW() { return SIG.mark * logo.naturalWidth / logo.naturalHeight; }
  function logoMark(s) {
    var k = 'lg' + s;
    if (cache[k]) return cache[k];
    var c = document.createElement('canvas');
    c.width = Math.round(logoW() * s); c.height = Math.round(SIG.mark * s);
    var g = c.getContext('2d');
    g.drawImage(logo, 0, 0, c.width, c.height);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = SIG.color;
    g.fillRect(0, 0, c.width, c.height);
    return (cache[k] = c);
  }
  /* يرجّع حجم الخط المناسب لنص التوقيع (ينزل 1px لحد ما يدخل في maxTextW) */
  function sigFit(ctx, text, warn, label) {
    var s = SIG.size;
    ctx.font = font('n', SIG.wt, s);
    while (s > 14 && ctx.measureText(text).width > SIG.maxTextW) { s--; ctx.font = font('n', SIG.wt, s); }
    if (ctx.measureText(text).width > SIG.maxTextW + 0.5) warn.push(label);
    return s;
  }
  function drawSigs(ctx, sc, warn) {
    var m = SIG.mark, cy = SIG.y;
    if (ui.sigFb.checked) {                                            /* يمين: العلامة أقصى اليمين والنص على شمالها */
      ctx.drawImage(fbMark(sc), SIG.rightX - m, cy - m / 2, m, m);
      var t1 = ui.sigFbT.value.replace(/\s+/g, ' ').trim();
      if (t1) {
        sigFit(ctx, t1, warn, 'توقيع الفيسبوك');
        var w1 = ctx.measureText(t1).width;
        ctx.fillStyle = SIG.color;
        ctx.fillText(t1, SIG.rightX - m - SIG.gap - w1 / 2, cy);
      }
    }
    if (ui.sigMg.checked) {                                            /* شمال: العلامة أقصى الشمال والنص على يمينها */
      var lw = logoW();
      ctx.drawImage(logoMark(sc), SIG.leftX, cy - m / 2, lw, m);
      var t2 = ui.sigMgT.value.replace(/\s+/g, ' ').trim();
      if (t2) {
        sigFit(ctx, t2, warn, 'توقيع المجلة');
        var w2 = ctx.measureText(t2).width;
        ctx.fillStyle = SIG.color;
        ctx.fillText(t2, SIG.leftX + lw + SIG.gap + w2 / 2, cy);
      }
    }
  }

  /* ---------- رسم النصوص ---------- */
  function drawSingle(ctx, key, kind, label, warn) {
    var f = F[key], text = $('f-' + key).value.replace(/\s+/g, ' ').trim();
    if (!text) return;
    var s = f.size;
    ctx.font = font(kind, f.wt, s);
    while (s > MIN && ctx.measureText(text).width > TW) { s--; ctx.font = font(kind, f.wt, s); }
    if (ctx.measureText(text).width > TW + 0.5) warn.push(label);
    ctx.fillStyle = f.color;
    ctx.fillText(text, CX, f.y + f.h / 2);
  }
  var GOLD_RE = function () { return /صلاة\s+(?:العصر|الظهر|المغرب|العشاء|الفجر|الجمعة)/g; };

  function drawFuneral(ctx, warn) {
    var f = F.funeral, ps = paras('f-funeral');
    if (!ps.length) return;
    var rules = [{ re: GOLD_RE(), color: f.gold }], s = f.size, L, sp;
    for (;;) {
      ctx.font = font('n', f.wt, s);
      sp = spaceW(ctx);
      L = ps.map(function (p) { return segsOf(colorWords(p, rules, f.color)); });
      var mw = Math.max.apply(null, L.map(function (l) { return segsW(ctx, l, sp); }));
      if (mw <= TW || s <= MIN) { if (mw > TW + 0.5) warn.push('سطر الجنازة'); break; }
      s--;
    }
    if (L.length > 2) warn.push('سطر الجنازة: أكتر من سطرين');
    var top = f.y + (f.h - L.length * f.lh) / 2;
    L.forEach(function (l, i) { drawSegs(ctx, l, CX, top + f.lh * i + f.lh / 2, sp); });
  }

  function drawClosing(ctx, warn) {
    var c = F.closing, ps = paras('f-closing');
    if (!ps.length) return;
    var rules = [{ re: /\(صفحة مناسبات صراوة\)/g, color: c.red }], s = c.size, lines, sp, mw;
    for (;;) {
      ctx.font = font('n', c.wt, s);
      sp = spaceW(ctx);
      lines = [];
      ps.forEach(function (p) {
        var cur = [];
        colorWords(p, rules, c.ink).forEach(function (w) {
          var trial = cur.concat([w]);
          if (cur.length && segsW(ctx, segsOf(trial), sp) > c.w) { lines.push(cur); cur = [w]; } else cur = trial;
        });
        if (cur.length) lines.push(cur);
      });
      lines = lines.map(segsOf);
      mw = Math.max.apply(null, lines.map(function (l) { return segsW(ctx, l, sp); }));
      if ((lines.length <= c.maxLines && mw <= c.w) || s <= MIN) break;
      s--;
    }
    if (lines.length > c.maxLines || mw > c.w + 0.5) warn.push('الجملة الختامية طويلة (وصلت لأقل حجم)');
    var top = c.cy - lines.length * c.lh / 2;
    lines.forEach(function (l, i) { drawSegs(ctx, l, c.cx, top + c.lh * i + c.lh / 2, sp); });
  }

  /* ---------- دالة الرسم الوحيدة (المعاينة sc=1، التنزيل sc=2) ---------- */
  function draw(ctx, sc) {
    var warn = [];
    ctx.save();
    ctx.setTransform(sc, 0, 0, sc, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);

    if (photo.img) {                                  /* 1) الصورة على photo_box بعد الإزاحة والتكبير، مقصوصة عليه */
      var r = photoRect();
      ctx.save();
      ctx.beginPath(); ctx.rect(PB.x, PB.y, PB.w, PB.h); ctx.clip();
      ctx.drawImage(photo.img, r.x, r.y, r.w, r.h);
      ctx.restore();
    }
    ctx.drawImage(bg, 0, 0, W, H);                    /* 2) الخلفية فوقها: ألفاها هي اللي بتعمل القص */

    textState(ctx);
    ctx.textRendering = 'optimizeLegibility';
    drawSingle(ctx, 'headline', 'k', 'العنوان', warn);
    drawSingle(ctx, 'baqaa', 'n', 'البقاء لله', warn);
    drawSingle(ctx, 'date', 'n', 'سطر التاريخ', warn);
    drawSingle(ctx, 'mercy', 'n', 'سطر الرحمة', warn);
    drawSingle(ctx, 'name', 'n', 'اسم المتوفى', warn);
    drawFuneral(ctx, warn);
    drawClosing(ctx, warn);
    drawSigs(ctx, sc, warn);
    ctx.restore();
    return warn;
  }

  /* ---------- المعاينة ---------- */
  var pv, pctx, raf = 0;
  function render() {
    raf = 0;
    if (!ready) return;
    var warn = draw(pctx, 1);
    var w = $('warn');
    w.hidden = !warn.length;
    if (warn.length) w.textContent = 'تنبيه: النص أعرض من المساحة حتى بعد التصغير للحد الأدنى في: ' + warn.join('، ') + '. اختصره عشان ما يتقصّش.';
    $('zv').textContent = '×' + photo.scale.toFixed(2);
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(render); }

  /* ---------- الخطوط ---------- */
  function allText() {
    return ['headline', 'baqaa', 'date', 'mercy', 'name', 'funeral', 'closing'].map(function (k) { return $('f-' + k).value; })
      .concat([ui.sigFbT.value, ui.sigMgT.value]).join(' ');
  }
  function loadFonts() {
    var sample = allText() + ' الأربعاء';
    var arabic = [
      document.fonts.load('700 52px "Noto Kufi Arabic"', sample),
      document.fonts.load('600 30px "Noto Naskh Arabic"', sample),
      document.fonts.load('700 38px "Noto Naskh Arabic"', sample)
    ];
    var latin = ['700 52px "Noto Kufi Arabic"', '600 30px "Noto Naskh Arabic"', '700 38px "Noto Naskh Arabic"']
      .map(function (f) { return document.fonts.load(f, '0123456789()/').catch(function () { return []; }); });
    return Promise.all(arabic).then(function (r) {
      fontsOK = r.every(function (x) { return x && x.length > 0; });
    }, function () { fontsOK = false; })
      .then(function () { return Promise.all(latin); })
      .then(function () { return document.fonts.ready; });
  }

  /* ---------- رفع الصورة ---------- */
  function setPhoto(img, name) {
    var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height, MAXD = 4096;
    if (Math.max(iw, ih) > MAXD) {                        /* تصغير الصور الضخمة مرة واحدة عشان الأداء */
      var k = MAXD / Math.max(iw, ih), c = document.createElement('canvas');
      c.width = Math.round(iw * k); c.height = Math.round(ih * k);
      var g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
      img = c; iw = c.width; ih = c.height;
    }
    photo.img = img; photo.iw = iw; photo.ih = ih;
    photo.offsetX = 0; photo.offsetY = 0; photo.scale = 1;
    $('photo-note').textContent = 'الصورة: ' + name;
    syncPhotoUI();
    schedule();
  }
  function syncPhotoUI() {
    var on = !!photo.img;
    ['b-in', 'b-out', 'b-reset', 'b-clear'].forEach(function (id) { $(id).disabled = !on; });
    $('hit').classList.toggle('on', on);
    if (!on) { $('photo-note').textContent = 'مفيش صورة مختارة (الفتحة هتفضل سودا).'; $('zv').textContent = '×1.00'; }
  }
  function onFile(e) {
    var f = e.target.files && e.target.files[0];
    if (!f) return;
    if (!/^image\//.test(f.type)) { note('الملف ده مش صورة'); return; }
    var url = URL.createObjectURL(f), img = new Image();
    img.onload = function () { URL.revokeObjectURL(url); setPhoto(img, f.name); };
    img.onerror = function () { URL.revokeObjectURL(url); note('تعذّر قراءة الصورة'); };
    img.src = url;
    e.target.value = '';
  }
  function note(t) { $('dl-note').textContent = t; }

  /* ---------- سحب وتكبير ---------- */
  function bindGestures() {
    var hit = $('hit'), pts = new Map(), last = null;
    function toLogical(cx, cy) {
      var r = hit.getBoundingClientRect();
      return { x: PB.x + (cx - r.left) / r.width * PB.w, y: PB.y + (cy - r.top) / r.height * PB.h };
    }
    function gesture() {
      var a = Array.from(pts.values());
      if (!a.length) return null;
      if (a.length === 1) return { n: 1, mx: a[0].x, my: a[0].y, d: 0 };
      return { n: 2, mx: (a[0].x + a[1].x) / 2, my: (a[0].y + a[1].y) / 2, d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) };
    }
    hit.addEventListener('pointerdown', function (e) {
      if (!photo.img) return;
      e.preventDefault();
      hit.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      last = gesture();
      hit.classList.add('grab');
    });
    hit.addEventListener('pointermove', function (e) {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      var g = gesture();
      if (last && g && last.n === g.n) {
        if (g.n === 2 && last.d > 0) zoomAt(toLogical(last.mx, last.my), g.d / last.d);
        var k = PB.w / hit.getBoundingClientRect().width;
        photo.offsetX += (g.mx - last.mx) * k;
        photo.offsetY += (g.my - last.my) * k;
        clampPhoto();
        schedule();
      }
      last = g;
    });
    function up(e) {
      pts.delete(e.pointerId);
      last = gesture();
      if (!pts.size) hit.classList.remove('grab');
    }
    hit.addEventListener('pointerup', up);
    hit.addEventListener('pointercancel', up);
    hit.addEventListener('wheel', function (e) {
      if (!photo.img) return;
      e.preventDefault();
      var dy = e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015);
      zoomAt(toLogical(e.clientX, e.clientY), Math.exp(-dy));
      schedule();
    }, { passive: false });
    $('b-in').addEventListener('click', function () { zoomAt({ x: PB_CX, y: PB_CY }, 1.2); schedule(); });
    $('b-out').addEventListener('click', function () { zoomAt({ x: PB_CX, y: PB_CY }, 1 / 1.2); schedule(); });
    $('b-reset').addEventListener('click', function () { photo.offsetX = 0; photo.offsetY = 0; photo.scale = 1; schedule(); });
    $('b-clear').addEventListener('click', function () { photo.img = null; photo.iw = photo.ih = 0; photo.offsetX = photo.offsetY = 0; photo.scale = 1; syncPhotoUI(); schedule(); });
  }

  /* ---------- التنزيل ---------- */
  function fileName() {
    var n = $('f-name').value.replace(/[\\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    return n ? 'نعي-' + n + '.png' : 'نعي.png';
  }
  function download() {
    var btn = $('b-dl');
    btn.disabled = true; note('جارٍ تجهيز الصورة...');
    loadFonts().then(function () {
      if (!fontsOK) { note('الخطوط العربية لسه ما اتحمّلتش — اتأكد من الاتصال بالإنترنت وجرّب تاني (عشان الصورة ما تطلعش بخط تاني).'); btn.disabled = false; return; }
      var c = document.createElement('canvas');
      c.width = W * EXPORT_SCALE; c.height = H * EXPORT_SCALE;
      draw(c.getContext('2d'), EXPORT_SCALE);
      c.toBlob(function (b) {
        if (!b) { note('فشل إنشاء الصورة'); btn.disabled = false; return; }
        var a = document.createElement('a'), u = URL.createObjectURL(b);
        a.href = u; a.download = fileName();
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(u); }, 4000);
        note('تم التنزيل: ' + a.download);
        btn.disabled = false;
      }, 'image/png');
    });
  }

  /* ---------- تحميل الأصول ---------- */
  function loadImg(src) {
    return new Promise(function (res, rej) {
      var i = new Image();
      i.onload = function () { res(i); };
      i.onerror = function () { rej(new Error(src)); };
      i.src = src;
    });
  }

  function init() {
    ui.sigFb = $('s-fb'); ui.sigFbT = $('s-fb-t'); ui.sigMg = $('s-mg'); ui.sigMgT = $('s-mg-t');
    pv = $('cv'); pctx = pv.getContext('2d');
    ['headline', 'baqaa', 'date', 'mercy', 'name', 'funeral', 'closing'].forEach(function (k) {
      $('f-' + k).value = DEFAULTS[k];
      $('f-' + k).addEventListener('input', schedule);
    });
    ui.sigFbT.value = DEFAULTS.sigFb; ui.sigMgT.value = DEFAULTS.sigMg;
    [ui.sigFb, ui.sigFbT, ui.sigMg, ui.sigMgT].forEach(function (el) { el.addEventListener('input', schedule); el.addEventListener('change', schedule); });

    Array.prototype.forEach.call(document.getElementsByName('sex'), function (r) {
      r.addEventListener('change', function () {
        var toF = r.value === 'f';
        if (!r.checked) return;
        ['headline', 'baqaa', 'date', 'mercy', 'name', 'funeral', 'closing'].forEach(function (k) {
          $('f-' + k).value = swapSex($('f-' + k).value, toF);
        });
        schedule();
      });
    });
    $('f-photo').addEventListener('change', onFile);
    $('b-dl').addEventListener('click', download);
    bindGestures();
    syncPhotoUI();

    if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', schedule);

    /* الخلفية واللوجو يتحمّلوا مرة واحدة، والخطوط لازم تخلص قبل أول رسم */
    Promise.all([loadImg('assets/obituary/background.png'), loadImg('assets/obituary/logo.png'), loadFonts()])
      .then(function (r) {
        bg = r[0]; logo = r[1]; ready = true;
        $('load').hidden = true;
        if (!fontsOK) note('تنبيه: الخطوط العربية ما اتحمّلتش. المعاينة بخط بديل والتنزيل هيتمنع لحد ما تتحمّل.');
        render();
      })
      .catch(function (e) { $('load').textContent = 'تعذّر تحميل ملفات الصفحة: ' + (e && e.message || ''); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
