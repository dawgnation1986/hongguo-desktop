(function () {
  var bar = document.getElementById('topbar');
  function onTopScroll() {
    if (!bar) return;
    bar.classList.toggle('scrolled', window.scrollY > 24);
  }
  window.addEventListener('scroll', onTopScroll, { passive: true });
  onTopScroll();

  var menu = document.getElementById('mobileMenu');
  if (menu) {
    menu.addEventListener('click', function () {
      var nav = document.querySelector('.nav');
      if (!nav) return;
      nav.style.display = nav.style.display === 'flex' ? 'none' : 'flex';
      nav.style.position = 'absolute';
      nav.style.top = '68px';
      nav.style.left = '0';
      nav.style.right = '0';
      nav.style.flexDirection = 'column';
      nav.style.background = 'rgba(13,13,16,.98)';
      nav.style.padding = '18px 24px';
      nav.style.gap = '14px';
      nav.style.borderBottom = '1px solid rgba(255,255,255,.08)';
    });
  }

  // 防止外链封面加载失败破坏布局
  document.querySelectorAll('img').forEach(function (img) {
    img.addEventListener('error', function () {
      var card = img.closest('.d-cover,.fan-card,.detail-poster');
      if (card && card.classList) card.classList.add('img-fail');
    });
  });

  /* 首页滚动舞台：向下滚动时扇形海报逐渐收拢为单排海报 + 标题标签 */
  var stage = document.getElementById('heroStage');
  var hero = document.getElementById('hero');
  var center = document.getElementById('heroCenter');
  var fan = document.getElementById('posterFan');
  var bg = document.getElementById('heroBg');
  var shade = document.getElementById('heroShade');
  var scrollHint = document.getElementById('scrollHint');
  var brand = hero ? hero.querySelector('.hero-brand') : null;
  var notice = hero ? hero.querySelector('.hero-notice') : null;
  var cards = fan ? Array.prototype.slice.call(fan.querySelectorAll('.fan-card')) : [];
  var reduce = false;
  try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}

  if (stage && hero && center && fan && cards.length && !reduce) {
    hero.classList.add('is-animated');
    stage.classList.add('is-animated');

    var geom = [];
    function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
    function smooth(t) { return t * t * (3 - 2 * t); }
    function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }

    function update() {
      var vh = window.innerHeight;
      var top = stage.getBoundingClientRect().top + window.scrollY;
      var dist = Math.max(1, stage.offsetHeight - vh);
      var raw = clamp((window.scrollY - top) / dist, 0, 1);
      var p = easeInOut(raw);
      var i;
      for (i = 0; i < geom.length; i++) {
        var g = geom[i];
        var x = g.fx + (g.tx - g.fx) * p;
        var y = g.fy + (g.ty - g.fy) * p;
        var r = g.fr * (1 - p);
        g.el.style.transform = 'translate3d(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px,0) rotate(' + r.toFixed(2) + 'deg)';
        var meta = g.meta;
        if (meta) {
          var m = smooth(clamp((raw - 0.5) / 0.32, 0, 1));
          meta.style.opacity = m.toFixed(3);
          meta.style.transform = 'translateY(' + ((1 - m) * 12).toFixed(1) + 'px)';
          meta.style.pointerEvents = m > 0.65 ? 'auto' : 'none';
        }
      }
      // 最终态下移标题块，避免被 68px 固定顶栏遮挡；卡片区域相应留出间距。
      var shiftY = -vh * 0.012 * p;
      var scale = 1 - 0.14 * p;
      center.style.transform = 'translate3d(0,' + shiftY.toFixed(1) + 'px,0) scale(' + scale.toFixed(4) + ')';
      if (brand) brand.style.opacity = String(clamp(1 - p * 2.2, 0, 1));
      if (notice) notice.style.opacity = String(clamp(1 - p * 2.0, 0, 1));
      if (scrollHint) {
        var sh = clamp(1 - p * 4.5, 0, 1);
        scrollHint.style.opacity = String(sh);
        scrollHint.style.pointerEvents = sh > 0.06 ? 'auto' : 'none';
      }
      if (bg) {
        bg.style.opacity = String(0.42 - 0.27 * p);
        bg.style.transform = 'scale(' + (1.1 - 0.07 * p).toFixed(3) + ')';
      }
      if (shade) shade.style.opacity = String(0.55 + 0.45 * p);
    }

    function measure() {
      var vw = window.innerWidth;
      var vh = window.innerHeight;
      var narrow = vw < 760;
      var n = cards.length;
      geom = [];
      for (var i = 0; i < n; i++) {
        var el = cards[i];
        var cw = el.offsetWidth || 164;
        var ch = el.offsetHeight || 244;
        var tx, ty, fx, fy, fr;
        if (narrow) {
          var cols = Math.min(3, n);
          var rows = Math.ceil(n / cols);
          var col = i % cols;
          var row = Math.floor(i / cols);
          var rowCols = Math.min(cols, n - row * cols);
          tx = (col - (rowCols - 1) / 2) * (cw + 8);
          ty = (row - (rows - 1) / 2) * (ch + 62) + vh * 0.15;
          fx = (i - (n - 1) / 2) * vw * 0.23;
          fy = vh * 0.24 + row * 34 + Math.abs(i - (n - 1) / 2) * 16;
          fr = (i - (n - 1) / 2) * 8;
        } else {
          var gap = Math.max(10, Math.min(18, vw * 0.011));
          tx = (i - (n - 1) / 2) * (cw + gap);
          ty = Math.max(vh * 0.105, 108);
          var k = n > 1 ? (i - (n - 1) / 2) / ((n - 1) / 2) : 0;
          var spread = Math.min(vw * 0.415, 610);
          fx = k * spread;
          fy = vh * 0.335 + Math.abs(k) * vh * 0.035;
          fr = k * 23;
        }
        el.style.opacity = '1';
        geom.push({ el: el, meta: el.querySelector('.fan-meta'), tx: tx, ty: ty, fx: fx, fy: fy, fr: fr });
      }
      update();
    }

    var ticking = false;
    function onStageScroll() {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(function () { ticking = false; update(); });
    }
    var resizeTimer = null;
    function onResize() {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(measure, 120);
    }
    window.addEventListener('scroll', onStageScroll, { passive: true });
    window.addEventListener('resize', onResize);
    window.addEventListener('load', measure);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(measure).catch(function () {});
    }
    measure();
  }
})();