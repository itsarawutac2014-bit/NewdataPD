/**
 * Dashboard V55 Motion Engine
 * Adds modern SaaS dashboard motion across all PD dashboard pages:
 * - Coordinated staggered card/section reveals after LiveSyncSplash completes
 * - Smooth KPI number roll-up animation preserving %, commas, decimals, and units
 * - Tactile card lift + diagonal light sheen + button press + smooth progress bars
 * - Staggered wave/sweep animations for Chart.js bar, line, and doughnut charts
 */
(function (global) {
  'use strict';

  const MOTION_STYLE_ID = 'pd-v55-motion-style';

  const COUNTUP_SELECTORS = [
    '#kpi-actual-waste',
    '#kpi-total-consumption',
    '#kpi-total-output',
    '#top-card-con-remaining',
    '#top-card-out-remaining',
    '#top-card-con-target',
    '#top-card-out-target',
    '#kpi-total-emp',
    '#kpi-shift-a',
    '#kpi-shift-b',
    '#kpi-passed-probation',
    '#kpi-target-output',
    '#kpi-actual-output',
    '#kpi-diff-output',
    '#kpi-percent-achieved',
    '#kpi-target-total',
    '#kpi-actual-total',
    '#kpi-diff-total',
    '#kpi-achieved-pct',
    '#kpi-running-days',
    '#score-pct-badge',
    '.v55-countup'
  ];

  let revealTriggered = false;
  let revealObserver = null;
  let visibilityHandlerInstalled = false;
  const activeRafMap = new WeakMap();

  function injectMotionStyles() {
    if (document.getElementById(MOTION_STYLE_ID) || !document.head) return;
    const style = document.createElement('style');
    style.id = MOTION_STYLE_ID;
    style.textContent = `
      /* V55 Staggered Reveal */
      .v55-reveal {
        opacity: 0;
        transform: translateY(20px) scale(0.985);
        will-change: opacity, transform;
      }
      .v55-reveal.v55-in {
        opacity: 1 !important;
        transform: translateY(0) scale(1) !important;
        transition:
          opacity 0.56s cubic-bezier(0.16, 1, 0.3, 1) var(--v55-delay, 0ms),
          transform 0.56s cubic-bezier(0.16, 1, 0.3, 1) var(--v55-delay, 0ms),
          box-shadow 0.24s ease,
          border-color 0.24s ease !important;
      }

      /* Interactive Card Lift & Sheen */
      .v55-card-interactive {
        position: relative;
        transition:
          transform 0.26s cubic-bezier(0.16, 1, 0.3, 1),
          box-shadow 0.26s cubic-bezier(0.16, 1, 0.3, 1),
          border-color 0.22s ease;
      }
      .v55-card-interactive:hover {
        transform: translateY(-4px);
        box-shadow: 0 20px 34px -14px rgba(15, 23, 42, 0.24), 0 8px 16px -6px rgba(15, 23, 42, 0.1) !important;
      }

      /* Sheen sweep for gradient / dark KPI cards */
      .v55-card-sheen {
        overflow: hidden;
      }
      .v55-card-sheen::after {
        content: '';
        position: absolute;
        top: 0;
        left: -130%;
        width: 55%;
        height: 100%;
        background: linear-gradient(105deg, transparent 0%, rgba(255, 255, 255, 0.14) 50%, transparent 100%);
        transform: skewX(-18deg);
        pointer-events: none;
        transition: left 0.65s cubic-bezier(0.16, 1, 0.3, 1);
      }
      .v55-card-sheen:hover::after {
        left: 145%;
      }

      /* Tactile Nav Links & Buttons */
      header nav a,
      section button,
      .btn-v55,
      button[class*="rounded-xl"],
      a[class*="rounded-xl"] {
        transition:
          transform 0.18s cubic-bezier(0.16, 1, 0.3, 1),
          box-shadow 0.18s ease,
          background-color 0.18s ease,
          filter 0.18s ease;
      }
      header nav a:hover {
        transform: translateY(-1.5px);
      }
      header nav a:active,
      section button:active,
      button[class*="rounded-xl"]:active {
        transform: scale(0.97);
      }

      /* Table Row Smooth Highlight */
      table tbody tr {
        transition: background-color 0.16s ease;
      }

      /* Progress Bars Smooth Ease */
      [id*="bar"][style*="width"],
      .progress-bar {
        transition: width 0.85s cubic-bezier(0.16, 1, 0.3, 1) !important;
      }

      @media (prefers-reduced-motion: reduce) {
        .v55-reveal {
          opacity: 1 !important;
          transform: none !important;
          transition: none !important;
        }
        .v55-card-interactive:hover,
        header nav a:hover {
          transform: none !important;
        }
        .v55-card-sheen::after {
          display: none !important;
        }
      }

      @media print {
        .v55-reveal {
          opacity: 1 !important;
          transform: none !important;
          transition: none !important;
          animation: none !important;
        }
        .v55-card-sheen::after {
          display: none !important;
        }
      }
    `;
    document.head.appendChild(style);
  }

  function getChartAnimationConfig(chartType) {
    const base = {
      duration: 240,
      easing: 'easeOutCubic'
    };
    if (chartType === 'doughnut' || chartType === 'pie') {
      base.animateRotate = true;
      base.animateScale = false;
    }
    return base;
  }

  function resolveChartCanvasElement(item) {
    if (!item) return null;
    if (typeof HTMLCanvasElement !== 'undefined' && item instanceof HTMLCanvasElement) return item;
    if (item.canvas && typeof HTMLCanvasElement !== 'undefined' && item.canvas instanceof HTMLCanvasElement) return item.canvas;
    if (typeof item === 'string') return document.getElementById(item);
    return null;
  }

  function installChartJsStabilityGuard() {
    if (typeof global.Chart !== 'function' || global.Chart.__pdStabilityGuarded) return;
    const OrigChart = global.Chart;

    if (!visibilityHandlerInstalled && typeof document !== 'undefined') {
      visibilityHandlerInstalled = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        const instances = OrigChart.instances ? Object.values(OrigChart.instances) : [];
        instances.forEach(ch => {
          try {
            if (!ch || ch._destroyed || !ch.canvas || !ch.canvas.isConnected) return;
            if ((ch.width || 0) < 10 || (ch.height || 0) < 10 || (ch.canvas.width || 0) < 10 || (ch.canvas.height || 0) < 10) {
              ch.resize();
              ch.update('none');
            } else {
              ch.draw();
            }
          } catch (e) {}
        });
      });
    }

    const guardedChart = new Proxy(OrigChart, {
      construct(Target, args) {
        const item = args[0];
        const config = args[1];
        const canvasEl = resolveChartCanvasElement(item);
        const isLiveCanvas = Boolean(canvasEl && canvasEl.isConnected);

        if (isLiveCanvas) {
          try {
            const prev = typeof Target.getChart === 'function' ? Target.getChart(canvasEl) : null;
            if (prev) {
              try { if (typeof prev.stop === 'function') prev.stop(); } catch (e) {}
              try { if (typeof prev.destroy === 'function') prev.destroy(); } catch (e) {}
            }
          } catch (e) {}

          try {
            canvasEl.width = 0;
            canvasEl.height = 0;
            canvasEl.removeAttribute('width');
            canvasEl.removeAttribute('height');
            if (canvasEl.style.width === '100%') canvasEl.style.width = '';
            if (canvasEl.style.height === '100%') canvasEl.style.height = '';
            canvasEl.style.display = 'block';
          } catch (e) {}

          if (config && config.options && config.options.transitions) {
            config.options.transitions.resize = { animation: { duration: 0 } };
          }
        }

        const chart = Reflect.construct(Target, args, Target);

        if (isLiveCanvas && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            try {
              if (!chart || chart._destroyed || !chart.canvas || !chart.canvas.isConnected) return;
              const badSize = (chart.width || 0) < 10 || (chart.height || 0) < 10 || (canvasEl.width || 0) < 10 || (canvasEl.height || 0) < 10;
              if (!badSize) return;

              const parent = canvasEl.parentElement;
              if (parent && parent.clientWidth >= 10 && parent.clientHeight >= 10) {
                chart.resize();
                chart.update('none');
              } else if (parent && typeof ResizeObserver !== 'undefined') {
                let healed = false;
                const ro = new ResizeObserver(() => {
                  if (healed) return;
                  if (parent.clientWidth >= 10 && parent.clientHeight >= 10) {
                    healed = true;
                    ro.disconnect();
                    try {
                      if (chart && !chart._destroyed && chart.canvas && chart.canvas.isConnected) {
                        chart.resize();
                        chart.update('none');
                      }
                    } catch (e) {}
                  }
                });
                ro.observe(parent);
                setTimeout(() => { try { ro.disconnect(); } catch (e) {} }, 5000);
              }
            } catch (e) {}
          });
        }

        return chart;
      }
    });

    try { guardedChart.__pdStabilityGuarded = true; } catch (e) {}
    global.Chart = guardedChart;
  }

  function configureChartJsDefaults() {
    if (typeof global.Chart === 'undefined' || !global.Chart.defaults) return;
    installChartJsStabilityGuard();
    // Preserve all Chart.defaults.animation keys (delay, duration, easing, fn, from, loop, to, type)
    if (global.Chart.defaults.animation && typeof global.Chart.defaults.animation === 'object') {
      Object.assign(global.Chart.defaults.animation, {
        duration: 240,
        easing: 'easeOutCubic',
        delay: undefined
      });
    } else {
      global.Chart.defaults.animation = {
        delay: undefined,
        duration: 240,
        easing: 'easeOutCubic',
        fn: undefined,
        from: undefined,
        loop: undefined,
        to: undefined,
        type: undefined
      };
    }
    if (!global.Chart.defaults.transitions) global.Chart.defaults.transitions = {};
    global.Chart.defaults.transitions.active = { animation: { duration: 120 } };
    global.Chart.defaults.transitions.resize = { animation: { duration: 0 } };
  }

  function parseNumericDisplay(text) {
    const raw = String(text || '').trim();
    if (!raw || raw === '-' || raw === '--' || raw.includes('NaN') || raw.includes('Infinity')) return null;
    // Match optional leading +/- or symbol, first formatted number, and any trailing suffix (like '%', ' กก.')
    const match = raw.match(/^([^0-9+-]*?)([+-]?\d[\d,]*(?:\.\d+)?)(.*)$/);
    if (!match) return null;
    const prefix = match[1] || '';
    const numStr = match[2];
    const suffix = match[3] || '';
    // Avoid animating date strings like 1/12/2026 or time strings like 08:00
    if (/^[/:]/.test(suffix.trim())) return null;
    const value = parseFloat(numStr.replace(/,/g, ''));
    if (!Number.isFinite(value)) return null;
    const dotIdx = numStr.indexOf('.');
    const decimals = dotIdx !== -1 ? (numStr.length - dotIdx - 1) : 0;
    const hasComma = numStr.includes(',');
    const hadPlus = numStr.startsWith('+');
    return { raw, prefix, suffix, value, decimals, hasComma, hadPlus };
  }

  function formatNumberLike(val, meta) {
    let fixed = meta.decimals > 0 ? val.toFixed(meta.decimals) : String(Math.round(val));
    if (meta.hasComma) {
      const parts = fixed.split('.');
      parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      fixed = parts.join('.');
    }
    if (meta.hadPlus && val > 0 && !fixed.startsWith('+')) {
      fixed = '+' + fixed;
    }
    return `${meta.prefix}${fixed}${meta.suffix}`;
  }

  function animateCountUp(el, fromZero = false) {
    if (!el || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return;
    if (el.dataset.v55Animating === '1') return;

    const currentText = (el.textContent || '').trim();
    const parsed = parseNumericDisplay(currentText);
    if (!parsed) return;

    const prevTarget = parseFloat(el.dataset.v55LastTarget || '');
    const startVal = fromZero ? 0 : (Number.isFinite(prevTarget) ? prevTarget : 0);
    const endVal = parsed.value;

    if (!fromZero && Number.isFinite(prevTarget) && Math.abs(prevTarget - endVal) < 1e-6) {
      return;
    }

    el.dataset.v55LastTarget = String(endVal);
    if (Math.abs(endVal - startVal) < 1e-6) return;

    const existingRaf = activeRafMap.get(el);
    if (existingRaf) cancelAnimationFrame(existingRaf);

    const duration = 680;
    const startTime = performance.now();
    el.dataset.v55Animating = '1';

    function step(now) {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3); // easeOutCubic
      const cur = startVal + (endVal - startVal) * eased;
      el.textContent = t >= 1 ? parsed.raw : formatNumberLike(cur, parsed);

      if (t < 1) {
        const rafId = requestAnimationFrame(step);
        activeRafMap.set(el, rafId);
      } else {
        delete el.dataset.v55Animating;
        activeRafMap.delete(el);
      }
    }

    const rafId = requestAnimationFrame(step);
    activeRafMap.set(el, rafId);
  }

  function attachCountUpObservers() {
    const els = document.querySelectorAll(COUNTUP_SELECTORS.join(','));
    els.forEach(el => {
      if (el.dataset.v55Observed === '1') return;
      el.dataset.v55Observed = '1';
      const parsed = parseNumericDisplay(el.textContent);
      if (parsed) el.dataset.v55LastTarget = String(parsed.value);

      const obs = new MutationObserver(() => {
        if (el.dataset.v55Animating === '1') return;
        animateCountUp(el, false);
      });
      obs.observe(el, { childList: true, characterData: true, subtree: true });
    });
  }

  function replayAllCountUps() {
    const els = document.querySelectorAll(COUNTUP_SELECTORS.join(','));
    els.forEach(el => {
      const parsed = parseNumericDisplay(el.textContent);
      if (parsed && parsed.value !== 0) {
        animateCountUp(el, true);
      }
    });
  }

  function getRevealTargets() {
    const targets = [];
    const mainEl = document.querySelector('main') || document.getElementById('app-content') || document.querySelector('.container-fluid');
    if (mainEl) {
      Array.from(mainEl.children).forEach(ch => {
        if (!ch || ch.id === 'pd-live-sync-splash' || ch.id === 'pd-action-toast-container') return;
        const tag = ch.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE') return;
        if (ch.classList.contains('hidden')) return;
        targets.push(ch);
      });
    }

    // Also include KPI card grids inside top sections so individual cards cascade nicely
    document.querySelectorAll(
      '#card-con-box, #card-out-box, [id^="kpi-"], .kpi-card, .bhs-stat-card'
    ).forEach(el => {
      const card = el.closest('[class*="rounded-2xl"], [class*="rounded-3xl"], .card');
      if (card && !targets.includes(card) && !card.closest('header')) {
        targets.push(card);
      }
    });

    return targets;
  }

  function decorateInteractiveCards() {
    // KPI & Summary gradient cards get hover lift + sheen
    document.querySelectorAll(
      '#card-con-box, #card-out-box, [class*="bg-gradient-to-"].rounded-2xl, [class*="bg-gradient-to-"].rounded-3xl'
    ).forEach(el => {
      if (el.closest('header') || el.closest('nav') || el.closest('#pd-live-sync-splash')) return;
      el.classList.add('v55-card-interactive', 'v55-card-sheen');
    });

    // Subtle lift on standard white dashboard cards (exclude giant scroll tables to avoid blur/stacking quirks)
    document.querySelectorAll('main > section, main > div.bg-white').forEach(el => {
      if (el.offsetHeight > 0 && el.offsetHeight < 560) {
        el.classList.add('v55-card-interactive');
      }
    });
  }

  function setupReveals(immediate) {
    const targets = getRevealTargets();
    if (!targets.length) return;

    if (!revealObserver && typeof IntersectionObserver !== 'undefined') {
      revealObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            entry.target.classList.add('v55-in');
            revealObserver.unobserve(entry.target);
          }
        });
      }, { threshold: 0.04, rootMargin: '60px 0px' });
    }

    targets.forEach((el, idx) => {
      if (!el.classList.contains('v55-reveal')) {
        el.classList.add('v55-reveal');
        el.style.setProperty('--v55-delay', `${Math.min(idx * 55, 360)}ms`);
      }
      if (immediate) {
        requestAnimationFrame(() => el.classList.add('v55-in'));
      } else if (revealObserver) {
        revealObserver.observe(el);
      } else {
        el.classList.add('v55-in');
      }
    });

    // Failsafe guarantee: never leave any section unrevealed past 950ms
    setTimeout(() => {
      document.querySelectorAll('.v55-reveal:not(.v55-in)').forEach(el => {
        el.classList.add('v55-in');
      });
    }, 950);
  }

  function triggerEntrance() {
    if (revealTriggered) return;
    revealTriggered = true;
    injectMotionStyles();
    configureChartJsDefaults();
    decorateInteractiveCards();
    attachCountUpObservers();
    setupReveals(false);
    replayAllCountUps();
  }

  function refresh() {
    injectMotionStyles();
    configureChartJsDefaults();
    decorateInteractiveCards();
    attachCountUpObservers();
    document.querySelectorAll('.v55-reveal').forEach(el => el.classList.add('v55-in'));
  }

  // Hook Splash completion so animations play right as live data appears
  global.addEventListener('pd:liveSyncComplete', () => {
    setTimeout(triggerEntrance, 60);
  });

  document.addEventListener('DOMContentLoaded', () => {
    injectMotionStyles();
    configureChartJsDefaults();
    const hasSplash = Boolean(document.getElementById('pd-live-sync-splash'));
    if (!hasSplash) {
      triggerEntrance();
    } else {
      // Pre-attach observers quietly while splash is up
      decorateInteractiveCards();
      attachCountUpObservers();
      // Safety fallback in case splash finished before listener attached
      setTimeout(() => {
        if (!document.getElementById('pd-live-sync-splash')) {
          triggerEntrance();
        }
      }, 400);
    }
  });

  // Ensure SPA route changes on machine.html smoothly decorate new cards
  global.addEventListener('hashchange', () => {
    setTimeout(refresh, 120);
  });

  try {
    installChartJsStabilityGuard();
  } catch (e) {}

  global.DashboardMotion = {
    triggerEntrance,
    refresh,
    animateCountUp,
    replayAllCountUps,
    getChartAnimationConfig,
    installChartJsStabilityGuard
  };
})(window);
