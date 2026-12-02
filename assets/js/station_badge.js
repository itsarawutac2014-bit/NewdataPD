/**
 * Shared Vivid Station Badge Helper
 * Provides uniform vivid badge styling for production stations across all pages:
 * Host (Gold), M1/M2/M3/M5 (Emerald), SF-C/SF-B (Blue), DOUBLE (Violet),
 * Control (Cyan), Stacker (Rose), สำนักงาน (Indigo).
 */
(function (global) {
  'use strict';

  function escapeBadgeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function getVividStationBadgeStyle(stationStr, isLeader) {
    const st = String(stationStr || '-').trim();
    const upper = st.toUpperCase();

    if (isLeader || upper === 'HOST') {
      return { bg: '#f59e0b', text: '#0f172a', border: '#b45309', icon: 'fa-solid fa-helmet-safety', textLabel: st };
    }
    if (!st || st === '-' || upper === 'รอจัดตำแหน่ง') {
      return { bg: '#64748b', text: '#ffffff', border: '#475569', icon: 'fa-solid fa-user-clock', textLabel: st || '-' };
    }
    if (upper === 'M1' || upper === 'M2' || upper === 'M3' || upper === 'M5' || /^M\d+$/.test(upper)) {
      return { bg: '#059669', text: '#ffffff', border: '#065f46', icon: 'fa-solid fa-scroll', textLabel: st };
    }
    if (upper.includes('SF-C') || upper.includes('SF-B') || upper.includes('SINGLE')) {
      return { bg: '#2563eb', text: '#ffffff', border: '#1e3a8a', icon: 'fa-solid fa-gears', textLabel: st };
    }
    if (upper.includes('DOUBLE') || upper === 'DF') {
      return { bg: '#7c3aed', text: '#ffffff', border: '#4c1d95', icon: 'fa-solid fa-layer-group', textLabel: st };
    }
    if (upper.includes('CONTROL')) {
      return { bg: '#0891b2', text: '#ffffff', border: '#155e75', icon: 'fa-solid fa-desktop', textLabel: st };
    }
    if (upper.includes('STACKER')) {
      return { bg: '#e11d48', text: '#ffffff', border: '#9f1239', icon: 'fa-solid fa-boxes-stacked', textLabel: st };
    }
    if (upper.includes('สำนักงาน')) {
      return { bg: '#4f46e5', text: '#ffffff', border: '#312e81', icon: 'fa-solid fa-user-tie', textLabel: st };
    }
    return { bg: '#2563eb', text: '#ffffff', border: '#1d4ed8', icon: 'fa-solid fa-location-dot', textLabel: st };
  }

  function getVividStationBadgeHtml(stationStr, isLeader, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const style = getVividStationBadgeStyle(stationStr, isLeader);
    const size = opts.size || 'default';
    const prefix = opts.prefix ? String(opts.prefix) : '';

    let sizeCls = 'px-2.5 py-0.5 rounded-lg font-black text-xs shadow-xs';
    let minWidthStyle = 'min-width:56px;';
    let iconSize = 'text-[10px]';
    if (size === 'sm') {
      sizeCls = 'px-2 py-0.5 rounded-md font-black text-[10px] shadow-2xs';
      minWidthStyle = '';
      iconSize = 'text-[9px]';
    } else if (size === 'md') {
      sizeCls = 'px-3 py-1 rounded-xl font-black text-xs shadow-xs';
      minWidthStyle = '';
      iconSize = 'text-[10px]';
    }

    return `<span class="h2c-badge inline-flex items-center justify-center ${sizeCls}" style="background:${style.bg}; color:${style.text}; border:2px solid ${style.border}; ${minWidthStyle}"><span class="h2c-text"><i class="${style.icon} ${iconSize} mr-1"></i>${escapeBadgeHtml(prefix + style.textLabel)}</span></span>`;
  }

  global.getVividStationBadgeStyle = getVividStationBadgeStyle;
  global.getVividStationBadgeHtml = getVividStationBadgeHtml;
})(window);
