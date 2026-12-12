/* صفحة صورة النعي — كل المنطق: المعاينة، تبديل ذكر/أنثى، ضبط الصورة، التصدير.
   كل الأرقام من assets/obituary/spec.json حرفيًا (على كانفس 1344×756). */
(function () {
  'use strict';

  /* ---------- الثوابت (من spec.json) ---------- */
  var W = 1344, H = 756, EXPORT_SCALE = 2;
  var TX = 545, TW = 570, CX = TX + TW / 2;              /* منطقة النص (موسّعة): x=545 عرض 570، المنتصف 830 (الحلقة الذهبية بتنتهي ≈518 والمسجد بيبدأ 1128) */
  var ZONE = { y: 18, h: 380 };                           /* ارتفاع منطقة النص: من 18 لـ 398 (البلاك الأول بيبدأ 404) */
  var MIN = 24;                                           /* أقل حجم خط عند التصغير التلقائي */
  var PB = { x: 82, y: 32, w: 432, h: 632 };              /* photo_box */
  var PB_CX = PB.x + PB.w / 2, PB_CY = PB.y + PB.h / 2;   /* 298 , 348 */
  /* interior_bbox للفتحة (92,42,412×612) + 2px أمان: الصورة لازم تغطيه كله في أي حركة */
  var COVER = { x: 90, y: 40, w: 416, h: 616 };
  var MIN_SCALE = 1, MAX_SCALE = 4;

  /* كتل النص: حجم الخط الأساسي وأقصى عدد أسطر. الكتل بتتوزع رأسيًا تلقائي وبتصغر كلها بنسبة واحدة لو المساحة ما كفتش.
     tries = [أقصى عدد أسطر، أقل حجم] بالترتيب: الأول سطر واحد لحد 46، ولو الاسم أطول ينزل سطرين. */
  var BL = [
    { id: 'headline', kind: 'k', wt: 700, size: 60, lh: 1.12, color: '#E7C05E', tries: [[1, 24]], label: 'العنوان' },
    { id: 'baqaa',    kind: 'n', wt: 700, size: 44, lh: 1.2,  color: '#F3E6C8', tries: [[1, 24]], label: 'البقاء لله' },
    { id: 'date',     kind: 'n', wt: 700, size: 36, lh: 1.25, color: '#F0E2C0', tries: [[1, 24]], label: 'سطر التاريخ' },
    { id: 'mercy',    kind: 'n', wt: 700, size: 36, lh: 1.25, color: '#F0E2C0', tries: [[1, 24]], label: 'سطر الرحمة' },
    { id: 'name',     kind: 'n', wt: 700, size: 68, lh: 1.2,  color: '#FFF4DE', tries: [[1, 46], [2, 24]], label: 'اسم المتوفى' },
    { id: 'funeral',  kind: 'n', wt: 700, size: 34, lh: 1.3,  color: '#EBDDB8', tries: [[3, 24]], gold: '#E7C05E', gap: 10, label: 'سطر الجنازة' }
  ];
  var BLK = {}; BL.forEach(function (b) { BLK[b.id] = b; });
  var F = { closing: { x: 536, y: 562, w: 740, h: 158, wt: 700, size: 40, lh: 49, maxLines: 3, ink: '#0A0602', red: '#81150F' } };
  F.closing.cx = F.closing.x + F.closing.w / 2;           /* 906 */
  F.closing.cy = F.closing.y + F.closing.h / 2;           /* 641 */

  var SIG = { y: 722, frameH: 52, pad: 18, mark: 40, gap: 10, size: 36, wt: 700, color: '#F3E6C8', accent: '#E7C05E', leftX: 10, maxTextW: 360, text: 'مجلة مناسبات صراوة' };

  /* ---------- القوالب ----------
     كل قالب = خلفية PNG بنفس المقاسات والفتحة الشفافة للصورة (نفس spec.json) + ألوان اختيارية.
     لإضافة قالب جديد: حط الـ PNG في assets/obituary/ وزوّد سطر هنا.
     ملحوظة: القالبين 2 و3 نسخ بألوان مختلفة من نفس الخلفية، بدّل ملفاتهم بتصميمك. */
  var TEMPLATES = [
    { id: 't1', name: 'القالب الذهبي', bg: 'assets/obituary/background.png' },
    { id: 't2', name: 'القالب الفضي', bg: 'assets/obituary/background2.png', headline: '#D9DEE6', gold: '#E6EAF0', sig: '#EEF1F5', accent: '#D9DEE6' },
    { id: 't3', name: 'القالب الأخضر', bg: 'assets/obituary/background3.png', headline: '#8FE8C0', gold: '#8FE8C0', sig: '#E6F7EE', accent: '#8FE8C0' }
  ];
  var BASE_COL = { headline: '#E7C05E', gold: '#E7C05E', sig: '#F3E6C8', accent: '#E7C05E' };
  var tplImgs = {}, curTpl = 0;

    var DEFAULTS = {
    headline: 'متوفى',
    baqaa: 'البقاء لله والدوام لله',
    date: 'توفي اليوم الأربعاء (2026/11/18)',
    mercy: 'إلى رحمة الله تعالى المغفور له بإذن الله تعالى',
    name: 'الحاج/ عبد الرحمن محمد',
    funeral: 'وتشييع الجنازة عقب صلاة العصر من المسجد الكبير\nوالدفنه بالمقابر القديمة',
    closing: 'هذا وتتقدم (صفحة مناسبات صراوة)\nبخالص التعازي لجميع الأسرة وإلى جميع الأهل والأقارب\nوندعو المولى عز وجل أن يتغمد الفقيد بواسع رحمته'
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
  function logoW() { return SIG.mark * logo.naturalWidth / logo.naturalHeight; }
  function logoMark(s) {
    var k = 'lg' + s + SIG.accent;
    if (cache[k]) return cache[k];
    var c = document.createElement('canvas');
    c.width = Math.round(logoW() * s); c.height = Math.round(SIG.mark * s);
    var g = c.getContext('2d');
    g.drawImage(logo, 0, 0, c.width, c.height);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = SIG.accent;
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
  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  /* توقيع المجلة جوه إطار: الإطار بيبدأ من الشمال (x=440)، النص جواه والأيقونة (اللوجو) على يمين النص */
  function drawSigs(ctx, sc, warn) {
    if (!ui.sigMg.checked) return;
    var m = SIG.mark, cy = SIG.y, lw = logoW(), t = SIG.text;
    sigFit(ctx, t, warn, 'توقيع المجلة');
    var w = ctx.measureText(t).width;
    var fw = SIG.pad + w + SIG.gap + lw + SIG.pad, fx = SIG.leftX, fy = cy - SIG.frameH / 2;
    roundRectPath(ctx, fx, fy, fw, SIG.frameH, SIG.frameH / 2);
    ctx.fillStyle = 'rgba(5,5,5,0.82)'; ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = SIG.accent; ctx.stroke();
    ctx.fillStyle = SIG.color;
    ctx.fillText(t, fx + SIG.pad + w / 2, cy);
    ctx.drawImage(logoMark(sc), fx + SIG.pad + w + SIG.gap, cy - m / 2, lw, m);
  }

  /* ---------- رسم النصوص ---------- */
  var GOLD_RE = function () { return /صلاة\s+(?:العصر|الظهر|المغرب|العشاء|الفجر|الجمعة)/g; };

  /* يلف الفقرات على كلمات بحيث كل سطر <= maxW. يرجّع مصفوفة أسطر، كل سطر مصفوفة أجزاء ملونة */
  function wrapParas(ctx, ps, rules, base, maxW, sp) {
    var lines = [];
    ps.forEach(function (p) {
      var cur = [];
      colorWords(p, rules, base).forEach(function (w) {
        var trial = cur.concat([w]);
        if (cur.length && segsW(ctx, segsOf(trial), sp) > maxW) { lines.push(cur); cur = [w]; } else cur = trial;
      });
      if (cur.length) lines.push(cur);
    });
    return lines.map(segsOf);
  }
  function blockParas(b) {
    if (b.id === 'funeral') return paras('f-funeral');
    var t = $('f-' + b.id).value.replace(/\s+/g, ' ').trim();
    return t ? [t] : [];
  }
  /* يحسب أسطر الكتلة وحجم خطها بالنسبة k (كل المحاولات بالترتيب لحد ما تنفع) */
  function layoutBlock(ctx, b, k) {
    var ps = blockParas(b);
    if (!ps.length) return null;
    var rules = b.gold ? [{ re: GOLD_RE(), color: b.gold }] : [];
    var start = Math.max(MIN, Math.round(b.size * k)), res = null, i, s, lines, mw, sp;
    for (i = 0; i < b.tries.length && !res; i++) {
      var maxL = b.tries[i][0], minS = Math.min(start, b.tries[i][1]);
      for (s = start; s >= minS; s--) {
        ctx.font = font(b.kind, b.wt, s); sp = spaceW(ctx);
        lines = wrapParas(ctx, ps, rules, b.color, TW, sp);
        mw = Math.max.apply(null, lines.map(function (l) { return segsW(ctx, l, sp); }));
        if (lines.length <= maxL && mw <= TW) { res = { b: b, s: s, sp: sp, lines: lines, ok: true }; break; }
      }
      if (i === b.tries.length - 1 && !res) res = { b: b, s: minS, sp: sp, lines: lines, ok: false, mw: mw };
    }
    res.lh = Math.round(res.s * b.lh);
    res.h = res.lines.length * res.lh;
    return res;
  }
  function drawTextZone(ctx, warn) {
    var k = 1, L, total;
    for (;;) {
      L = BL.map(function (b) { return layoutBlock(ctx, b, k); }).filter(Boolean);
      total = 0;
      L.forEach(function (x, i) { total += x.h + (i ? 4 + (x.b.gap || 0) : 0); });
      if (total <= ZONE.h || k <= 0.55) break;
      k -= 0.03;
    }
    if (total > ZONE.h + 0.5) warn.push('النصوص كتير (المساحة مش كفاية)');
    var y = ZONE.y + Math.max(0, (ZONE.h - total) / 2);
    L.forEach(function (x, i) {
      if (i) y += 4 + (x.b.gap || 0);
      if (!x.ok) warn.push(x.b.label);
      ctx.font = font(x.b.kind, x.b.wt, x.s);
      x.lines.forEach(function (l, j) { drawSegs(ctx, l, CX, y + x.lh * j + x.lh / 2, x.sp); });
      y += x.h;
    });
  }

  function drawClosing(ctx, warn) {
    var c = F.closing, ps = paras('f-closing');
    if (!ps.length) return;
    var rules = [{ re: /\(صفحة مناسبات صراوة\)/g, color: c.red }], s = c.size, lines, sp, mw;
    for (;;) {
      ctx.font = font('n', c.wt, s);
      sp = spaceW(ctx);
      lines = wrapParas(ctx, ps, rules, c.ink, c.w, sp);
      mw = Math.max.apply(null, lines.map(function (l) { return segsW(ctx, l, sp); }));
      if ((lines.length <= c.maxLines && mw <= c.w) || s <= MIN) break;
      s--;
    }
    if (lines.length > c.maxLines || mw > c.w + 0.5) warn.push('الجملة الختامية طويلة (وصلت لأقل حجم)');
    var lh = Math.round(c.lh * s / c.size), top = c.cy - lines.length * lh / 2;
    lines.forEach(function (l, i) { drawSegs(ctx, l, c.cx, top + lh * i + lh / 2, sp); });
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
    drawTextZone(ctx, warn);
    drawClosing(ctx, warn);
    drawSigs(ctx, sc, warn);
    ctx.restore();
    return warn;
  }

  function applyTemplate(i) {
    var t = TEMPLATES[i];
    curTpl = i;
    BLK.headline.color = t.headline || BASE_COL.headline;
    BLK.funeral.gold = t.gold || BASE_COL.gold;
    SIG.color = t.sig || BASE_COL.sig;
    SIG.accent = t.accent || BASE_COL.accent;
    bg = tplImgs[t.id];
  }
  function chooseTemplate(i) {
    var t = TEMPLATES[i];
    if (tplImgs[t.id]) { applyTemplate(i); schedule(); return; }
    $('load').hidden = false; $('load').textContent = 'جارٍ تحميل القالب...';
    loadImg(t.bg).then(function (img) {
      tplImgs[t.id] = img; $('load').hidden = true;
      applyTemplate(i); schedule();
    }).catch(function () {
      $('load').hidden = true; $('tpl').value = String(curTpl);
      note('تعذّر تحميل القالب: ' + t.name);
    });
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
      .concat([SIG.text]).join(' ');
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

  /* ---------- التاريخ من التقويم ---------- */
  var DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function dateLine() {
    var v = $('f-dpick').value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return;
    var y = +v.slice(0, 4), m = +v.slice(5, 7), d = +v.slice(8, 10), dt = new Date(y, m - 1, d), now = new Date();
    var today = dt.getFullYear() === now.getFullYear() && dt.getMonth() === now.getMonth() && dt.getDate() === now.getDate();
    var fem = document.querySelector('input[name=sex]:checked').value === 'f';
    $('f-date').value = (fem ? 'توفيت' : 'توفي') + (today ? ' اليوم ' : ' يوم ') + DAYS[dt.getDay()] + ' (' + y + '/' + p2(m) + '/' + p2(d) + ')';
    schedule();
  }
  function openPicker() {
    var p = $('f-dpick');
    try { if (p.showPicker) p.showPicker(); else p.focus(); } catch (e) { p.focus(); }
  }

  /* ---------- تحويل إلى مقال ---------- */
  var VERSE = 'إِنَّا لِلَّهِ وَإِنَّا إِلَيْهِ رَاجِعُونَ';
  function hashtag(s) { s = (s || '').replace(/\s+/g, ' ').trim(); return s ? '#' + s.replace(/ /g, '_') : ''; }
  function one(id) { return $(id).value.replace(/\s+/g, ' ').trim(); }
  function articleData() {
    var fem = document.querySelector('input[name=sex]:checked').value === 'f';
    var title = (fem ? 'توفيت ' : 'توفي ') + one('f-name');
    var parts = [hashtag($('f-headline').value), hashtag($('f-baqaa').value), one('f-date'), one('f-mercy'), one('f-name')]
      .concat(paras('f-funeral'), [VERSE], paras('f-closing'))
      .filter(Boolean);
    return { title: title.trim(), body: parts.join('\n\n') };
  }
  function toArticle() {
    var d = articleData(), btn = $('b-art');
    if (!(window.parent && window.parent !== window)) {
      var txt = d.title + '\n\n' + d.body;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function () { note('تم نسخ نص المقال (العنوان + التفاصيل). الصقه في مقال جديد.'); },
          function () { note('تعذّر النسخ تلقائيًا. افتح الصفحة من لوحة التحكم.'); });
      } else note('افتح الصفحة من لوحة التحكم عشان التحويل لمقال يشتغل.');
      return;
    }
    btn.disabled = true; note('جارٍ تجهيز الصورة والمقال...');
    loadFonts().then(function () {
      if (!fontsOK) { note('الخطوط العربية لسه ما اتحمّلتش — جرّب تاني بعد ما الاتصال يظبط.'); btn.disabled = false; return; }
      var c = document.createElement('canvas');
      c.width = W * EXPORT_SCALE; c.height = H * EXPORT_SCALE;
      draw(c.getContext('2d'), EXPORT_SCALE);
      var img = c.toDataURL('image/jpeg', 0.92), dp = $('f-dpick').value;
      window.parent.postMessage({ type: 'obit-article', title: d.title, body: d.body, image: img, name: fileName().replace(/\.png$/, ''), eventdate: dp }, location.origin);
      note('تم فتح مقال جديد: النص في الحقول والصورة اتضافت كصورة رئيسية.');
      btn.disabled = false;
    });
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
    ui.sigMg = $('s-mg');
    pv = $('cv'); pctx = pv.getContext('2d');
    ['headline', 'baqaa', 'date', 'mercy', 'name', 'funeral', 'closing'].forEach(function (k) {
      $('f-' + k).value = DEFAULTS[k];
      $('f-' + k).addEventListener('input', schedule);
    });
    ui.sigMg.addEventListener('change', schedule);
    var sel = $('tpl');
    TEMPLATES.forEach(function (t, i) { var o = document.createElement('option'); o.value = String(i); o.textContent = t.name; sel.appendChild(o); });
    sel.addEventListener('change', function () { chooseTemplate(+sel.value); });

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
    var dp = $('f-dpick');
    dp.value = '2026-11-18';
    dp.addEventListener('change', dateLine);
    dp.addEventListener('click', openPicker);
    $('f-date').addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPicker(); } });
    $('f-photo').addEventListener('change', onFile);
    $('b-dl').addEventListener('click', download);
    $('b-art').addEventListener('click', toArticle);
    bindGestures();
    syncPhotoUI();

    if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', schedule);

    /* الخلفية واللوجو يتحمّلوا مرة واحدة، والخطوط لازم تخلص قبل أول رسم */
    Promise.all([loadImg(TEMPLATES[0].bg), loadImg('assets/obituary/logo.png'), loadFonts()])
      .then(function (r) {
        tplImgs[TEMPLATES[0].id] = r[0]; logo = r[1]; applyTemplate(0); ready = true;
        $('load').hidden = true;
        if (!fontsOK) note('تنبيه: الخطوط العربية ما اتحمّلتش. المعاينة بخط بديل والتنزيل هيتمنع لحد ما تتحمّل.');
        render();
      })
      .catch(function (e) { $('load').textContent = 'تعذّر تحميل ملفات الصفحة: ' + (e && e.message || ''); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
