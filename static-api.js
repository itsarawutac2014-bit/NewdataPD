/**
 * static-api.js
 * ระบบจำลอง Backend PHP ฝั่ง Browser (Client-Side Serverless Engine)
 * ทำให้เว็บไซต์ทำงานบน GitHub Pages / Vercel / Cloudflare Pages ได้ฟรีตลอดชีพ 100%
 * โดยดึงข้อมูลสด (Real-time) จาก Google Sheets ผ่าน JSONP + ไฟล์ JSON ในโฟลเดอร์ data/
 */
(function () {
  'use strict';

  const DEFAULT_SHEET_ID = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';
  const origFetch = window.fetch.bind(window);

  const MONTH_NAMES_TH = {
    1: 'มกราคม', 2: 'กุมภาพันธ์', 3: 'มีนาคม', 4: 'เมษายน',
    5: 'พฤษภาคม', 6: 'มิถุนายน', 7: 'กรกฎาคม', 8: 'สิงหาคม',
    9: 'กันยายน', 10: 'ตุลาคม', 11: 'พฤศจิกายน', 12: 'ธันวาคม'
  };
  const MONTH_SHORT_TH = {
    1: 'ม.ค.', 2: 'ก.พ.', 3: 'มี.ค.', 4: 'เม.ย.',
    5: 'พ.ค.', 6: 'มิ.ย.', 7: 'ก.ค.', 8: 'ส.ค.',
    9: 'ก.ย.', 10: 'ต.ค.', 11: 'พ.ย.', 12: 'ธ.ค.'
  };
  const DAYS_IN_MONTH = {
    1: 31, 2: 28, 3: 31, 4: 30, 5: 31, 6: 30,
    7: 31, 8: 31, 9: 30, 10: 31, 11: 30, 12: 31
  };

  // Cache สำหรับเก็บข้อมูล Google Sheets ชั่วคราว + Deduplicate in-flight requests + Precomputed Snapshot
  const gvizCache = {};
  const inflightGviz = {};
  const staticJsonCache = {};
  const computedApiCache = {};
  let precomputedSnapshot = null;
  let precomputedSnapshotPromise = null;
  const CACHE_TTL_MS = 10 * 1000;

  function fetchGvizJsonp(sheetId, queryParam, forceRefresh = false) {
    const cacheKey = `${sheetId}__${queryParam}`;
    const now = Date.now();
    if (!forceRefresh && gvizCache[cacheKey] && (now - gvizCache[cacheKey].ts < CACHE_TTL_MS)) {
      return Promise.resolve(gvizCache[cacheKey].data);
    }
    if (!forceRefresh && inflightGviz[cacheKey]) {
      return inflightGviz[cacheKey];
    }

    const p = new Promise((resolve) => {
      const cbName = '__gviz_cb_' + Math.random().toString(36).slice(2) + '_' + Date.now();
      const script = document.createElement('script');
      let settled = false;

      const cleanup = () => {
        delete inflightGviz[cacheKey];
        try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(gvizCache[cacheKey] ? gvizCache[cacheKey].data : null);
      }, 14000);

      window[cbName] = function (resp) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        if (resp && resp.table) {
          gvizCache[cacheKey] = { ts: Date.now(), data: resp };
          // ล้าง computed cache เมื่อได้ข้อมูลสดใหม่จาก Google Sheets
          Object.keys(computedApiCache).forEach(k => {
            if (computedApiCache[k]?.source === 'precomputed_snapshot') {
              delete computedApiCache[k];
            }
          });
          resolve(resp);
        } else {
          resolve(null);
        }
      };

      script.onerror = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(gvizCache[cacheKey] ? gvizCache[cacheKey].data : null);
      };

      script.src = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=responseHandler:${cbName}&${queryParam}&_t=${Date.now()}`;
      document.head.appendChild(script);
    });

    inflightGviz[cacheKey] = p;
    return p;
  }

  async function fetchStaticJson(relPath, forceRefresh = false) {
    if (!forceRefresh && staticJsonCache[relPath] !== undefined) {
      return staticJsonCache[relPath];
    }
    try {
      const res = await origFetch(relPath);
      if (!res.ok) return null;
      const data = await res.json();
      staticJsonCache[relPath] = data;
      return data;
    } catch (e) {
      return null;
    }
  }

  function loadPrecomputedSnapshot() {
    if (precomputedSnapshot) return Promise.resolve(precomputedSnapshot);
    if (precomputedSnapshotPromise) return precomputedSnapshotPromise;
    precomputedSnapshotPromise = origFetch('data/waste_cache_2026.json')
      .then(r => (r.ok ? r.json() : null))
      .then(json => {
        if (json && json.items) {
          const shared = json.machineShared || {};
          Object.entries(json.items).forEach(([k, val]) => {
            const mac = k.split('_')[0];
            const sh = shared[mac];
            if (sh && val) {
              if (!val.yearlyTrend) val.yearlyTrend = sh.yearlyTrend || [];
              if (!val.weeklyTrend) val.weeklyTrend = sh.weeklyTrend || [];
              if (val.deptWaste) {
                if (!val.deptWaste.monthlyPct) val.deptWaste.monthlyPct = sh.deptMonthlyPct || [];
                if (!val.deptWaste.monthlyKg) val.deptWaste.monthlyKg = sh.deptMonthlyKg || [];
              }
            }
          });
          precomputedSnapshot = json.items;
        }
        return precomputedSnapshot;
      })
      .catch(() => null);
    return precomputedSnapshotPromise;
  }

  // เริ่มต้นดึงข้อมูล Precomputed Snapshot และ Warm-up Google Sheets ทันทีที่เปิดหน้าเว็บ
  loadPrecomputedSnapshot();
  setTimeout(() => {
    fetchGvizJsonp(DEFAULT_SHEET_ID, 'gid=0');
    fetchGvizJsonp(DEFAULT_SHEET_ID, 'sheet=' + encodeURIComponent('Waste '));
  }, 10);

  function makeJsonResponse(obj, status = 200) {
    return new Response(JSON.stringify(obj), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  }

  function round(val, decimals = 0) {
    const num = Number(val) || 0;
    if (decimals <= 0) return Math.round(num);
    const factor = Math.pow(10, decimals);
    return Math.round((num + Number.EPSILON) * factor) / factor;
  }

  function floatval(v) {
    if (typeof v === 'number') return isNaN(v) ? 0 : v;
    if (v === null || v === undefined || v === '') return 0;
    const s = String(v).replace(/,/g, '').trim();
    const n = parseFloat(s);
    return isNaN(n) ? 0 : n;
  }

  function extractWasteDayForMonth(cell, targetMonth) {
    if (!cell || typeof cell !== 'object') return null;
    const v = String(cell.v ?? '').trim();
    const f = String(cell.f ?? '').trim();
    const m = parseInt(targetMonth, 10);
    const mPad = String(m).padStart(2, '0');
    const re1 = new RegExp(`^(\\d{1,2})\\/${m}\\/\\d{2,4}$`);
    const re2 = new RegExp(`^(\\d{1,2})\\/${mPad}\\/\\d{2,4}$`);
    for (const cand of [f, v]) {
      if (!cand) continue;
      const dm = cand.match(re1) || cand.match(re2);
      if (dm) return parseInt(dm[1], 10);
    }
    const gdm = v.match(/^Date\(\d{4},(\d{1,2}),(\d{1,2})\)$/);
    if (gdm && (parseInt(gdm[1], 10) + 1) === m) {
      return parseInt(gdm[2], 10);
    }
    return null;
  }

  function resolveWaste11Code(code, desc) {
    const c = String(code ?? '').trim().toUpperCase();
    const d = String(desc ?? '').trim();
    const dLow = d.toLowerCase();
    const allowed = ['BL18', 'BL17', 'BL16', 'BL21', 'BL20', 'BL15', 'BL12', 'BL19', 'BL22', 'BL24', 'BL25'];
    if (allowed.includes(c)) return c;
    if (c !== '') return null;
    if (dLow === 'ncp') return 'BL18';
    if (dLow === 'def') return 'BL17';
    if (dLow === 'web') return 'BL16';
    if (dLow.includes('o.m')) return 'BL20';
    if (d === 'ของเหลือ' || dLow.includes('ของเหลือ control')) return 'BL21';
    if (d.includes('รอยต่อออร์เดอร์') || d.includes('รอยต่อออเดอร์')) return 'BL15';
    if (d.includes('เศษติดแกน-ผลิต')) return 'BL12';
    if (d.includes('สันนูนตรงสเปค') || d.includes('ตรงสเปค')) return 'BL19';
    if (dLow === 'conveyor') return 'BL22';
    if (dLow === 'qc test') return 'BL24';
    if (dLow === 'reject qc' || dLow === 'reject') return 'BL25';
    return null;
  }

  function mapCodeToDeptItemKey(code, desc) {
    code = String(code || '').trim().toUpperCase();
    desc = String(desc || '').trim();
    const descLow = desc.toLowerCase();

    // PL
    if (code === 'BL32' || descLow.includes('trim')) return 'pl_trim';
    if (code === 'BL33' || desc.includes('ไซโล')) return 'pl_silo';
    if (code === 'BL34' || desc.includes('วางแผน')) return 'pl_plan';

    // RM
    if (desc.includes('สกปรก') || desc.includes('คราบน้ำมัน')) return 'rm_dirty';
    if (desc.includes('ตัดก่อนคลังม้วน เต็ม')) return 'rm_cut_full';
    if (code === 'BL06' || desc.includes('ตัดก่อนคลังม้วน')) return 'rm_cut_wh';
    if (code === 'BL13' || desc.includes('ตัดก่อนผลิต')) return 'rm_cut_pd';
    if (code === 'BL64' || desc.includes('เศษติดแกน+แกน')) return 'rm_core_plus';
    if (code === 'BL14' || desc === 'แกน-ผลิต') return 'rm_core_pd';
    if (code === 'BL05' || desc.includes('เศษติดแกน-คลัง')) return 'rm_core_wh';
    if (code === 'BL07' || desc.includes('กรอม้วน')) return 'rm_rewind';
    if (code === 'BL08') {
      if (desc.includes('ปลวก') && desc.includes('แกนบี้')) return 'rm_termite_crush';
      if (desc.includes('แกนบี้')) return 'rm_core_crush';
      return 'rm_termite_crush';
    }
    if (desc.includes('ปลวก')) return 'rm_termite';
    if (code === 'BL66' || desc.includes('กระแทก')) return 'rm_impact';
    if (code === 'BL09' || desc.includes('ม้วนกรอ') || desc.includes('รอยยับ')) return 'rm_splice';
    if (desc.includes('ม้วนหัวแตก (ผลิต)')) return 'rm_head_split_pd';
    if (code === 'BL03' || desc.includes('ม้วนหัวแตก')) return 'rm_head_split';
    if (desc.includes('เปียกน้ำ')) return 'rm_wet';

    // WH
    if (code === 'BL29' || descLow.includes('คลังfg')) return 'wh_fg';
    if (code === 'BL62' || desc.includes('ซ่อมงานผิดพลาด')) return 'wh_repair';
    if (code === 'BL27' || descLow.includes('งาน ct')) return 'wh_ct';
    if (code === 'BL28' || descLow.includes('เศษva')) return 'wh_va';

    // LTS
    if (code === 'BL30' || desc.includes('ของเสีย จัดส่ง')) return 'lts_waste';
    if (code === 'BL31' || descLow.includes('reject จัดส่ง')) return 'lts_reject';

    // MK
    if (code === 'BL35' || desc.includes('ลูกค้ายกเลิก')) return 'mk_cancel';
    if (code === 'BL36' || desc.includes('งานตัดจบ')) return 'mk_close';
    if (code === 'BL37' || descLow.includes('reject ตลาด')) return 'mk_reject';
    if (code === 'BL61' || descLow.includes('mkt ตัวอย่าง')) return 'mk_sample';

    return null;
  }

  function getISOWeekNumber(isoDateStr) {
    const parts = isoDateStr.split('-').map(Number);
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  }

  // ==========================================================
  // 1. จำลอง api.php (พร้อมระบบ Instant Memory Cache + Precomputed Snapshot)
  // ==========================================================
  async function handleApiPhp(urlObj) {
    const params = urlObj.searchParams;
    const sheetId = params.get('sheetId') || DEFAULT_SHEET_ID;
    const machine = (params.get('machine') || 'BHS').trim().toUpperCase();
    let month = parseInt(params.get('month') || String(new Date().getMonth() + 1), 10);
    if (isNaN(month) || month < 1 || month > 12) month = new Date().getMonth() + 1;
    const forceRefresh = params.has('refresh') && params.get('refresh') !== '0';
    const monthPad = String(month).padStart(2, '0');
    const totalDays = DAYS_IN_MONTH[month] || 31;

    // กรณีขอ raw sheet
    if (params.has('raw') || params.has('sheet')) {
      const q = params.has('sheet')
        ? `sheet=${encodeURIComponent(params.get('sheet'))}`
        : `gid=${encodeURIComponent(params.get('gid') || '0')}`;
      const resp = await fetchGvizJsonp(sheetId, q, forceRefresh);
      if (resp) return makeJsonResponse(resp);
      return makeJsonResponse({ error: 'Unable to fetch sheet' });
    }

    const apiCacheKey = `${sheetId}_${machine}_${month}`;
    if (!forceRefresh && computedApiCache[apiCacheKey]) {
      return makeJsonResponse(computedApiCache[apiCacheKey]);
    }

    const gvizKey1 = `${sheetId}__gid=0`;
    const gvizKey2 = `${sheetId}__sheet=${encodeURIComponent('Waste ')}`;
    const hasLiveGvizInMemory = Boolean(gvizCache[gvizKey1]?.data && gvizCache[gvizKey2]?.data);

    // ถ้ายังไม่ได้โหลด Google Sheet สดเข้าหน่วยความจำ (และไม่ได้ขอ live=1) ให้ส่งข้อมูลจาก Precomputed Snapshot ทันที (0ms) พร้อมดึงสดเบื้องหลัง
    if (!forceRefresh && !params.has('live') && !hasLiveGvizInMemory && sheetId === DEFAULT_SHEET_ID) {
      // ดึงข้อมูลสดเบื้องหลังทันที และเมื่อเสร็จแล้วจะคำนวณและส่ง staticApi:dataUpdated ให้หน้าเว็บอัปเดตอัตโนมัติ (Stale-While-Revalidate)
      setTimeout(async () => {
        try {
          const freshUrl = new URL(urlObj.href);
          freshUrl.searchParams.set('refresh', '1');
          await handleApiPhp(freshUrl);
        } catch (e) {
          console.warn('Background auto-sync warn:', e);
        }
      }, 30);

      const snap = precomputedSnapshot || (await loadPrecomputedSnapshot());
      const snapItem = snap ? snap[`${machine}_${month}`] : null;
      if (snapItem) {
        return makeJsonResponse(snapItem);
      }
    }

    const colMap = {
      ISOWA: { consum: 1, output: 2, waste: 5 },
      BHS:   { consum: 7, output: 8, waste: 11 },
      YUELI: { consum: 13, output: 14, waste: 17 },
      TOTAL: { consum: 19, output: 20, waste: 23 }
    };
    const mCols = colMap[machine] || colMap.BHS;

    // ดึง Sheet 1 (gid=0) และ Sheet 2 (sheet=Waste ) พร้อมกัน
    const [j1, j2Try1, importedFileJson] = await Promise.all([
      fetchGvizJsonp(sheetId, 'gid=0', forceRefresh),
      fetchGvizJsonp(sheetId, 'sheet=' + encodeURIComponent('Waste '), forceRefresh),
      fetchStaticJson('data/imported_data.json', forceRefresh)
    ]);

    let j2 = j2Try1;
    let usedSheetName = 'Waste ';
    if (!j2 || !j2.table || !j2.table.rows || j2.table.rows.length <= 50 || (j2.table.cols?.[0]?.label === 'Day of Posting Date')) {
      const j2Try2 = await fetchGvizJsonp(sheetId, 'sheet=Waste');
      if (j2Try2 && j2Try2.table && j2Try2.table.rows && j2Try2.table.rows.length > 50) {
        j2 = j2Try2;
        usedSheetName = 'Waste';
      }
    }

    const dailySummary = {};
    let totalConsumMTD = 0;
    let totalOutputMTD = 0;
    let totalWasteKgMTD = 0;

    const machineSummaries = {
      BHS:   { consum: 0, output: 0, wasteKg: 0, wastePct: 0 },
      YUELI: { consum: 0, output: 0, wasteKg: 0, wastePct: 0 },
      ISOWA: { consum: 0, output: 0, wasteKg: 0, wastePct: 0 },
      TOTAL: { consum: 0, output: 0, wasteKg: 0, wastePct: 0 }
    };

    const reMonth1 = new RegExp(`(\\d{1,2})\\/${monthPad}\\/`);
    const reMonth2 = new RegExp(`(\\d{1,2})\\/${month}\\/`);

    if (j1 && j1.table && Array.isArray(j1.table.rows)) {
      j1.table.rows.forEach(r => {
        const cArr = r.c || [];
        const dateVal = String(cArr[0]?.v ?? cArr[0]?.f ?? '');
        const dm = dateVal.match(reMonth1) || dateVal.match(reMonth2);
        if (dm) {
          const day = parseInt(dm[1], 10);
          const rowBhsC = floatval(cArr[7]?.v);
          const rowBhsO = Math.max(0, floatval(cArr[8]?.v));
          const rowYueliC = floatval(cArr[13]?.v);
          const rowYueliO = Math.max(0, floatval(cArr[14]?.v));
          const rowIsowaC = floatval(cArr[1]?.v);
          const rowIsowaO = Math.max(0, floatval(cArr[2]?.v));
          let rowTotC = floatval(cArr[19]?.v);
          let rowTotO = Math.max(0, floatval(cArr[20]?.v));
          if (rowTotC <= 0 && rowTotO <= 0) {
            rowTotC = rowBhsC + rowYueliC + rowIsowaC;
            rowTotO = rowBhsO + rowYueliO + rowIsowaO;
          }

          machineSummaries.BHS.consum += rowBhsC;
          machineSummaries.BHS.output += rowBhsO;
          machineSummaries.YUELI.consum += rowYueliC;
          machineSummaries.YUELI.output += rowYueliO;
          machineSummaries.ISOWA.consum += rowIsowaC;
          machineSummaries.ISOWA.output += rowIsowaO;
          machineSummaries.TOTAL.consum += rowTotC;
          machineSummaries.TOTAL.output += rowTotO;

          let c = 0, o = 0, w = 0;
          if (machine === 'TOTAL') {
            c = rowTotC;
            o = rowTotO;
            w = floatval(cArr[23]?.v);
          } else {
            c = floatval(cArr[mCols.consum]?.v);
            o = Math.max(0, floatval(cArr[mCols.output]?.v));
            w = mCols.waste !== -1 ? floatval(cArr[mCols.waste]?.v) : 0;
          }
          dailySummary[day] = { consum: c, output: o, wasteKg: w };
          totalConsumMTD += c;
          totalOutputMTD += o;
          totalWasteKgMTD += w;
        }
      });
    }

    ['BHS', 'YUELI', 'ISOWA', 'TOTAL'].forEach(mKey => {
      const mInfo = machineSummaries[mKey];
      mInfo.consum = round(mInfo.consum);
      mInfo.output = round(mInfo.output);
      mInfo.wasteKg = Math.max(0, mInfo.consum - mInfo.output);
      mInfo.wastePct = mInfo.consum > 0 ? round(((mInfo.consum - mInfo.output) / mInfo.consum) * 100, 2) : 0;
    });

    const deptItemKeys = [
      'pl_trim', 'pl_silo', 'pl_plan',
      'rm_dirty', 'rm_cut_wh', 'rm_cut_pd', 'rm_cut_full', 'rm_core_plus',
      'rm_core_pd', 'rm_core_wh', 'rm_rewind', 'rm_termite_crush',
      'rm_core_crush', 'rm_termite', 'rm_impact', 'rm_splice',
      'rm_head_split', 'rm_head_split_pd', 'rm_wet',
      'wh_fg', 'wh_repair', 'wh_ct', 'wh_va',
      'lts_waste', 'lts_reject',
      'mk_cancel', 'mk_close', 'mk_reject', 'mk_sample'
    ];

    const dailyBreakdown = {};
    const dailyDeptBreakdown = {};
    const dailySheetTotalBlKg = {};
    const baseCol = (month - 1) * 9;

    const reDayExact1 = new RegExp(`^(\\d{1,2})\\/${month}\\/\\d{2,4}$`);
    const reDayExact2 = new RegExp(`^(\\d{1,2})\\/${monthPad}\\/\\d{2,4}$`);

    if (j2 && j2.table && Array.isArray(j2.table.rows)) {
      const rows2 = j2.table.rows;
      let currentDay = null;
      let dayHasCol6 = false;

      for (let r = 0; r < rows2.length; r++) {
        const cArr = rows2[r].c || [];
        const cCodeCell = cArr[baseCol];
        const cCode = String(cCodeCell?.v ?? '').trim();
        const cDesc = String(cArr[baseCol + 1]?.v ?? '').trim();

        const dayHit = extractWasteDayForMonth(cCodeCell, month);
        if (dayHit !== null) {
          currentDay = dayHit;
          dailyBreakdown[currentDay] = {
            ncp: 0, def: 0, web: 0, control: 0, om: 0,
            order: 0, core: 0, spec: 0, conveyor: 0, qc: 0, reject: 0,
            totalKg: 0
          };
          dailyDeptBreakdown[currentDay] = {};
          deptItemKeys.forEach(k => { dailyDeptBreakdown[currentDay][k] = 0; });

          dayHasCol6 = false;
          for (let k = r + 1; k < Math.min(rows2.length, r + 35); k++) {
            const checkCell = rows2[k].c?.[baseCol];
            if (extractWasteDayForMonth(checkCell, month) !== null) break;
            const checkCode = String(checkCell?.v ?? '').trim();
            const checkDesc = String(rows2[k].c?.[baseCol + 1]?.v ?? '').trim();
            if (checkCode.toLowerCase() === 'total' || checkDesc.toLowerCase() === 'total') {
              dayHasCol6 = floatval(rows2[k].c?.[baseCol + 6]?.v) > 0;
              break;
            }
          }
          continue;
        }

        const bhsVal = floatval(cArr[baseCol + 3]?.v);
        const isoVal = dayHasCol6 ? floatval(cArr[baseCol + 4]?.v) : 0;
        const yueVal = dayHasCol6 ? floatval(cArr[baseCol + 5]?.v) : floatval(cArr[baseCol + 4]?.v);
        const totVal = dayHasCol6 ? floatval(cArr[baseCol + 6]?.v) : floatval(cArr[baseCol + 5]?.v);

        let cKg = bhsVal;
        if (machine === 'BHS') cKg = bhsVal;
        else if (machine === 'ISOWA') cKg = isoVal;
        else if (machine === 'YUELI') cKg = yueVal;
        else if (machine === 'TOTAL') cKg = totVal;

        if (currentDay !== null && (cCode.toLowerCase() === 'total' || cDesc.toLowerCase() === 'total')) {
          dailySheetTotalBlKg[currentDay] = cKg;
          continue;
        }

        const isHeaderRow = (cCode.toLowerCase() === 'reason code' || cDesc.toLowerCase().startsWith('description'));
        if (currentDay !== null && (cCode !== '' || cDesc !== '') && !isHeaderRow && cCode.toLowerCase() !== 'total' && cDesc.toLowerCase() !== 'total') {
          const b = dailyBreakdown[currentDay];
          const w11Code = resolveWaste11Code(cCode, cDesc);
          if (w11Code === 'BL18') { b.ncp += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL17') { b.def += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL16') { b.web += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL21') { b.control += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL20') { b.om += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL15') { b.order += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL12') { b.core += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL19') { b.spec += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL22') { b.conveyor += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL24') { b.qc += cKg; b.totalKg += cKg; }
          else if (w11Code === 'BL25') { b.reject += cKg; b.totalKg += cKg; }
          else {
            const deptItemKey = mapCodeToDeptItemKey(cCode, cDesc);
            if (deptItemKey !== null) {
              let deptKg = cKg;
              if (deptKg === 0 && totVal > 0 && bhsVal === 0 && isoVal === 0 && yueVal === 0 && (machine === 'BHS' || machine === 'YUELI')) {
                deptKg = totVal / 2.0;
              }
              dailyDeptBreakdown[currentDay][deptItemKey] = (dailyDeptBreakdown[currentDay][deptItemKey] || 0) + deptKg;
            }
          }
        }
      }
    }

    // รวมข้อมูลจาก imported_data.json
    let importedJson = importedFileJson;
    try {
      const localImp = localStorage.getItem('imported_data_store_static');
      if (localImp) importedJson = JSON.parse(localImp);
    } catch (e) {}

    if (importedJson && typeof importedJson === 'object') {
      if (importedJson.con_out && typeof importedJson.con_out === 'object') {
        Object.entries(importedJson.con_out).forEach(([dateKey, cRow]) => {
          const dm = dateKey.match(reMonth1) || dateKey.match(reMonth2);
          if (dm) {
            const day = parseInt(dm[1], 10);
            let c = 0, o = 0;
            if (machine === 'BHS') { c = floatval(cRow.bhs_consum); o = floatval(cRow.bhs_output); }
            else if (machine === 'YUELI') { c = floatval(cRow.yueli_consum); o = floatval(cRow.yueli_output); }
            else if (machine === 'ISOWA') { c = floatval(cRow.isowa_consum); o = floatval(cRow.isowa_output); }
            else if (machine === 'TOTAL') {
              c = floatval(cRow.bhs_consum) + floatval(cRow.yueli_consum) + floatval(cRow.isowa_consum);
              o = floatval(cRow.bhs_output) + floatval(cRow.yueli_output) + floatval(cRow.isowa_output);
            }
            if (c > 0 || o > 0) {
              if (dailySummary[day]) {
                totalConsumMTD -= dailySummary[day].consum;
                totalOutputMTD -= dailySummary[day].output;
              }
              dailySummary[day] = { consum: c, output: o, wasteKg: 0 };
              totalConsumMTD += c;
              totalOutputMTD += o;
            }
          }
        });
      }
    }

    const transformed = [];
    const transformedWeight = [];
    const weightTotals = {
      ncp: 0, def: 0, web: 0, control: 0, om: 0,
      order: 0, core: 0, spec: 0, conveyor: 0, qc: 0, reject: 0,
      totalAll: 0
    };

    for (let d = 1; d <= totalDays; d++) {
      const consum = dailySummary[d]?.consum ?? 0;
      const output = dailySummary[d]?.output ?? 0;
      const b = dailyBreakdown[d] || {};

      const ncpKg = b.ncp || 0;
      const defKg = b.def || 0;
      const webKg = b.web || 0;
      const ctrlKg = b.control || 0;
      const omKg = b.om || 0;
      const orderKg = b.order || 0;
      const coreKg = b.core || 0;
      const specKg = b.spec || 0;
      const conveyorKg = b.conveyor || 0;
      const qcKg = b.qc || 0;
      const rejectKg = b.reject || 0;

      const dayWeightTotal = ncpKg + defKg + webKg + ctrlKg + omKg + orderKg + coreKg + specKg + conveyorKg + qcKg + rejectKg;

      weightTotals.ncp += ncpKg;
      weightTotals.def += defKg;
      weightTotals.web += webKg;
      weightTotals.control += ctrlKg;
      weightTotals.om += omKg;
      weightTotals.order += orderKg;
      weightTotals.core += coreKg;
      weightTotals.spec += specKg;
      weightTotals.conveyor += conveyorKg;
      weightTotals.qc += qcKg;
      weightTotals.reject += rejectKg;
      weightTotals.totalAll += dayWeightTotal;

      transformedWeight.push({
        date: `${d}/${month}/2026`,
        ncp: ncpKg, def: defKg, web: webKg, control: ctrlKg, om: omKg,
        order: orderKg, core: coreKg, spec: specKg, conveyor: conveyorKg, qc: qcKg, reject: rejectKg,
        totalWeight: dayWeightTotal
      });

      let ncp = 0, def = 0, web = 0, ctrl = 0, om = 0, order = 0, core = 0, spec = 0, conveyor = 0, qc = 0, reject = 0, allWaste = 0;
      if (consum > 0) {
        ncp = round((ncpKg / consum) * 100, 2);
        def = round((defKg / consum) * 100, 2);
        web = round((webKg / consum) * 100, 2);
        ctrl = round((ctrlKg / consum) * 100, 2);
        om = round((omKg / consum) * 100, 2);
        order = round((orderKg / consum) * 100, 2);
        core = round((coreKg / consum) * 100, 2);
        spec = round((specKg / consum) * 100, 2);
        conveyor = round((conveyorKg / consum) * 100, 2);
        qc = round((qcKg / consum) * 100, 2);
        reject = round((rejectKg / consum) * 100, 2);
        allWaste = round(ncp + def + web + ctrl + om + order + core + spec + conveyor + qc + reject, 2);
      }

      transformed.push({
        date: `${d}/${month}/2026`,
        ncp, def, web, control: ctrl, om, order, core, spec, conveyor, qc, reject,
        allWaste,
        consumption: round(consum),
        output: round(output)
      });
    }

    let totalConsumWithWaste = 0;
    for (let d = 1; d <= totalDays; d++) {
      const c = dailySummary[d]?.consum ?? 0;
      const b = dailyBreakdown[d];
      if (b && c > 0) {
        const dayKg = (b.ncp || 0) + (b.def || 0) + (b.web || 0) + (b.control || 0) + (b.om || 0) + (b.order || 0) + (b.core || 0) + (b.spec || 0) + (b.conveyor || 0) + (b.qc || 0) + (b.reject || 0);
        if (dayKg > 0) totalConsumWithWaste += c;
      }
    }

    const denom = totalConsumWithWaste > 0 ? totalConsumWithWaste : totalConsumMTD;
    const actualMTD = (denom > 0 && weightTotals.totalAll > 0) ? round((weightTotals.totalAll / denom) * 100, 2) : 0;

    const summary = {
      consumption: round(totalConsumMTD),
      output: round(totalOutputMTD),
      consumptionWithWaste: round(totalConsumWithWaste),
      allWaste: actualMTD,
      ncp: denom > 0 ? round((weightTotals.ncp / denom) * 100, 2) : 0,
      def: denom > 0 ? round((weightTotals.def / denom) * 100, 2) : 0,
      web: denom > 0 ? round((weightTotals.web / denom) * 100, 2) : 0,
      control: denom > 0 ? round((weightTotals.control / denom) * 100, 2) : 0,
      om: denom > 0 ? round((weightTotals.om / denom) * 100, 2) : 0,
      order: denom > 0 ? round((weightTotals.order / denom) * 100, 2) : 0,
      core: denom > 0 ? round((weightTotals.core / denom) * 100, 2) : 0,
      spec: denom > 0 ? round((weightTotals.spec / denom) * 100, 2) : 0,
      conveyor: denom > 0 ? round((weightTotals.conveyor / denom) * 100, 2) : 0,
      qc: denom > 0 ? round((weightTotals.qc / denom) * 100, 2) : 0,
      reject: denom > 0 ? round((weightTotals.reject / denom) * 100, 2) : 0
    };

    // คำนวณข้อมูลของเสียแยกตามแผนก (PL, RM, WH, LTS, MK) และ Diff waste
    const deptGroupsMap = {
      PL: ['pl_trim', 'pl_silo', 'pl_plan'],
      RM: [
        'rm_dirty', 'rm_cut_wh', 'rm_cut_pd', 'rm_cut_full', 'rm_core_plus',
        'rm_core_pd', 'rm_core_wh', 'rm_rewind', 'rm_termite_crush',
        'rm_core_crush', 'rm_termite', 'rm_impact', 'rm_splice',
        'rm_head_split', 'rm_head_split_pd', 'rm_wet'
      ],
      WH: ['wh_fg', 'wh_repair', 'wh_ct', 'wh_va'],
      LTS: ['lts_waste', 'lts_reject'],
      MK: ['mk_cancel', 'mk_close', 'mk_reject', 'mk_sample']
    };

    const deptTargets = {
      PD: 5.00, PL: 3.50, RM: 1.58, WH: 0.01, LTS: 0.02, MK: 0.04, DIFF: 0.85
    };

    const deptDailyPct = [];
    const deptDailyKg = [];
    const deptItemTotalsKg = {};
    deptItemKeys.forEach(k => { deptItemTotalsKg[k] = 0; });
    deptItemTotalsKg.pd_waste = 0;
    deptItemTotalsKg.diff_waste = 0;

    const deptGroupTotalsKg = { PD: 0, PL: 0, RM: 0, WH: 0, LTS: 0, MK: 0, DIFF: 0 };
    let totalSheetBlKgMTD = 0;

    for (let d = 1; d <= totalDays; d++) {
      const consum = dailySummary[d]?.consum ?? 0;
      const output = dailySummary[d]?.output ?? 0;
      const dItems = dailyDeptBreakdown[d] || {};
      const pdRow = dailyBreakdown[d];
      const pdDayKg = pdRow ? floatval(pdRow.totalKg) : 0;

      const rowKg = { date: `${d}/${month}/2026`, consumption: round(consum), output: round(output) };
      const rowPct = { date: `${d}/${month}/2026`, consumption: round(consum), output: round(output) };

      rowKg.pd_waste = round(pdDayKg, 1);
      rowKg.dept_PD = round(pdDayKg, 1);
      rowPct.pd_waste = consum > 0 ? round((pdDayKg / consum) * 100, 2) : 0;
      rowPct.dept_PD = rowPct.pd_waste;
      deptItemTotalsKg.pd_waste += pdDayKg;
      deptGroupTotalsKg.PD += pdDayKg;

      let dayOtherBlSum = 0;
      Object.entries(deptGroupsMap).forEach(([gKey, keysList]) => {
        let gDayKg = 0;
        keysList.forEach(ik => {
          const valKg = floatval(dItems[ik]);
          rowKg[ik] = round(valKg, 1);
          rowPct[ik] = consum > 0 ? round((valKg / consum) * 100, 2) : 0;
          deptItemTotalsKg[ik] += valKg;
          gDayKg += valKg;
        });
        rowKg[`dept_${gKey}`] = round(gDayKg, 1);
        rowPct[`dept_${gKey}`] = consum > 0 ? round((gDayKg / consum) * 100, 2) : 0;
        deptGroupTotalsKg[gKey] += gDayKg;
        dayOtherBlSum += gDayKg;
      });

      const sheetBlTotal = dailySheetTotalBlKg[d] !== undefined ? floatval(dailySheetTotalBlKg[d]) : (pdDayKg + dayOtherBlSum);
      totalSheetBlKgMTD += sheetBlTotal;

      let diffDayKg = 0;
      if (consum > 0 && (pdDayKg > 0 || sheetBlTotal > 0 || output > 0)) {
        diffDayKg = (consum - output) - sheetBlTotal;
      }
      rowKg.diff_waste = round(diffDayKg, 1);
      rowKg.dept_DIFF = round(diffDayKg, 1);
      rowKg.weighed_total = round(sheetBlTotal, 1);

      rowPct.diff_waste = consum > 0 ? round((diffDayKg / consum) * 100, 2) : 0;
      rowPct.dept_DIFF = rowPct.diff_waste;

      deptItemTotalsKg.diff_waste += diffDayKg;
      deptGroupTotalsKg.DIFF += diffDayKg;

      deptDailyKg.push(rowKg);
      deptDailyPct.push(rowPct);
    }

    const deptItemTotalsPct = {};
    Object.keys(deptItemTotalsKg).forEach(ik => {
      deptItemTotalsPct[ik] = denom > 0 ? round((deptItemTotalsKg[ik] / denom) * 100, 2) : 0;
      deptItemTotalsKg[ik] = round(deptItemTotalsKg[ik], 1);
    });

    const deptGroupTotalsPct = {};
    Object.keys(deptGroupTotalsKg).forEach(gk => {
      deptGroupTotalsPct[gk] = denom > 0 ? round((deptGroupTotalsKg[gk] / denom) * 100, 2) : 0;
      deptGroupTotalsKg[gk] = round(deptGroupTotalsKg[gk], 1);
    });
    deptGroupTotalsPct.PD = actualMTD;
    deptGroupTotalsKg.PD = round(weightTotals.totalAll, 1);

    const deptComparison = [
      { key: 'PD', code: 'Waste Production', nameTh: 'แผนกผลิต (11 รายการ)', target: deptTargets.PD, actualPct: actualMTD, actualKg: round(weightTotals.totalAll, 1), diffPct: round(actualMTD - deptTargets.PD, 2) },
      { key: 'PL', code: 'Waste Planning', nameTh: 'แผนกวางแผน (Waste PL)', target: deptTargets.PL, actualPct: deptGroupTotalsPct.PL, actualKg: deptGroupTotalsKg.PL, diffPct: round(deptGroupTotalsPct.PL - deptTargets.PL, 2) },
      { key: 'RM', code: 'Waste RM', nameTh: 'แผนกวัตถุดิบ/คลังม้วน (Waste RM)', target: deptTargets.RM, actualPct: deptGroupTotalsPct.RM, actualKg: deptGroupTotalsKg.RM, diffPct: round(deptGroupTotalsPct.RM - deptTargets.RM, 2) },
      { key: 'MK', code: 'Waste Maketting', nameTh: 'แผนกการตลาด (Waste MK)', target: deptTargets.MK, actualPct: deptGroupTotalsPct.MK, actualKg: deptGroupTotalsKg.MK, diffPct: round(deptGroupTotalsPct.MK - deptTargets.MK, 2) },
      { key: 'WH', code: 'Waste WH', nameTh: 'แผนกคลังสินค้า FG (Waste WH)', target: deptTargets.WH, actualPct: deptGroupTotalsPct.WH, actualKg: deptGroupTotalsKg.WH, diffPct: round(deptGroupTotalsPct.WH - deptTargets.WH, 2) },
      { key: 'LTS', code: 'Waste LTS', nameTh: 'แผนกจัดส่ง (Waste LTS)', target: deptTargets.LTS, actualPct: deptGroupTotalsPct.LTS, actualKg: deptGroupTotalsKg.LTS, diffPct: round(deptGroupTotalsPct.LTS - deptTargets.LTS, 2) },
      { key: 'DIFF', code: 'Diff waste', nameTh: 'ส่วนต่าง นน.เข้า-ออก หักของเสีย (Diff waste)', target: deptTargets.DIFF, actualPct: deptGroupTotalsPct.DIFF, actualKg: deptGroupTotalsKg.DIFF, diffPct: round(deptGroupTotalsPct.DIFF - deptTargets.DIFF, 2) }
    ];

    // คำนวณแนวโน้มรายปี (Yearly Trend 12 เดือน) และรายเดือนแยกแผนก
    const allDaysData = {};
    const monthlyDeptAgg = {};
    for (let m = 1; m <= 12; m++) {
      const itemsInit = {};
      deptItemKeys.forEach(k => { itemsInit[k] = 0; });
      monthlyDeptAgg[m] = { consum: 0, output: 0, consumWithWaste: 0, pd_waste: 0, sheetTotalBl: 0, items: itemsInit };
    }

    if (j1 && j1.table && Array.isArray(j1.table.rows)) {
      j1.table.rows.forEach(r => {
        const cArr = r.c || [];
        const dateVal = String(cArr[0]?.v ?? cArr[0]?.f ?? '');
        const dm = dateVal.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
        if (dm) {
          const d = parseInt(dm[1], 10);
          const mo = parseInt(dm[2], 10);
          let yr = parseInt(dm[3], 10);
          if (yr < 100) yr += 2000;
          const isoDate = `${String(yr).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

          let c = 0, o = 0;
          if (machine === 'BHS') { c = floatval(cArr[7]?.v); o = floatval(cArr[8]?.v); }
          else if (machine === 'YUELI') { c = floatval(cArr[13]?.v); o = floatval(cArr[14]?.v); }
          else if (machine === 'ISOWA') { c = floatval(cArr[1]?.v); o = floatval(cArr[2]?.v); }
          else if (machine === 'TOTAL') {
            c = floatval(cArr[7]?.v) + floatval(cArr[13]?.v) + floatval(cArr[1]?.v);
            o = floatval(cArr[8]?.v) + floatval(cArr[14]?.v) + floatval(cArr[2]?.v);
          }

          allDaysData[isoDate] = { consum: c, output: o, waste11: 0, sheetTotalBl: 0, day: d, month: mo, year: yr };
        }
      });
    }

    if (j2 && j2.table && Array.isArray(j2.table.rows)) {
      const rows2All = j2.table.rows;
      const allowedCodes11 = ['BL18', 'BL17', 'BL16', 'BL21', 'BL20', 'BL15', 'BL12', 'BL19', 'BL22', 'BL24', 'BL25'];

      for (let mo = 1; mo <= 12; mo++) {
        const mBaseCol = (mo - 1) * 9;
        const moPad = String(mo).padStart(2, '0');
        const reMo1 = new RegExp(`^(\\d{1,2})\\/${mo}\\/\\d{2,4}$`);
        const reMo2 = new RegExp(`^(\\d{1,2})\\/${moPad}\\/\\d{2,4}$`);
        let currIso = null;
        let currD = 1;
        let dayHasCol6Year = false;

        for (let r = 0; r < rows2All.length; r++) {
          const cArr = rows2All[r].c || [];
          const cCodeCell = cArr[mBaseCol];
          const cCode = String(cCodeCell?.v ?? '').trim();
          const cDesc = String(cArr[mBaseCol + 1]?.v ?? '').trim();

          const dayHitYear = extractWasteDayForMonth(cCodeCell, mo);
          if (dayHitYear !== null) {
            currD = dayHitYear;
            currIso = `2026-${moPad}-${String(currD).padStart(2, '0')}`;
            dayHasCol6Year = false;
            for (let k = r + 1; k < Math.min(rows2All.length, r + 35); k++) {
              const checkCell = rows2All[k].c?.[mBaseCol];
              if (extractWasteDayForMonth(checkCell, mo) !== null) break;
              const checkCode = String(checkCell?.v ?? '').trim();
              const checkDesc = String(rows2All[k].c?.[mBaseCol + 1]?.v ?? '').trim();
              if (checkCode.toLowerCase() === 'total' || checkDesc.toLowerCase() === 'total') {
                dayHasCol6Year = floatval(rows2All[k].c?.[mBaseCol + 6]?.v) > 0;
                break;
              }
            }
            continue;
          }

          const bhsVal = floatval(cArr[mBaseCol + 3]?.v);
          const isoVal = dayHasCol6Year ? floatval(cArr[mBaseCol + 4]?.v) : 0;
          const yueVal = dayHasCol6Year ? floatval(cArr[mBaseCol + 5]?.v) : floatval(cArr[mBaseCol + 4]?.v);
          const totVal = dayHasCol6Year ? floatval(cArr[mBaseCol + 6]?.v) : floatval(cArr[mBaseCol + 5]?.v);

          let cKg = bhsVal;
          if (machine === 'BHS') cKg = bhsVal;
          else if (machine === 'ISOWA') cKg = isoVal;
          else if (machine === 'YUELI') cKg = yueVal;
          else if (machine === 'TOTAL') cKg = totVal;

          if (currIso && (cCode.toLowerCase() === 'total' || cDesc.toLowerCase() === 'total')) {
            if (!allDaysData[currIso]) {
              allDaysData[currIso] = { consum: 0, output: 0, waste11: 0, sheetTotalBl: 0, day: currD, month: mo, year: 2026 };
            }
            allDaysData[currIso].sheetTotalBl = cKg;
            continue;
          }

          const isHeaderRowYear = (cCode.toLowerCase() === 'reason code' || cDesc.toLowerCase().startsWith('description'));
          if (currIso && (cCode !== '' || cDesc !== '') && !isHeaderRowYear && cCode.toLowerCase() !== 'total' && cDesc.toLowerCase() !== 'total') {
            const w11Code = resolveWaste11Code(cCode, cDesc);
            if (w11Code !== null) {
              if (!allDaysData[currIso]) {
                allDaysData[currIso] = { consum: 0, output: 0, waste11: 0, sheetTotalBl: 0, day: currD, month: mo, year: 2026 };
              }
              allDaysData[currIso].waste11 += cKg;
            } else {
              const deptItemKey = mapCodeToDeptItemKey(cCode, cDesc);
              if (deptItemKey !== null && monthlyDeptAgg[mo]) {
                let deptKg = cKg;
                if (deptKg === 0 && totVal > 0 && bhsVal === 0 && isoVal === 0 && yueVal === 0 && (machine === 'BHS' || machine === 'YUELI')) {
                  deptKg = totVal / 2.0;
                }
                monthlyDeptAgg[mo].items[deptItemKey] += deptKg;
              }
            }
          }
        }
      }
    }

    const yearlyTrend = [];
    for (let m = 1; m <= 12; m++) {
      yearlyTrend.push({
        month: m,
        label: MONTH_SHORT_TH[m],
        fullName: MONTH_NAMES_TH[m],
        consumption: 0,
        consumptionWithWaste: 0,
        output: 0,
        wasteKg: 0,
        wastePct: 0,
        daysCount: 0,
        hasData: false
      });
    }

    Object.values(allDaysData).forEach(val => {
      const mIdx = val.month - 1;
      const mo = val.month;
      if (yearlyTrend[mIdx]) {
        const c = val.consum;
        const o = val.output;
        const w = val.waste11;
        const sTot = val.sheetTotalBl || 0;
        yearlyTrend[mIdx].consumption += c;
        yearlyTrend[mIdx].output += o;
        yearlyTrend[mIdx].wasteKg += w;
        if (w > 0 && c > 0) yearlyTrend[mIdx].consumptionWithWaste += c;
        if (c > 0 || w > 0) yearlyTrend[mIdx].daysCount++;

        if (monthlyDeptAgg[mo]) {
          monthlyDeptAgg[mo].consum += c;
          monthlyDeptAgg[mo].output += o;
          monthlyDeptAgg[mo].pd_waste += w;
          monthlyDeptAgg[mo].sheetTotalBl += sTot;
          if ((w > 0 || sTot > 0) && c > 0) monthlyDeptAgg[mo].consumWithWaste += c;
        }
      }
    });

    yearlyTrend.forEach(y => {
      const denomY = y.consumption;
      y.wastePct = (denomY > 0 && y.wasteKg > 0) ? round((y.wasteKg / denomY) * 100, 2) : 0;
      y.consumption = round(y.consumption);
      y.consumptionWithWaste = round(y.consumptionWithWaste);
      y.output = round(y.output);
      y.wasteKg = round(y.wasteKg);
      y.hasData = (denomY > 0 || y.output > 0 || y.daysCount > 0);
    });

    const deptMonthlyKg = [];
    const deptMonthlyPct = [];
    for (let m = 1; m <= 12; m++) {
      const mAgg = monthlyDeptAgg[m];
      const mCon = mAgg.consum;
      const mOut = mAgg.output;
      const mDenom = mAgg.consumWithWaste > 0 ? mAgg.consumWithWaste : mCon;
      const mPdKg = mAgg.pd_waste;

      const mRowKg = {
        month: m,
        date: `${MONTH_SHORT_TH[m]} 2026`,
        fullName: `${MONTH_NAMES_TH[m]} 2026`,
        consumption: round(mCon),
        output: round(mOut),
        hasData: (mCon > 0 || mOut > 0 || mPdKg > 0)
      };
      const mRowPct = { ...mRowKg };

      mRowKg.pd_waste = round(mPdKg, 1);
      mRowKg.dept_PD = round(mPdKg, 1);
      mRowPct.pd_waste = mDenom > 0 ? round((mPdKg / mDenom) * 100, 2) : 0;
      mRowPct.dept_PD = mRowPct.pd_waste;

      let mOtherBlSum = 0;
      Object.entries(deptGroupsMap).forEach(([gKey, keysList]) => {
        let gMoKg = 0;
        keysList.forEach(ik => {
          const valKg = floatval(mAgg.items[ik]);
          mRowKg[ik] = round(valKg, 1);
          mRowPct[ik] = mDenom > 0 ? round((valKg / mDenom) * 100, 2) : 0;
          gMoKg += valKg;
        });
        mRowKg[`dept_${gKey}`] = round(gMoKg, 1);
        mRowPct[`dept_${gKey}`] = mDenom > 0 ? round((gMoKg / mDenom) * 100, 2) : 0;
        mOtherBlSum += gMoKg;
      });

      const mSheetTot = mAgg.sheetTotalBl > 0 ? mAgg.sheetTotalBl : (mPdKg + mOtherBlSum);
      const mDiffKg = (mCon > 0 && (mPdKg > 0 || mSheetTot > 0 || mOut > 0)) ? ((mCon - mOut) - mSheetTot) : 0;
      mRowKg.diff_waste = round(mDiffKg, 1);
      mRowKg.dept_DIFF = round(mDiffKg, 1);
      mRowPct.diff_waste = mDenom > 0 ? round((mDiffKg / mDenom) * 100, 2) : 0;
      mRowPct.dept_DIFF = mRowPct.diff_waste;

      deptMonthlyKg.push(mRowKg);
      deptMonthlyPct.push(mRowPct);
    }

    const deptWaste = {
      dailyPct: deptDailyPct,
      dailyKg: deptDailyKg,
      monthlyPct: deptMonthlyPct,
      monthlyKg: deptMonthlyKg,
      itemTotalsKg: deptItemTotalsKg,
      itemTotalsPct: deptItemTotalsPct,
      groupTotalsKg: deptGroupTotalsKg,
      groupTotalsPct: deptGroupTotalsPct,
      comparison: deptComparison,
      totalWeighedBlKg: round(totalSheetBlKgMTD, 1)
    };

    const weeklyMap = {};
    Object.entries(allDaysData).forEach(([iso, val]) => {
      const wNum = getISOWeekNumber(iso);
      const wKey = `W${String(wNum).padStart(2, '0')}`;
      if (!weeklyMap[wKey]) {
        weeklyMap[wKey] = {
          weekNum: wNum, weekKey: wKey, label: `W${wNum}`,
          consumption: 0, consumptionWithWaste: 0, output: 0, wasteKg: 0, wastePct: 0,
          startDate: iso, endDate: iso, daysCount: 0
        };
      }
      const c = val.consum;
      const w = val.waste11;
      weeklyMap[wKey].consumption += c;
      weeklyMap[wKey].output += val.output;
      weeklyMap[wKey].wasteKg += w;
      if (w > 0 && c > 0) weeklyMap[wKey].consumptionWithWaste += c;
      if (c > 0 || w > 0) weeklyMap[wKey].daysCount++;
      if (iso < weeklyMap[wKey].startDate) weeklyMap[wKey].startDate = iso;
      if (iso > weeklyMap[wKey].endDate) weeklyMap[wKey].endDate = iso;
    });

    const weeklyTrend = Object.keys(weeklyMap).sort().map(wKey => {
      const wObj = weeklyMap[wKey];
      const d = wObj.consumptionWithWaste > 0 ? wObj.consumptionWithWaste : wObj.consumption;
      wObj.wastePct = (d > 0 && wObj.wasteKg > 0) ? round((wObj.wasteKg / d) * 100, 2) : 0;
      wObj.consumption = round(wObj.consumption);
      wObj.consumptionWithWaste = round(wObj.consumptionWithWaste);
      wObj.output = round(wObj.output);
      wObj.wasteKg = round(wObj.wasteKg);
      return wObj;
    });

    const finalPayload = {
      success: true,
      source: 'google_sheet_filtered',
      usedSheet: usedSheetName,
      meta: {
        machine,
        month,
        monthNameTh: MONTH_NAMES_TH[month] || '',
        totalDays
      },
      data: transformed,
      summary,
      weightData: transformedWeight,
      weightSummary: weightTotals,
      deptWaste,
      yearlyTrend,
      weeklyTrend,
      machineSummaries
    };
    computedApiCache[apiCacheKey] = finalPayload;

    // ส่งสัญญาณ Event แจ้งเตือนหน้าเว็บ (index.html, output.html) ให้อัปเดตข้อมูลสดอัตโนมัติทันที
    try {
      window.dispatchEvent(new CustomEvent('staticApi:dataUpdated', {
        detail: {
          endpoint: 'api.php',
          machine,
          month,
          data: finalPayload
        }
      }));
    } catch (e) {}

    return makeJsonResponse(finalPayload);
  }

  // ==========================================================
  // 2. จำลอง output_targets_api.php
  // ==========================================================
  async function handleOutputTargetsApi(urlObj, init) {
    const method = (init?.method || 'GET').toUpperCase();
    const staticData = await fetchStaticJson('data/output_targets.json');
    const defaultTargets = staticData || {
      machines: {
        BHS: { name: 'เครื่อง BHS', dailyTarget: 126978, monthlyTarget: 3326000, unit: 'kg' },
        ISOWA: { name: 'เครื่อง ISOWA', dailyTarget: 35925, monthlyTarget: 941000, unit: 'kg' },
        YUELI: { name: 'เครื่อง YUELI', dailyTarget: 126978, monthlyTarget: 3326000, unit: 'kg' },
        TOTAL: { name: 'รวมทุกเครื่อง (TOTAL)', dailyTarget: 289881, monthlyTarget: 7593000, unit: 'kg' }
      },
      monthlyTargets: {
        '2026-01': { ISOWA: 614000, BHS: 3757000, YUELI: 3200000, TOTAL: 7571000 },
        '2026-02': { ISOWA: 593000, BHS: 3266000, YUELI: 2664000, TOTAL: 6523000 },
        '2026-03': { ISOWA: 858000, BHS: 3806000, YUELI: 3355000, TOTAL: 8019000 },
        '2026-04': { ISOWA: 1355000, BHS: 3761000, YUELI: 1706000, TOTAL: 6822000 },
        '2026-05': { ISOWA: 561000, BHS: 3526000, YUELI: 3144000, TOTAL: 7231000 },
        '2026-06': { ISOWA: 46000, BHS: 2722000, YUELI: 2444000, TOTAL: 5212000 },
        '2026-07': { ISOWA: 941000, BHS: 3326000, YUELI: 3326000, TOTAL: 7593000 },
        '2026-08': { ISOWA: 906000, BHS: 3202000, YUELI: 3202000, TOTAL: 7310000 },
        '2026-09': { ISOWA: 941000, BHS: 3326000, YUELI: 3326000, TOTAL: 7593000 },
        '2026-10': { ISOWA: 941000, BHS: 3326000, YUELI: 3326000, TOTAL: 7593000 },
        '2026-11': { ISOWA: 906000, BHS: 3202000, YUELI: 3202000, TOTAL: 7310000 },
        '2026-12': { ISOWA: 836000, BHS: 2956000, YUELI: 2956000, TOTAL: 6748000 }
      },
      updated_at: new Date().toISOString()
    };

    if (method === 'POST') {
      let payload = {};
      try { payload = JSON.parse(init.body || '{}'); } catch (e) {}
      if (payload.action === 'reset') {
        localStorage.setItem('output_targets_settings', JSON.stringify(defaultTargets));
        return makeJsonResponse({ success: true, data: defaultTargets });
      }
      const cur = Object.assign({}, defaultTargets, payload);
      cur.updated_at = new Date().toISOString();
      localStorage.setItem('output_targets_settings', JSON.stringify(cur));
      return makeJsonResponse({ success: true, data: cur });
    }

    // ดึงสดจากชีต Target Out-put
    const gsResp = await fetchGvizJsonp(DEFAULT_SHEET_ID, 'sheet=' + encodeURIComponent('Target Out-put'));
    if (gsResp && gsResp.table && Array.isArray(gsResp.table.rows) && gsResp.table.rows.length > 0) {
      const rows = gsResp.table.rows;
      const thaiMonths = {
        'มกราคม': '01', 'กุมภาพันธ์': '02', 'มีนาคม': '03', 'เมษายน': '04',
        'พฤษภาคม': '05', 'มิถุนายน': '06', 'กรกฎาคม': '07', 'สิงหาคม': '08',
        'กันยายน': '09', 'ตุลาคม': '10', 'พฤศจิกายน': '11', 'ธันวาคม': '12'
      };
      const monthlyTargets = { ...(defaultTargets.monthlyTargets || {}) };
      for (let i = 0; i < Math.min(12, rows.length); i++) {
        const r = rows[i].c || [];
        const mName = String(r[0]?.v ?? '').trim();
        const mCode = thaiMonths[mName] || String(i + 1).padStart(2, '0');
        const key = `2026-${mCode}`;
        const isoTon = floatval(r[1]?.v);
        const bhsTon = floatval(r[2]?.v);
        const yueTon = floatval(r[3]?.v);
        const totTon = floatval(r[4]?.v) || (isoTon + bhsTon + yueTon);
        monthlyTargets[key] = {
          ISOWA: round(isoTon * 1000),
          BHS: round(bhsTon * 1000),
          YUELI: round(yueTon * 1000),
          TOTAL: round(totTon * 1000)
        };
      }
      const liveData = {
        machines: defaultTargets.machines,
        monthlyTargets,
        source: 'google_sheet_target_output',
        updated_at: new Date().toISOString()
      };
      return makeJsonResponse({ success: true, data: liveData, source: 'google_sheet_live', is_default: false });
    }

    return makeJsonResponse({ success: true, data: defaultTargets, source: 'cached_file', is_default: false });
  }

  // ==========================================================
  // 3. จำลอง operating_days_api.php
  // ==========================================================
  async function handleOperatingDaysApi(urlObj, init) {
    const method = (init?.method || 'GET').toUpperCase();
    const staticData = await fetchStaticJson('data/operating_days.json');
    let current = staticData || {
      updated_at: new Date().toISOString(),
      defaultTargetDays: { BHS: 27, YUELI: 27, ISOWA: 27, TOTAL: 81 },
      monthlyTargetDays: {
        '2026-01': { ISOWA: 27, BHS: 27, YUELI: 27, TOTAL: 81 },
        '2026-02': { ISOWA: 25, BHS: 25, YUELI: 25, TOTAL: 75 },
        '2026-03': { ISOWA: 27, BHS: 27, YUELI: 27, TOTAL: 81 },
        '2026-04': { ISOWA: 24, BHS: 24, YUELI: 24, TOTAL: 72 },
        '2026-05': { ISOWA: 26, BHS: 26, YUELI: 26, TOTAL: 78 },
        '2026-06': { ISOWA: 26, BHS: 26, YUELI: 26, TOTAL: 78 },
        '2026-07': { ISOWA: 27, BHS: 27, YUELI: 27, TOTAL: 81 },
        '2026-08': { ISOWA: 26, BHS: 26, YUELI: 26, TOTAL: 78 },
        '2026-09': { ISOWA: 27, BHS: 27, YUELI: 27, TOTAL: 81 },
        '2026-10': { ISOWA: 27, BHS: 27, YUELI: 27, TOTAL: 81 },
        '2026-11': { ISOWA: 26, BHS: 26, YUELI: 26, TOTAL: 78 },
        '2026-12': { ISOWA: 24, BHS: 24, YUELI: 24, TOTAL: 72 }
      },
      records: {}
    };

    try {
      const saved = localStorage.getItem('operating_days_store_static');
      if (saved) current = Object.assign({}, current, JSON.parse(saved));
    } catch (e) {}

    if (method === 'POST') {
      let payload = {};
      try { payload = JSON.parse(init.body || '{}'); } catch (e) {}
      const monthKey = (payload.monthKey || '').trim();
      if (monthKey) {
        if (!current.records) current.records = {};
        if (!current.records[monthKey]) {
          current.records[monthKey] = { targetDays: current.defaultTargetDays, BHS: [], YUELI: [], ISOWA: [] };
        }
        if (payload.matrix) {
          ['BHS', 'YUELI', 'ISOWA'].forEach(m => {
            if (Array.isArray(payload.matrix[m])) current.records[monthKey][m] = payload.matrix[m];
          });
        }
        if (payload.targetDays) {
          current.records[monthKey].targetDays = payload.targetDays;
          current.monthlyTargetDays[monthKey] = payload.targetDays;
        }
      }
      if (payload.monthlyTargetDays) {
        Object.assign(current.monthlyTargetDays, payload.monthlyTargetDays);
      }
      current.updated_at = new Date().toISOString();
      try { localStorage.setItem('operating_days_store_static', JSON.stringify(current)); } catch (e) {}
      return makeJsonResponse({ success: true, data: current });
    }

    const monthKey = (urlObj.searchParams.get('monthKey') || '').trim();
    if (monthKey) {
      const monthRecord = current.records?.[monthKey] || null;
      const monthTargets = current.monthlyTargetDays?.[monthKey] || monthRecord?.targetDays || current.defaultTargetDays;
      return makeJsonResponse({
        success: true,
        monthKey,
        data: monthRecord,
        targetDays: monthTargets,
        defaultTargetDays: current.defaultTargetDays,
        monthlyTargetDays: current.monthlyTargetDays
      });
    }
    return makeJsonResponse({ success: true, data: current });
  }

  // ==========================================================
  // 4. จำลอง targets_api.php
  // ==========================================================
  async function handleTargetsApi(urlObj, init) {
    const method = (init?.method || 'GET').toUpperCase();
    const staticData = await fetchStaticJson('data/targets.json');
    let current = staticData || {
      allWaste: 5.00,
      items: {
        ncp: 2.00, def: 1.10, web: 0.15, control: 1.01, om: 0.05,
        order: 0.20, core: 0.15, spec: 0.15, conveyor: 0.03, qc: 0.07, reject: 0.09
      },
      updated_at: new Date().toISOString()
    };

    try {
      const saved = localStorage.getItem('waste_targets_store_static');
      if (saved) current = Object.assign({}, current, JSON.parse(saved));
    } catch (e) {}

    if (method === 'POST') {
      let payload = {};
      try { payload = JSON.parse(init.body || '{}'); } catch (e) {}
      if (payload.action === 'reset') {
        localStorage.removeItem('waste_targets_store_static');
        return makeJsonResponse({ success: true, data: current });
      }
      if (payload.allWaste !== undefined) current.allWaste = round(payload.allWaste, 2);
      if (payload.items && typeof payload.items === 'object') {
        Object.keys(current.items).forEach(k => {
          if (payload.items[k] !== undefined) current.items[k] = round(payload.items[k], 2);
        });
      }
      current.updated_at = new Date().toISOString();
      try { localStorage.setItem('waste_targets_store_static', JSON.stringify(current)); } catch (e) {}
      return makeJsonResponse({ success: true, data: current });
    }

    return makeJsonResponse({ success: true, data: current, is_default: false });
  }

  // ==========================================================
  // 5. จำลอง budget_monthly_api.php, budget_api.php, budget_cost_detail_api.php
  // ==========================================================
  async function handleBudgetMonthlyApi(urlObj) {
    let reqMachine = (urlObj.searchParams.get('machine') || 'TOTAL').trim().toUpperCase();
    if (!['TOTAL', 'BHS', 'ISOWA', 'YUELI'].includes(reqMachine)) reqMachine = 'TOTAL';
    const db = await fetchStaticJson('data/budget_database_v2.json');
    if (db && db.machines && db.machines[reqMachine]) {
      return makeJsonResponse({
        success: true,
        machine: reqMachine,
        data: db.machines[reqMachine],
        machines: ['TOTAL', 'BHS', 'ISOWA', 'YUELI'],
        updated_at: db.updated_at || new Date().toISOString(),
        cached: true
      });
    }
    return makeJsonResponse({ success: false, error: 'Budget data unavailable' });
  }

  async function handleBudgetCostDetailApi(urlObj) {
    let reqMachine = (urlObj.searchParams.get('machine') || 'TOTAL').trim().toUpperCase();
    if (!['TOTAL', 'BHS', 'ISOWA', 'YUELI'].includes(reqMachine)) reqMachine = 'TOTAL';

    const db = await fetchStaticJson('data/budget_database_v2.json');
    const machData = db?.machines?.[reqMachine] || db?.machines?.TOTAL;
    if (machData && machData.cost_target) {
      const cTarget = machData.cost_target;
      const cActual = machData.cost_actual || {};
      const prod = machData.production || {};
      const catNames = {
        coal: 'ถ่านหิน', glue: 'กาว', water: 'ค่าน้ำประปา', air: 'ค่าลม',
        elec: 'ค่าไฟฟ้า', repair: 'ค่าซ่อมแซมเครื่องจักร', ot: 'ค่าล่วงเวลา',
        labor: 'ค่าแรง', total: 'Total VC+FC'
      };
      const costs = {};
      Object.entries(catNames).forEach(([catKey, catLabel]) => {
        costs[catLabel] = {};
        let allTv = 0, allAv = 0, allTOut = 0, allAOut = 0;
        let sumTbk = 0, cntTbk = 0, sumAbk = 0, cntAbk = 0;
        for (let m = 1; m <= 12; m++) {
          const t = cTarget[m]?.[catKey] || { val: 0, qty: 0, bkg: 0 };
          const a = cActual[m]?.[catKey] || { val: 0, qty: 0, bkg: 0 };
          const tv = t.val || 0, av = a.val || 0;
          const tbk = t.bkg || 0, abk = a.bkg || 0;
          const pct = (tv > 0 && av > 0) ? round((av / tv) * 100, 1) : null;
          costs[catLabel]['m' + m] = {
            target_value: tv > 0 ? round(tv) : null,
            target_bahtkg: tbk > 0 ? round(tbk, 3) : null,
            actual_value: av > 0 ? round(av) : null,
            actual_bahtkg: abk > 0 ? round(abk, 3) : null,
            pct_actual: pct
          };
          allTv += tv; allAv += av;
          const mProd = prod['m' + m] || {};
          if (tv > 0 && (mProd.output_target || 0) > 0) allTOut += mProd.output_target;
          if (av > 0 && (mProd.output_actual || 0) > 0) allAOut += mProd.output_actual;
          if (tbk > 0) { sumTbk += tbk; cntTbk++; }
          if (abk > 0) { sumAbk += abk; cntAbk++; }
        }
        const allTbk = (allTv > 0 && allTOut > 0) ? round(allTv / allTOut, 3) : (cntTbk > 0 ? round(sumTbk / cntTbk, 3) : null);
        const allAbk = (allAv > 0 && allAOut > 0) ? round(allAv / allAOut, 3) : (cntAbk > 0 ? round(sumAbk / cntAbk, 3) : null);
        costs[catLabel].ALL = {
          target_value: allTv > 0 ? round(allTv) : null,
          target_bahtkg: allTbk,
          actual_value: allAv > 0 ? round(allAv) : null,
          actual_bahtkg: allAbk,
          pct_actual: (allTv > 0 && allAv > 0) ? round((allAv / allTv) * 100, 1) : null
        };
      });
      return makeJsonResponse({
        success: true,
        machine: reqMachine,
        costs,
        updated_at: db.updated_at || new Date().toISOString()
      });
    }

    const costDetail = await fetchStaticJson('data/budget_cost_detail.json');
    if (costDetail && costDetail.costs) {
      return makeJsonResponse({
        success: true,
        machine: reqMachine,
        costs: costDetail.costs,
        updated_at: costDetail.updated_at || new Date().toISOString()
      });
    }
    return makeJsonResponse({ success: false, error: 'No cost detail data' });
  }

  async function handleBudgetApi(urlObj) {
    let selectedMonth = parseInt(urlObj.searchParams.get('month') || String(new Date().getMonth() + 1), 10);
    if (isNaN(selectedMonth) || selectedMonth < 1 || selectedMonth > 12) selectedMonth = new Date().getMonth() + 1;
    let selectedMachine = (urlObj.searchParams.get('machine') || 'TOTAL').trim().toUpperCase();
    if (!['TOTAL', 'BHS', 'YUELI', 'ISOWA'].includes(selectedMachine)) selectedMachine = 'TOTAL';

    const productionMonths = {
      1:  { con_t: 7418912, con_a: 6949630, out_t: 6602831, out_a: 6137701, w11: 11.68, w485: 5.55 },
      2:  { con_t: 6848226, con_a: 5827824, out_t: 6094921, out_a: 5169130, w11: 11.30, w485: 5.20 },
      3:  { con_t: 7418912, con_a: 7128650, out_t: 6602831, out_a: 6357217, w11: 10.82, w485: 4.83 },
      4:  { con_t: 6562883, con_a: 6507650, out_t: 5840966, out_a: 5826254, w11: 10.47, w485: 4.89 },
      5:  { con_t: 7418912, con_a: 8272089, out_t: 6602831, out_a: 7417037, w11: 10.34, w485: 5.10 },
      6:  { con_t: 6848226, con_a: 7588223, out_t: 6094921, out_a: 6777593, w11: 10.68, w485: 5.19 },
      7:  { con_t: 7418912, con_a: 8165325, out_t: 6602831, out_a: 7293680, w11: 10.67, w485: 5.24 },
      8:  { con_t: 7133569, con_a: 7405017, out_t: 6348876, out_a: 6560576, w11: 10.34, w485: 5.95 },
      9:  { con_t: 7418912, con_a: 7115974, out_t: 6602831, out_a: 6321601, w11: 9.73,  w485: 5.84 },
      10: { con_t: 7418912, con_a: 7571110, out_t: 6602831, out_a: 6770906, w11: 10.57, w485: 5.52 },
      11: { con_t: 7133569, con_a: 8188675, out_t: 6348876, out_a: 7274966, w11: 11.16, w485: 5.74 },
      12: { con_t: 6562883, con_a: 7257540, out_t: 5840966, out_a: 6430414, w11: 11.40, w485: 5.81 }
    };
    const costTargets = { coal: 0.282, glue: 0.376, water: 0.005, air: 0.025, elec: 0.227, repair: 0.150, ot: 0.051, labor: 0.112, total: 1.228 };
    const costActuals = {
      1:  { coal: 0.236, glue: 0.509, water: 0.005, air: 0.022, elec: 0.218, repair: 0.207, ot: 0.066, labor: 0.113, total: 1.376 },
      2:  { coal: 0.248, glue: 0.356, water: 0.004, air: 0.015, elec: 0.177, repair: 0.188, ot: 0.056, labor: 0.104, total: 1.149 },
      3:  { coal: 0.225, glue: 0.378, water: 0.004, air: 0.017, elec: 0.166, repair: 0.162, ot: 0.059, labor: 0.099, total: 1.109 },
      4:  { coal: 0.327, glue: 0.379, water: 0.005, air: 0.021, elec: 0.217, repair: 0.190, ot: 0.062, labor: 0.108, total: 1.309 },
      5:  { coal: 0.234, glue: 0.328, water: 0.004, air: 0.017, elec: 0.160, repair: 0.174, ot: 0.052, labor: 0.089, total: 1.066 },
      6:  { coal: 0.245, glue: 0.328, water: 0.005, air: 0.017, elec: 0.172, repair: 0.256, ot: 0.059, labor: 0.127, total: 1.209 },
      7:  { coal: 0.256, glue: 0.368, water: 0.004, air: 0.012, elec: 0.124, repair: 0.094, ot: 0.047, labor: 0.098, total: 1.013 },
      8:  { coal: 0.248, glue: 0.405, water: 0.004, air: 0.014, elec: 0.159, repair: 0.125, ot: 0.047, labor: 0.109, total: 1.111 },
      9:  { coal: 0.259, glue: 0.372, water: 0.004, air: 0.016, elec: 0.192, repair: 0.172, ot: 0.056, labor: 0.113, total: 1.183 },
      10: { coal: 0.201, glue: 0.374, water: 0.004, air: 0.017, elec: 0.190, repair: 0.245, ot: 0.046, labor: 0.089, total: 1.166 },
      11: { coal: 0.227, glue: 0.421, water: 0.004, air: 0.020, elec: 0.209, repair: 0.191, ot: 0.049, labor: 0.096, total: 1.207 },
      12: { coal: 0.241, glue: 0.366, water: 0.004, air: 0.017, elec: 0.199, repair: 0.143, ot: 0.052, labor: 0.093, total: 1.164 }
    };
    const financialMonths = {
      1:  { paper: -241436,  running: 1407369,  net: 1165932 },
      2:  { paper: -1794292, running: -1200913, net: -2995205 },
      3:  { paper: 118980,   running: -593332,  net: -474352 },
      4:  { paper: 504911,   running: -1290269, net: -785358 },
      5:  { paper: 845005,   running: -576945,  net: 268060 },
      6:  { paper: 757618,   running: -1018710, net: -261092 },
      7:  { paper: -791269,  running: -3516019, net: -4307288 },
      8:  { paper: 242033,   running: -1407204, net: -1165170 },
      9:  { paper: -212018,  running: -1299787, net: -1511805 },
      10: { paper: 0,        running: -4703785, net: 0 },
      11: { paper: 0,        running: -2835487, net: 0 },
      12: { paper: 0,        running: -34879,   net: 0 }
    };

    const db = await fetchStaticJson('data/budget_database_v2.json');
    const mMach = db?.machines?.[selectedMachine] || db?.machines?.TOTAL;
    if (mMach) {
      const mFin = mMach.financials;
      const mCt = mMach.cost_target;
      const mCa = mMach.cost_actual;
      if (mFin) {
        for (let i = 1; i <= 12; i++) {
          financialMonths[i] = {
            paper: round(mFin.profit_paper?.actual?.[i] || 0),
            running: round(mFin.running_cost?.actual?.[i] || 0),
            net: round(mFin.profit_net?.actual?.[i] || 0)
          };
        }
      }
      if (mCt && mCa && mCa[selectedMonth]) {
        ['coal', 'glue', 'water', 'air', 'elec', 'repair', 'ot', 'labor'].forEach(ck => {
          if (mCt[selectedMonth]?.[ck]?.bkg > 0) costTargets[ck] = mCt[selectedMonth][ck].bkg;
          if (mCa[selectedMonth]?.[ck]?.bkg > 0) costActuals[selectedMonth][ck] = mCa[selectedMonth][ck].bkg;
        });
      }
    }

    const p = productionMonths[selectedMonth] || productionMonths[1];
    const c = costActuals[selectedMonth] || costActuals[1];
    const f = financialMonths[selectedMonth] || financialMonths[1];
    const t = costTargets;

    const costItem = (name, tVal, aVal) => {
      const diff = round(tVal - aVal, 3);
      const pass = diff >= 0;
      const pct = aVal > 0 ? round((tVal / aVal) * 100, 1) : 100;
      return { title: name, target: tVal, actual: aVal, unit: 'บาท/kg', status: pass ? 'ได้เป้า' : 'เกินเป้า', achievedPct: pct, diff, pass, isCurrency: true };
    };

    const w11Pass = p.w11 <= 11.00;
    const w485Pass = p.w485 <= 4.85;
    const monthData = {
      consum: { title: 'Consumtion', target: p.con_t, actual: p.con_a, unit: 'กก.', status: 'ผลิตได้', achievedPct: round((p.con_a / p.con_t) * 100), diff: p.con_a - p.con_t, pass: true, isCurrency: false },
      output: { title: 'Out Put', target: p.out_t, actual: p.out_a, unit: 'กก.', status: 'ผลิตได้', achievedPct: round((p.out_a / p.out_t) * 100), diff: p.out_a - p.out_t, pass: true, isCurrency: false },
      waste11: { title: 'Waste 11.00%', target: 11.00, actual: p.w11, unit: '%', status: w11Pass ? 'ได้เป้า' : 'เกินเป้า', achievedPct: round((11.00 / p.w11) * 100), diff: round(11.00 - p.w11, 2), pass: w11Pass, isCurrency: false },
      waste485: { title: 'Waste 4.85%', target: 4.85, actual: p.w485, unit: '%', status: w485Pass ? 'ได้เป้า' : 'เกินเป้า', achievedPct: round((4.85 / p.w485) * 100), diff: round(4.85 - p.w485, 2), pass: w485Pass, isCurrency: false },
      cost_coal: costItem('ถ่านหิน', t.coal, c.coal),
      cost_glue: costItem('กาว', t.glue, c.glue),
      cost_water: costItem('ค่าน้ำประปา', t.water, c.water),
      cost_air: costItem('ค่าลม', t.air, c.air),
      cost_elec: costItem('ค่าไฟฟ้า', t.elec, c.elec),
      cost_repair: costItem('ค่าซ่อมแซม', t.repair, c.repair),
      cost_ot: costItem('ค่าล่วงเวลา', t.ot, c.ot),
      cost_labor: costItem('ค่าแรง', t.labor, c.labor),
      budget_b_kg: costItem('Budjet B/kg', t.total, c.total),
      profit_paper: { title: 'กำไรค่ากระดาษ', target: null, actual: f.paper, unit: 'บาท', status: f.paper < 0 ? 'ติดลบ' : 'ได้กำไร', note: f.paper < 0 ? 'คุมของเสียเกินเป้าหมาย' : 'ตามเป้าหมาย', diff: null, pass: f.paper >= 0, isCurrency: true },
      running_cost: { title: 'Runing cost', target: null, actual: f.running, unit: 'บาท', status: f.running < 0 ? 'ติดลบ' : 'ได้กำไร', note: f.running < 0 ? 'รวมรายได้หักค่าใช้จ่าย' : 'ตามเป้าหมาย', diff: null, pass: f.running >= 0, isCurrency: true },
      net_profit: { title: 'กำไรสุทธิ', target: null, actual: f.net, unit: 'บาท', status: f.net < 0 ? 'ติดลบ' : 'ได้กำไร', note: f.net < 0 ? 'รวมค่าต้นทุนกระดาษหัก...' : 'ตามเป้าหมาย', diff: null, pass: f.net >= 0, isCurrency: true }
    };

    let passCount = 0, failCount = 0, totalCount = 0;
    const diffChartItems = [];
    Object.entries(monthData).forEach(([key, item]) => {
      if (item.pass !== undefined) {
        totalCount++;
        if (item.pass) passCount++; else failCount++;
      }
      if (['cost_coal', 'cost_glue', 'cost_water', 'cost_air', 'cost_elec', 'cost_repair', 'cost_ot', 'cost_labor'].includes(key)) {
        diffChartItems.push({ key, name: item.title, diff: floatval(item.diff), target: floatval(item.target), actual: floatval(item.actual), pass: item.pass });
      }
    });
    const overallPct = totalCount > 0 ? round((passCount / totalCount) * 100) : 0;

    return makeJsonResponse({
      success: true,
      month: selectedMonth,
      machine: selectedMachine,
      summary: { passCount, failCount, totalCount, overallPct, scoreText: `${overallPct}%`, resultText: `ผลลัพธ์ ${passCount} / ${failCount}` },
      items: monthData,
      chart: diffChartItems,
      updated_at: new Date().toISOString()
    });
  }

  async function handleUploadApi(urlObj, init) {
    const method = (init?.method || 'GET').toUpperCase();
    const staticImp = await fetchStaticJson('data/imported_data.json');
    let current = staticImp || { con_out: {}, waste: {} };
    try {
      const saved = localStorage.getItem('imported_data_store_static');
      if (saved) current = Object.assign({}, current, JSON.parse(saved));
    } catch (e) {}

    if (method === 'POST') {
      let payload = {};
      try { payload = JSON.parse(init.body || '{}'); } catch (e) {}
      if (payload.action === 'clear') {
        localStorage.removeItem('imported_data_store_static');
        return makeJsonResponse({ success: true, message: 'ล้างข้อมูลนำเข้าเรียบร้อยแล้ว' });
      }
      Object.assign(current, payload);
      try { localStorage.setItem('imported_data_store_static', JSON.stringify(current)); } catch (e) {}
      return makeJsonResponse({ success: true, data: current });
    }
    return makeJsonResponse({ success: true, data: current });
  }

  async function handleEmployeesApi(urlObj, init) {
    const method = (init?.method || 'GET').toUpperCase();
    const staticStore = await fetchStaticJson('data/employees_store.json');
    let store = staticStore || { employees: [], attendance: [], daily_shifts: [], updated_at: null };
    try {
      const saved = localStorage.getItem('employees_store_static_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && Array.isArray(parsed.employees) && parsed.employees.length > 0) {
          store = Object.assign({}, store, parsed);
        }
      }
    } catch (e) {}

    if (method === 'GET') {
      return makeJsonResponse({
        success: true,
        employees: store.employees || [],
        attendance: store.attendance || [],
        daily_shifts: store.daily_shifts || [],
        updated_at: store.updated_at || null
      });
    }

    if (method === 'POST') {
      let payload = {};
      try { payload = JSON.parse(init.body || '{}'); } catch (e) {}
      const action = payload.action || 'edit_employee';

      if (action === 'sync_all' || action === 'save_all') {
        if (Array.isArray(payload.employees)) store.employees = payload.employees;
        if (payload.attendance) store.attendance = payload.attendance;
        if (payload.daily_shifts) store.daily_shifts = payload.daily_shifts;
        store.updated_at = new Date().toISOString();
        try { localStorage.setItem('employees_store_static_v1', JSON.stringify(store)); } catch (e) {}
        return makeJsonResponse({ success: true, message: 'บันทึกข้อมูลพนักงานทั้งหมดสำเร็จ' });
      }

      if (action === 'edit_employee' || action === 'update_employee') {
        const emp = payload.employee || payload;
        const code = String(emp.employee_code || '');
        const id = emp.id ?? null;
        if (!Array.isArray(store.employees)) store.employees = [];
        let found = false;
        for (let i = 0; i < store.employees.length; i++) {
          const ex = store.employees[i];
          if ((id !== null && String(ex.id ?? '') === String(id)) || (code !== '' && String(ex.employee_code ?? '') === code)) {
            const merged = Object.assign({}, ex, emp);
            if (!emp.start_date && ex.start_date) merged.start_date = ex.start_date;
            if (!emp.birth_date && ex.birth_date) merged.birth_date = ex.birth_date;
            if (!emp.phone && ex.phone) merged.phone = ex.phone;
            store.employees[i] = merged;
            found = true;
            break;
          }
        }
        if (!found) store.employees.push(emp);
        store.updated_at = new Date().toISOString();
        try { localStorage.setItem('employees_store_static_v1', JSON.stringify(store)); } catch (e) {}
        return makeJsonResponse({ success: true, message: 'อัปเดตข้อมูลพนักงานสำเร็จ', employee: emp });
      }

      if (action === 'update_status') {
        const id = payload.id ?? null;
        const code = String(payload.employee_code || '');
        const status = payload.status || 'active';
        const resignedDate = payload.resigned_date || '';
        const notes = payload.notes || '';
        let updatedEmp = null;
        if (Array.isArray(store.employees)) {
          for (let i = 0; i < store.employees.length; i++) {
            const ex = store.employees[i];
            if ((id !== null && String(ex.id ?? '') === String(id)) || (code !== '' && String(ex.employee_code ?? '') === code)) {
              ex.status = status;
              ex.resigned_date = ['resigned', 'terminated', 'suspended'].includes(status) ? resignedDate : '';
              ex.notes = notes;
              ex.updated_at = new Date().toISOString();
              updatedEmp = ex;
              break;
            }
          }
        }
        store.updated_at = new Date().toISOString();
        try { localStorage.setItem('employees_store_static_v1', JSON.stringify(store)); } catch (e) {}
        return makeJsonResponse({ success: true, message: 'ปรับสถานะพนักงานสำเร็จ', employee: updatedEmp });
      }
    }
    return makeJsonResponse({ success: false, error: 'Unknown action' });
  }

  // ==========================================================
  // ตัวดักจับ window.fetch (Interceptor)
  // ==========================================================
  function matchPhpRoute(urlStr) {
    try {
      const urlObj = new URL(urlStr, window.location.href);
      const path = urlObj.pathname;
      if (path.endsWith('/api.php') || path === 'api.php') return { handler: handleApiPhp, urlObj };
      if (path.endsWith('/output_targets_api.php') || path === 'output_targets_api.php') return { handler: handleOutputTargetsApi, urlObj };
      if (path.endsWith('/operating_days_api.php') || path === 'operating_days_api.php') return { handler: handleOperatingDaysApi, urlObj };
      if (path.endsWith('/targets_api.php') || path === 'targets_api.php') return { handler: handleTargetsApi, urlObj };
      if (path.endsWith('/budget_monthly_api.php') || path === 'budget_monthly_api.php') return { handler: handleBudgetMonthlyApi, urlObj };
      if (path.endsWith('/budget_cost_detail_api.php') || path === 'budget_cost_detail_api.php') return { handler: handleBudgetCostDetailApi, urlObj };
      if (path.endsWith('/budget_api.php') || path === 'budget_api.php') return { handler: handleBudgetApi, urlObj };
      if (path.endsWith('/upload_api.php') || path === 'upload_api.php') return { handler: handleUploadApi, urlObj };
      if (path.endsWith('/employees_api.php') || path === 'employees_api.php') return { handler: handleEmployeesApi, urlObj };
    } catch (e) {}
    return null;
  }

  const isStaticHost = /\.github\.io$|\.vercel\.app$|\.pages\.dev$|\.netlify\.app$/i.test(window.location.hostname) || window.location.protocol === 'file:';

  // ==========================================================
  // หน้าจอ Loading Frosted Glass ตอนเปิดเว็บทุกหน้า — ค้างจนกว่าข้อมูลล่าสุดจาก Google Sheet จะอัปเดตเสร็จ
  // ==========================================================
  (function initLiveSyncSplash() {
    const SPLASH_THEMES = {
      'index.html': {
        title: 'Waste รายวัน Dashboard',
        subtitle: 'กำลังอัปเดตข้อมูล Waste ล่าสุดจาก Google Sheet...',
        gradFrom: '#10b981',
        gradTo: '#059669',
        barGrad: 'linear-gradient(90deg,#10b981,#34d399)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#a7f3d0)',
        border: 'rgba(52,211,153,0.45)',
        glow: 'rgba(16,185,129,0.35)',
        svg: '<path stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" d="M3 17l6-6 4 4 8-8"/><path stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" d="M17 7h4v4"/>'
      },
      'output.html': {
        title: 'Out-put Production Dashboard',
        subtitle: 'กำลังอัปเดตข้อมูล Out-put ล่าสุดจาก Google Sheet...',
        gradFrom: '#3b82f6',
        gradTo: '#2563eb',
        barGrad: 'linear-gradient(90deg,#3b82f6,#60a5fa)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#bfdbfe)',
        border: 'rgba(96,165,250,0.45)',
        glow: 'rgba(59,130,246,0.35)',
        svg: '<rect x="3" y="12" width="4" height="8" rx="1" fill="currentColor"/><rect x="10" y="7" width="4" height="13" rx="1" fill="currentColor"/><rect x="17" y="4" width="4" height="16" rx="1" fill="currentColor"/>'
      },
      'machine.html': {
        title: 'preference SHIFT',
        subtitle: 'กำลังอัปเดตข้อมูล preference SHIFT ล่าสุดจาก Google Sheet...',
        gradFrom: '#f59e0b',
        gradTo: '#d97706',
        barGrad: 'linear-gradient(90deg,#f59e0b,#fbbf24)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#fde68a)',
        border: 'rgba(251,191,36,0.45)',
        glow: 'rgba(245,158,11,0.35)',
        svg: '<circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="2" fill="none"/><path stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'
      },
      'budget.html': {
        title: 'Budget Control Dashboard',
        subtitle: 'กำลังอัปเดตข้อมูล Budget ล่าสุดจาก Google Sheet...',
        gradFrom: '#f43f5e',
        gradTo: '#e11d48',
        barGrad: 'linear-gradient(90deg,#f43f5e,#fb7185)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#fecdd3)',
        border: 'rgba(251,113,133,0.45)',
        glow: 'rgba(244,63,94,0.35)',
        svg: '<rect x="4" y="3" width="16" height="18" rx="2" stroke="currentColor" stroke-width="2" fill="none"/><line x1="8" y1="8" x2="16" y2="8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><line x1="8" y1="13" x2="10" y2="13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><line x1="14" y1="13" x2="16" y2="13" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><line x1="8" y1="17" x2="16" y2="17" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
      },
      'employees.html': {
        title: 'ระเบียนพนักงานฝ่ายผลิต (PD)',
        subtitle: 'กำลังอัปเดตข้อมูลพนักงานล่าสุดจาก Google Sheet...',
        gradFrom: '#f97316',
        gradTo: '#d97706',
        barGrad: 'linear-gradient(90deg,#f97316,#fbbf24)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#fed7aa)',
        border: 'rgba(251,146,60,0.45)',
        glow: 'rgba(249,115,22,0.35)',
        svg: '<rect x="3" y="5" width="18" height="14" rx="2.5" stroke="currentColor" stroke-width="2" fill="none"/><circle cx="9" cy="11" r="2" fill="currentColor"/><path d="M6.5 16c.5-1.5 4.5-1.5 5 0" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/><line x1="14" y1="10" x2="18" y2="10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><line x1="14" y1="14" x2="18" y2="14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
      },
      'attendance.html': {
        title: 'ตารางบันทึกเวลาทำงาน (PD)',
        subtitle: 'กำลังอัปเดตข้อมูลเวลาทำงานล่าสุดจาก Google Sheet...',
        gradFrom: '#f97316',
        gradTo: '#d97706',
        barGrad: 'linear-gradient(90deg,#f97316,#fbbf24)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#fed7aa)',
        border: 'rgba(251,146,60,0.45)',
        glow: 'rgba(249,115,22,0.35)',
        svg: '<rect x="3" y="5" width="18" height="16" rx="2.5" stroke="currentColor" stroke-width="2" fill="none"/><line x1="3" y1="10" x2="21" y2="10" stroke="currentColor" stroke-width="2"/><path d="M9 15l2 2 4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
      },
      'dashboard.html': {
        title: 'ภาพรวมกำลังพลฝ่ายผลิต (PD)',
        subtitle: 'กำลังอัปเดตข้อมูลสรุปกำลังพลล่าสุดจาก Google Sheet...',
        gradFrom: '#f97316',
        gradTo: '#d97706',
        barGrad: 'linear-gradient(90deg,#f97316,#fbbf24)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#fed7aa)',
        border: 'rgba(251,146,60,0.45)',
        glow: 'rgba(249,115,22,0.35)',
        svg: '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" fill="none"/><path d="M12 3v9l6.5 4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
      },
      'chart.html': {
        title: 'แผนผังตำแหน่งงานฝ่ายผลิต (PD)',
        subtitle: 'กำลังอัปเดตผังตำแหน่งงานล่าสุดจาก Google Sheet...',
        gradFrom: '#f97316',
        gradTo: '#d97706',
        barGrad: 'linear-gradient(90deg,#f97316,#fbbf24)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#fed7aa)',
        border: 'rgba(251,146,60,0.45)',
        glow: 'rgba(249,115,22,0.35)',
        svg: '<rect x="9" y="3" width="6" height="4" rx="1" fill="currentColor"/><rect x="3" y="16" width="6" height="4" rx="1" fill="currentColor"/><rect x="15" y="16" width="6" height="4" rx="1" fill="currentColor"/><path d="M12 7v5M6 16v-4h12v4" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/>'
      },
      'ot.html': {
        title: 'สรุปและจัดอันดับ OT พนักงาน (BHS / YUELI)',
        subtitle: 'กำลังดึงข้อมูล OT พนักงานเครื่อง BHS และ YUELI ล่าสุดจาก Google Sheet...',
        gradFrom: '#f97316',
        gradTo: '#ea580c',
        barGrad: 'linear-gradient(90deg,#f97316,#fbbf24)',
        titleGrad: 'linear-gradient(90deg,#ffffff,#fed7aa)',
        border: 'rgba(251,146,60,0.45)',
        glow: 'rgba(249,115,22,0.35)',
        svg: '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2" fill="none"/><path d="M12 7v5l3.5 2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M16 3l3 3M8 3L5 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
      }
    };

    const pathPage = (window.location.pathname.split('/').pop() || 'index.html').toLowerCase() || 'index.html';
    const theme = SPLASH_THEMES[pathPage];

    let overlayEl = null;
    let barEl = null;
    let pctEl = null;
    let stageEl = null;
    let subEl = null;
    let bgCanvasEl = null;
    let bgCtx = null;
    let bgWidth = 0;
    let bgHeight = 0;
    let bgDpr = 1;
    let bgNodes = [];
    let bgStreaks = [];
    let bgResizeHandler = null;
    let bgStartTime = 0;
    let completed = false;
    let targetPct = 14;
    let displayPct = 0;
    let rafId = null;
    let creepTimer = null;
    let failsafeTimer = null;

    function hexToRgb(hex) {
      let c = String(hex || '').replace('#', '').trim();
      if (c.length === 3) c = c.split('').map(x => x + x).join('');
      const num = parseInt(c, 16);
      if (isNaN(num)) return [16, 185, 129];
      return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
    }

    const rgbFrom = hexToRgb(theme ? theme.gradFrom : '#10b981');
    const rgbTo = hexToRgb(theme ? theme.gradTo : '#059669');
    const rgbaFrom = (a) => `rgba(${rgbFrom[0]},${rgbFrom[1]},${rgbFrom[2]},${a})`;
    const rgbaTo = (a) => `rgba(${rgbTo[0]},${rgbTo[1]},${rgbTo[2]},${a})`;

    function initSplashBgCanvas() {
      if (!bgCanvasEl) return;
      bgCtx = bgCanvasEl.getContext('2d');
      if (!bgCtx) return;

      const resizeCanvas = () => {
        if (!bgCanvasEl) return;
        bgWidth = Math.max(window.innerWidth || 1280, 320);
        bgHeight = Math.max(window.innerHeight || 720, 320);
        bgDpr = Math.min(window.devicePixelRatio || 1, 2);
        bgCanvasEl.width = Math.round(bgWidth * bgDpr);
        bgCanvasEl.height = Math.round(bgHeight * bgDpr);
      };

      resizeCanvas();
      bgResizeHandler = resizeCanvas;
      window.addEventListener('resize', resizeCanvas);

      // Seed 54 constellation nodes across full viewport immediately (never empty on frame 1)
      bgNodes = [];
      for (let i = 0; i < 54; i++) {
        const angle = (i * 137.508) * Math.PI / 180;
        const speed = 0.25 + (i % 5) * 0.14;
        bgNodes.push({
          x: ((i * 197 + 53) % 1000) / 1000 * bgWidth,
          y: ((i * 313 + 79) % 1000) / 1000 * bgHeight,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          r: 1.8 + (i % 4) * 0.95,
          pulsePhase: i * 0.55,
          accent: i % 3 === 0
        });
      }

      // Seed 9 glowing neon data streaks gliding across outer viewport lanes
      bgStreaks = [];
      const lanesY = [0.10, 0.17, 0.24, 0.34, 0.66, 0.76, 0.84, 0.91, 0.13];
      for (let i = 0; i < lanesY.length; i++) {
        const dir = i % 2 === 0 ? 1 : -1;
        bgStreaks.push({
          x: ((i * 211) % 1000) / 1000 * bgWidth,
          yRatio: lanesY[i],
          len: 110 + (i % 4) * 55,
          speed: dir * (2.6 + (i % 3) * 1.4),
          alpha: 0.32 + (i % 3) * 0.14,
          accent: i % 2 === 0
        });
      }
      bgStartTime = performance.now();
    }

    function drawSplashBgFrame(now) {
      if (!bgCtx || !bgCanvasEl || bgWidth < 10 || bgHeight < 10) return;
      const t = ((now || performance.now()) - bgStartTime) * 0.001;
      const ctx = bgCtx;

      ctx.save();
      ctx.setTransform(bgDpr, 0, 0, bgDpr, 0, 0);
      ctx.clearRect(0, 0, bgWidth, bgHeight);

      // Layer 1: 3 flowing luminous data waves across the entire viewport
      const waves = [
        { yBase: 0.24, amp: 34, freq: 0.0052, speed: 1.15, width: 2.0, col: rgbaFrom(0.28) },
        { yBase: 0.52, amp: 46, freq: 0.0041, speed: -0.92, width: 2.4, col: 'rgba(56,189,248,0.22)' },
        { yBase: 0.78, amp: 38, freq: 0.0058, speed: 1.35, width: 2.0, col: rgbaTo(0.28) }
      ];
      waves.forEach((w, wi) => {
        ctx.beginPath();
        const y0 = bgHeight * w.yBase;
        for (let x = 0; x <= bgWidth; x += 22) {
          const y = y0 + Math.sin(x * w.freq + t * w.speed + wi) * w.amp
                       + Math.cos(x * w.freq * 0.5 - t * w.speed * 0.7) * (w.amp * 0.4);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = w.col;
        ctx.lineWidth = w.width;
        ctx.stroke();

        // Soft glow fill beneath upper/lower waves
        ctx.lineTo(bgWidth, bgHeight);
        ctx.lineTo(0, bgHeight);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, y0 - w.amp, 0, y0 + 180);
        grad.addColorStop(0, wi === 1 ? 'rgba(56,189,248,0.06)' : rgbaFrom(0.07));
        grad.addColorStop(1, 'rgba(2,6,23,0)');
        ctx.fillStyle = grad;
        ctx.fill();
      });

      // Layer 2: Moving Smart-Factory Neural Constellation Network
      const linkDist = 175;
      for (let i = 0; i < bgNodes.length; i++) {
        const nd = bgNodes[i];
        nd.x += nd.vx;
        nd.y += nd.vy;
        if (nd.x < -20) nd.x = bgWidth + 20;
        else if (nd.x > bgWidth + 20) nd.x = -20;
        if (nd.y < -20) nd.y = bgHeight + 20;
        else if (nd.y > bgHeight + 20) nd.y = -20;
      }

      ctx.lineWidth = 1;
      for (let i = 0; i < bgNodes.length; i++) {
        const a = bgNodes[i];
        for (let j = i + 1; j < bgNodes.length; j++) {
          const b = bgNodes[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < linkDist * linkDist) {
            const alpha = (1 - Math.sqrt(d2) / linkDist) * 0.34;
            ctx.strokeStyle = (i + j) % 2 === 0 ? rgbaFrom(alpha) : `rgba(148,163,184,${(alpha * 0.85).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      for (let i = 0; i < bgNodes.length; i++) {
        const nd = bgNodes[i];
        const pulse = 0.65 + 0.35 * Math.sin(t * 2.6 + nd.pulsePhase);
        ctx.beginPath();
        ctx.arc(nd.x, nd.y, nd.r * 2.4, 0, Math.PI * 2);
        ctx.fillStyle = nd.accent ? rgbaFrom(0.16 * pulse) : 'rgba(56,189,248,0.12)';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(nd.x, nd.y, nd.r, 0, Math.PI * 2);
        ctx.fillStyle = nd.accent ? rgbaFrom(0.85 * pulse) : 'rgba(226,232,240,0.72)';
        ctx.fill();
      }

      // Layer 3: Gliding Neon Data Streaks across top, bottom & side lanes
      for (let i = 0; i < bgStreaks.length; i++) {
        const st = bgStreaks[i];
        st.x += st.speed;
        if (st.speed > 0 && st.x - st.len > bgWidth) st.x = -st.len;
        if (st.speed < 0 && st.x + st.len < 0) st.x = bgWidth + st.len;

        const y = bgHeight * st.yRatio;
        const xEnd = st.speed > 0 ? st.x - st.len : st.x + st.len;
        const sg = ctx.createLinearGradient(st.x, y, xEnd, y);
        sg.addColorStop(0, st.accent ? rgbaFrom(st.alpha) : 'rgba(56,189,248,' + st.alpha + ')');
        sg.addColorStop(1, 'rgba(2,6,23,0)');
        ctx.strokeStyle = sg;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(st.x, y);
        ctx.lineTo(xEnd, y);
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(st.x, y, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }

      ctx.restore();
    }

    function getStageLabel(pct) {
      if (pct >= 99.5) return 'อัปเดตสำเร็จ ✓';
      if (pct >= 68) return 'จัดเตรียมตารางและกราฟ...';
      if (pct >= 34) return 'กำลังดึงข้อมูลล่าสุด...';
      return 'เชื่อมต่อ Google Sheet...';
    }

    function stopAnimTimers() {
      if (creepTimer) { clearInterval(creepTimer); creepTimer = null; }
      if (failsafeTimer) { clearTimeout(failsafeTimer); failsafeTimer = null; }
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      if (bgResizeHandler) {
        window.removeEventListener('resize', bgResizeHandler);
        bgResizeHandler = null;
      }
      bgCtx = null;
      bgCanvasEl = null;
    }

    function renderProgressFrame(now) {
      if (!overlayEl || !barEl || !pctEl) {
        rafId = null;
        return;
      }
      drawSplashBgFrame(now);

      const speed = completed ? 0.34 : 0.14;
      const diff = targetPct - displayPct;
      if (Math.abs(diff) < 0.25) {
        displayPct = targetPct;
      } else {
        displayPct += diff * speed;
      }
      const clamped = Math.max(0, Math.min(100, displayPct));
      barEl.style.width = clamped.toFixed(1) + '%';
      pctEl.textContent = Math.round(clamped) + '%';
      if (stageEl && !completed) {
        stageEl.textContent = getStageLabel(clamped);
      }
      if (!completed || clamped < 99.9 || (overlayEl && overlayEl.style.opacity !== '0')) {
        rafId = requestAnimationFrame(renderProgressFrame);
      } else {
        rafId = null;
      }
    }

    function createAndShow() {
      if (!theme || overlayEl || completed) return;
      const existing = document.getElementById('pd-live-sync-splash');
      if (existing) {
        overlayEl = existing;
        return;
      }

      const particles = [
        { left: '7%', size: 4, dur: 5.2, delay: 0.2, op: 0.72 },
        { left: '14%', size: 6, dur: 7.0, delay: 1.4, op: 0.55 },
        { left: '22%', size: 3, dur: 4.6, delay: 0.8, op: 0.75 },
        { left: '31%', size: 5, dur: 6.4, delay: 2.1, op: 0.58 },
        { left: '41%', size: 4, dur: 5.7, delay: 0.5, op: 0.62 },
        { left: '52%', size: 6, dur: 7.8, delay: 1.9, op: 0.50 },
        { left: '63%', size: 3, dur: 5.0, delay: 0.4, op: 0.74 },
        { left: '74%', size: 5, dur: 7.2, delay: 2.5, op: 0.56 },
        { left: '84%', size: 4, dur: 6.0, delay: 1.1, op: 0.68 },
        { left: '92%', size: 5, dur: 4.8, delay: 1.7, op: 0.66 }
      ].map(p => (
        `<span class="pd-sp-particle" style="left:${p.left}; width:${p.size}px; height:${p.size}px; --pd-op:${p.op}; animation-duration:${p.dur}s; animation-delay:-${p.delay}s;"></span>`
      )).join('');

      overlayEl = document.createElement('div');
      overlayEl.id = 'pd-live-sync-splash';
      overlayEl.style.cssText = [
        'position:fixed',
        'inset:0',
        'z-index:999999',
        'overflow:hidden',
        'display:flex',
        'flex-direction:column',
        'align-items:center',
        'justify-content:center',
        'background:radial-gradient(ellipse at 50% 40%, rgba(15,23,42,0.88) 0%, rgba(2,6,23,0.97) 100%)',
        'backdrop-filter:blur(18px)',
        '-webkit-backdrop-filter:blur(18px)',
        'opacity:1',
        'transform:scale(1)',
        'transition:opacity 0.38s cubic-bezier(0.16, 1, 0.3, 1), transform 0.38s cubic-bezier(0.16, 1, 0.3, 1)',
        'font-family:"Prompt",sans-serif',
        'color:#ffffff',
        'pointer-events:all',
        'padding:16px'
      ].join(';');

      overlayEl.innerHTML = `
        <style>
          @keyframes pdLivePop {
            0% { transform: scale(0.9) translateY(14px); opacity: 0; }
            100% { transform: scale(1) translateY(0); opacity: 1; }
          }
          @keyframes pdLiveRingPulse {
            0% { transform: scale(0.92); opacity: 0.78; }
            100% { transform: scale(1.62); opacity: 0; }
          }
          @keyframes pdHaloSpin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
          }
          @keyframes pdOrbFloat1 {
            0%, 100% { transform: translate3d(-6%, -4%, 0) scale(1); }
            50% { transform: translate3d(8%, 7%, 0) scale(1.16); }
          }
          @keyframes pdOrbFloat2 {
            0%, 100% { transform: translate3d(5%, 4%, 0) scale(1.06); }
            50% { transform: translate3d(-9%, -6%, 0) scale(0.94); }
          }
          @keyframes pdOrbFloat3 {
            0%, 100% { transform: translate3d(0%, 5%, 0) scale(0.96); }
            50% { transform: translate3d(-6%, -7%, 0) scale(1.12); }
          }
          @keyframes pdGridDrift {
            0% { background-position: 0px 0px; }
            100% { background-position: 44px 44px; }
          }
          @keyframes pdRadarExpand {
            0% { transform: translate(-50%, -50%) scale(0.32); opacity: 0.62; }
            100% { transform: translate(-50%, -50%) scale(1.35); opacity: 0; }
          }
          @keyframes pdFloatShape {
            0%, 100% { transform: translateY(0px) rotate(0deg); opacity: 0.48; }
            50% { transform: translateY(-20px) rotate(180deg); opacity: 0.85; }
          }
          @keyframes pdEqBar {
            0%, 100% { transform: scaleY(0.35); opacity: 0.45; }
            50% { transform: scaleY(1); opacity: 0.95; }
          }
          @keyframes pdParticleRise {
            0% { transform: translateY(108vh) scale(0.6); opacity: 0; }
            15% { opacity: var(--pd-op, 0.6); }
            85% { opacity: var(--pd-op, 0.6); }
            100% { transform: translateY(-12vh) scale(1.15); opacity: 0; }
          }
          @keyframes pdBarSheen {
            0% { transform: translateX(-120%); }
            100% { transform: translateX(240%); }
          }
          @keyframes pdDotPulse {
            0%, 100% { transform: scale(1); opacity: 1; }
            50% { transform: scale(1.35); opacity: 0.55; }
          }
          .pd-sp-particle {
            position: absolute;
            bottom: 0;
            border-radius: 9999px;
            background: radial-gradient(circle, #ffffff 0%, ${theme.gradFrom} 70%, transparent 100%);
            box-shadow: 0 0 12px ${theme.glow};
            pointer-events: none;
            animation: pdParticleRise linear infinite;
            will-change: transform, opacity;
          }
          .pd-hud-eq {
            width: 3px;
            border-radius: 99px;
            background: ${theme.barGrad};
            transform-origin: bottom;
            animation: pdEqBar 1.1s ease-in-out infinite;
          }
          @media (prefers-reduced-motion: reduce) {
            #pd-live-sync-splash * {
              animation: none !important;
              transition: none !important;
            }
          }
        </style>

        <!-- Fullscreen Dynamic Aurora + Tech Grid + Radar Rings + Canvas Network/Waves + HUD -->
        <div aria-hidden="true" style="position:absolute; inset:0; pointer-events:none; overflow:hidden; z-index:1;">
          <div style="position:absolute; width:50vw; height:50vw; min-width:360px; min-height:360px; top:-14%; left:-10%; border-radius:9999px; background:radial-gradient(circle, ${theme.gradFrom} 0%, transparent 68%); opacity:0.42; filter:blur(75px); animation:pdOrbFloat1 10s ease-in-out infinite; will-change:transform;"></div>
          <div style="position:absolute; width:48vw; height:48vw; min-width:340px; min-height:340px; bottom:-16%; right:-8%; border-radius:9999px; background:radial-gradient(circle, ${theme.gradTo} 0%, transparent 68%); opacity:0.40; filter:blur(80px); animation:pdOrbFloat2 12s ease-in-out infinite; will-change:transform;"></div>
          <div style="position:absolute; width:38vw; height:38vw; min-width:280px; min-height:280px; top:26%; left:54%; border-radius:9999px; background:radial-gradient(circle, rgba(56,189,248,0.5) 0%, transparent 70%); opacity:0.26; filter:blur(78px); animation:pdOrbFloat3 14s ease-in-out infinite; will-change:transform;"></div>

          <div style="position:absolute; inset:-44px; background-image:linear-gradient(to right, rgba(148,163,184,0.13) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.13) 1px, transparent 1px); background-size:44px 44px; -webkit-mask-image:radial-gradient(ellipse at center, rgba(0,0,0,0.92) 25%, transparent 90%); mask-image:radial-gradient(ellipse at center, rgba(0,0,0,0.92) 25%, transparent 90%); animation:pdGridDrift 6s linear infinite; will-change:background-position;"></div>

          <!-- Interactive Canvas: Flowing Waves + Neural Constellation Network + Neon Data Streaks -->
          <canvas id="pd-live-sync-bg-canvas" style="position:absolute; inset:0; width:100%; height:100%; display:block;"></canvas>

          <!-- Expanding Radar Rings Around Card -->
          <div style="position:absolute; left:50%; top:50%; width:76vmin; height:76vmin; border-radius:9999px; border:1.5px solid ${theme.border}; box-shadow:0 0 28px ${theme.glow}; animation:pdRadarExpand 3.4s cubic-bezier(0.16,1,0.3,1) infinite;"></div>
          <div style="position:absolute; left:50%; top:50%; width:76vmin; height:76vmin; border-radius:9999px; border:1px dashed ${theme.border}; animation:pdRadarExpand 3.4s cubic-bezier(0.16,1,0.3,1) infinite 1.7s;"></div>

          <!-- Floating Geometric Tech Accents on Left & Right Outer Flanks -->
          <div style="position:absolute; left:11%; top:24%; width:46px; height:46px; border-radius:12px; border:1.5px solid ${theme.border}; box-shadow:0 0 18px ${theme.glow}; animation:pdFloatShape 6.5s ease-in-out infinite;"></div>
          <div style="position:absolute; left:16%; bottom:22%; width:30px; height:30px; border-radius:9999px; border:1.5px dashed rgba(56,189,248,0.45); animation:pdFloatShape 8s ease-in-out infinite -2s;"></div>
          <div style="position:absolute; right:12%; top:22%; width:38px; height:38px; border-radius:9999px; border:1.5px solid ${theme.border}; box-shadow:0 0 18px ${theme.glow}; animation:pdFloatShape 7.2s ease-in-out infinite -1s;"></div>
          <div style="position:absolute; right:15%; bottom:24%; width:44px; height:44px; border-radius:12px; border:1.5px dashed rgba(56,189,248,0.45); animation:pdFloatShape 9s ease-in-out infinite -3.5s;"></div>

          <!-- Futuristic Corner HUD Brackets + Signal Bars -->
          <div style="position:absolute; top:20px; left:22px; width:28px; height:28px; border-top:2px solid ${theme.border}; border-left:2px solid ${theme.border}; border-radius:6px 0 0 0; opacity:0.85;"></div>
          <div style="position:absolute; top:20px; right:22px; width:28px; height:28px; border-top:2px solid ${theme.border}; border-right:2px solid ${theme.border}; border-radius:0 6px 0 0; opacity:0.85;"></div>
          <div style="position:absolute; bottom:20px; left:22px; width:28px; height:28px; border-bottom:2px solid ${theme.border}; border-left:2px solid ${theme.border}; border-radius:0 0 0 6px; opacity:0.85;"></div>
          <div style="position:absolute; bottom:20px; right:22px; width:28px; height:28px; border-bottom:2px solid ${theme.border}; border-right:2px solid ${theme.border}; border-radius:0 0 6px 0; opacity:0.85;"></div>

          <div style="position:absolute; top:24px; left:60px; display:flex; align-items:flex-end; gap:3px; height:16px; opacity:0.8;">
            <span class="pd-hud-eq" style="height:8px; animation-delay:0s;"></span>
            <span class="pd-hud-eq" style="height:14px; animation-delay:0.2s;"></span>
            <span class="pd-hud-eq" style="height:10px; animation-delay:0.4s;"></span>
            <span class="pd-hud-eq" style="height:16px; animation-delay:0.15s;"></span>
            <span style="font-size:10px; font-weight:700; letter-spacing:1.2px; color:#94a3b8; margin-left:6px; line-height:1;">SMART FACTORY PD</span>
          </div>

          <div style="position:absolute; bottom:24px; right:60px; display:flex; align-items:center; gap:8px; opacity:0.75;">
            <span style="font-size:10px; font-weight:700; letter-spacing:1.2px; color:#94a3b8;">REALTIME STREAM</span>
            <div style="display:flex; align-items:flex-end; gap:3px; height:14px;">
              <span class="pd-hud-eq" style="height:6px; animation-delay:0.1s;"></span>
              <span class="pd-hud-eq" style="height:13px; animation-delay:0.35s;"></span>
              <span class="pd-hud-eq" style="height:9px; animation-delay:0.55s;"></span>
              <span class="pd-hud-eq" style="height:14px; animation-delay:0.25s;"></span>
            </div>
          </div>

          ${particles}
        </div>

        <!-- Glassmorphism Center Card -->
        <div style="position:relative; z-index:3; animation:pdLivePop 0.28s cubic-bezier(0.16, 1, 0.3, 1) forwards; text-align:center; padding:32px 34px 30px 34px; width:420px; max-width:92vw; border-radius:28px; background:linear-gradient(145deg, rgba(15,23,42,0.82), rgba(2,6,23,0.92)); border:1px solid ${theme.border}; box-shadow:0 28px 70px -15px ${theme.glow}, inset 0 1px 0 rgba(255,255,255,0.18); backdrop-filter:blur(20px); -webkit-backdrop-filter:blur(20px);">
          <div style="display:inline-flex; align-items:center; gap:6px; padding:4px 11px; border-radius:9999px; background:rgba(255,255,255,0.07); border:1px solid rgba(255,255,255,0.14); font-size:10.5px; font-weight:700; letter-spacing:0.9px; color:#e2e8f0; margin-bottom:16px;">
            <span style="width:7px; height:7px; border-radius:9999px; background:${theme.gradFrom}; box-shadow:0 0 8px ${theme.gradFrom}; animation:pdDotPulse 1.2s ease-in-out infinite;"></span>
            <span>LIVE SYNC</span>
          </div>

          <div style="position:relative; width:82px; height:82px; margin:0 auto 18px auto; display:flex; align-items:center; justify-content:center;">
            <div style="position:absolute; inset:-4px; border-radius:9999px; border:1.5px dashed ${theme.border}; animation:pdHaloSpin 12s linear infinite;"></div>
            <div style="position:absolute; inset:4px; border-radius:22px; background:linear-gradient(135deg,${theme.gradFrom},${theme.gradTo}); animation:pdLiveRingPulse 1.35s cubic-bezier(0,0,0.2,1) infinite;"></div>
            <div style="position:relative; width:70px; height:70px; border-radius:22px; background:linear-gradient(135deg,${theme.gradFrom},${theme.gradTo}); display:flex; align-items:center; justify-content:center; color:#ffffff; box-shadow:0 12px 28px ${theme.glow}, inset 0 1px 0 rgba(255,255,255,0.35);">
              <svg width="32" height="32" viewBox="0 0 24 24" aria-hidden="true">${theme.svg}</svg>
            </div>
          </div>

          <div style="font-size:20px; font-weight:800; letter-spacing:0.3px; background:${theme.titleGrad}; -webkit-background-clip:text; -webkit-text-fill-color:transparent;">
            ${theme.title}
          </div>
          <div id="pd-live-sync-subtitle" style="font-size:12.5px; color:#cbd5e1; margin-top:6px; font-weight:500;">
            ${theme.subtitle}
          </div>

          <!-- Modern Progress Header + Live % Readout -->
          <div style="margin-top:22px;">
            <div style="display:flex; align-items:baseline; justify-content:space-between; gap:10px; margin-bottom:8px;">
              <span id="pd-live-sync-stage" style="font-size:12px; font-weight:600; color:#94a3b8; text-align:left;">เชื่อมต่อ Google Sheet...</span>
              <span id="pd-live-sync-pct" style="font-size:22px; font-weight:800; font-variant-numeric:tabular-nums; letter-spacing:-0.4px; background:${theme.titleGrad}; -webkit-background-clip:text; -webkit-text-fill-color:transparent; filter:drop-shadow(0 0 10px ${theme.glow});">0%</span>
            </div>

            <!-- Glowing Progress Track -->
            <div style="position:relative; width:100%; height:12px; background:rgba(255,255,255,0.09); border:1px solid rgba(255,255,255,0.14); border-radius:9999px; overflow:hidden; box-shadow:inset 0 2px 5px rgba(0,0,0,0.45);">
              <div id="pd-live-sync-bar" style="position:relative; width:0%; height:100%; background:${theme.barGrad}; border-radius:9999px; box-shadow:0 0 18px ${theme.glow}; overflow:hidden;">
                <div style="position:absolute; inset:0; width:45%; background:linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.55) 50%, transparent 100%); animation:pdBarSheen 1.35s ease-in-out infinite;"></div>
                <div style="position:absolute; right:0; top:0; bottom:0; width:8px; border-radius:9999px; background:#ffffff; opacity:0.85; filter:blur(2px);"></div>
              </div>
            </div>
          </div>
        </div>
      `;

      const host = document.body || document.documentElement;
      host.appendChild(overlayEl);
      bgCanvasEl = document.getElementById('pd-live-sync-bg-canvas');
      barEl = document.getElementById('pd-live-sync-bar');
      pctEl = document.getElementById('pd-live-sync-pct');
      stageEl = document.getElementById('pd-live-sync-stage');
      subEl = document.getElementById('pd-live-sync-subtitle');

      try {
        initSplashBgCanvas();
        drawSplashBgFrame(performance.now());
      } catch (e) {}

      rafId = requestAnimationFrame(renderProgressFrame);

      creepTimer = setInterval(() => {
        if (completed) {
          clearInterval(creepTimer);
          creepTimer = null;
          return;
        }
        targetPct = Math.min(92, targetPct + Math.max(1.2, (92 - targetPct) * 0.14));
      }, 180);

      failsafeTimer = setTimeout(() => {
        complete('พร้อมแสดงข้อมูลแล้ว');
      }, 14000);
    }

    function setStatus(text) {
      if (subEl && text) subEl.textContent = String(text);
    }

    function setProgress(pct, stageText) {
      if (completed) return;
      const num = Number(pct);
      if (Number.isFinite(num)) {
        targetPct = Math.max(targetPct, Math.min(99, num));
      }
      if (stageEl && stageText) stageEl.textContent = String(stageText);
    }

    function complete(doneText) {
      if (completed) return;
      completed = true;
      if (creepTimer) { clearInterval(creepTimer); creepTimer = null; }
      if (failsafeTimer) { clearTimeout(failsafeTimer); failsafeTimer = null; }

      if (!overlayEl) return;
      targetPct = 100;
      if (!rafId) rafId = requestAnimationFrame(renderProgressFrame);
      if (stageEl) {
        stageEl.style.color = '#86efac';
        stageEl.textContent = 'พร้อมใช้งาน ✓';
      }
      if (subEl) {
        subEl.style.color = '#86efac';
        subEl.textContent = doneText || 'อัปเดตข้อมูลล่าสุดเรียบร้อยแล้ว';
      }

      setTimeout(() => {
        if (barEl) barEl.style.width = '100%';
        if (pctEl) pctEl.textContent = '100%';
        if (!overlayEl) return;
        overlayEl.style.pointerEvents = 'none';
        overlayEl.style.opacity = '0';
        overlayEl.style.transform = 'scale(1.02)';
        try {
          window.dispatchEvent(new CustomEvent('pd:liveSyncComplete'));
        } catch (e) {}
        setTimeout(() => {
          stopAnimTimers();
          if (overlayEl && overlayEl.parentNode) {
            overlayEl.parentNode.removeChild(overlayEl);
          }
          overlayEl = null;
        }, 400);
      }, 340);
    }

    if (theme) {
      if (document.body || document.documentElement) {
        createAndShow();
      } else {
        document.addEventListener('DOMContentLoaded', createAndShow, { once: true });
      }
      // ย้ายเข้ามาไว้ท้าย body หลัง parse HTML เสร็จ เพื่ออยู่เหนือทุก Modal/Sticky header
      document.addEventListener('DOMContentLoaded', () => {
        if (!completed && overlayEl && document.body && overlayEl.parentNode !== document.body) {
          document.body.appendChild(overlayEl);
        }
      }, { once: true });
    }

    window.LiveSyncSplash = { setStatus, setProgress, complete };
  })();

  // โหลด Dashboard V55 Motion Engine ให้ทุกหน้าอัตโนมัติ (กราฟวิ่ง + การ์ดขยับ + ตัวเลขวิ่งขึ้น)
  (function injectDashboardMotion() {
    if (document.getElementById('pd-v55-motion-script')) return;
    const s = document.createElement('script');
    s.id = 'pd-v55-motion-script';
    s.src = 'assets/js/dashboard_motion.js';
    s.defer = true;
    (document.head || document.documentElement).appendChild(s);
  })();

  // ==========================================================
  // ป๊อปอัพแจ้งเตือนสถานะกลางทุกหน้า (ActionToast) + แจ้งเตือนเมื่อบันทึกไฟล์อัตโนมัติ
  // ==========================================================
  (function initGlobalActionToast() {
    const STYLE_ID = 'pd-action-toast-style';
    const CONTAINER_ID = 'pd-action-toast-container';
    const activeToasts = [];
    let lastDedupKey = '';
    let lastDedupTs = 0;

    function escToastHtml(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    function ensureToastHost() {
      if (!document.getElementById(STYLE_ID) && document.head) {
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = `
          @keyframes pdToastIn {
            0% { opacity: 0; transform: translateX(28px) scale(0.95); }
            100% { opacity: 1; transform: translateX(0) scale(1); }
          }
          @keyframes pdToastShrink {
            0% { transform: scaleX(1); }
            100% { transform: scaleX(0); }
          }
          #${CONTAINER_ID} .pd-toast-card {
            animation: pdToastIn 0.28s cubic-bezier(0.16, 1, 0.3, 1) forwards;
            transition: opacity 0.24s ease, transform 0.24s ease;
          }
          #${CONTAINER_ID} .pd-toast-card.pd-toast-leaving {
            opacity: 0 !important;
            transform: translateX(24px) scale(0.95) !important;
          }
        `;
        document.head.appendChild(st);
      }

      let container = document.getElementById(CONTAINER_ID);
      if (!container) {
        const host = document.body || document.documentElement;
        if (!host) return null;
        container = document.createElement('div');
        container.id = CONTAINER_ID;
        container.style.cssText = [
          'position:fixed',
          'top:74px',
          'right:18px',
          'z-index:1000001',
          'max-width:390px',
          'width:calc(100vw - 32px)',
          'pointer-events:none',
          'display:flex',
          'flex-direction:column',
          'gap:10px',
          'font-family:"Prompt",sans-serif'
        ].join(';');
        host.appendChild(container);
      }
      return container;
    }

    const TYPE_CFG = {
      success: {
        accent: '#10b981',
        softBg: '#ecfdf5',
        border: '#a7f3d0',
        titleColor: '#065f46',
        svg: '<circle cx="12" cy="12" r="10" fill="#10b981"/><path d="M8.2 12.4l2.5 2.5 5.2-5.4" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
      },
      info: {
        accent: '#3b82f6',
        softBg: '#eff6ff',
        border: '#bfdbfe',
        titleColor: '#1e3a8a',
        svg: '<circle cx="12" cy="12" r="10" fill="#3b82f6"/><path d="M12 10.5v5.5M12 7.5h.01" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" fill="none"/>'
      },
      warning: {
        accent: '#f59e0b',
        softBg: '#fffbeb',
        border: '#fde68a',
        titleColor: '#92400e',
        svg: '<circle cx="12" cy="12" r="10" fill="#f59e0b"/><path d="M12 7.5v5.5M12 16.2h.01" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" fill="none"/>'
      },
      error: {
        accent: '#f43f5e',
        softBg: '#fff1f2',
        border: '#fecdd3',
        titleColor: '#9f1239',
        svg: '<circle cx="12" cy="12" r="10" fill="#f43f5e"/><path d="M9 9l6 6M15 9l-6 6" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" fill="none"/>'
      }
    };

    function dismissToast(el) {
      if (!el || el.dataset.closing === '1') return;
      el.dataset.closing = '1';
      el.classList.add('pd-toast-leaving');
      const idx = activeToasts.indexOf(el);
      if (idx !== -1) activeToasts.splice(idx, 1);
      setTimeout(() => {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 260);
    }

    function show(title, detail = '', type = 'success', durationMs) {
      const container = ensureToastHost();
      if (!container) return null;

      const t = TYPE_CFG[type] ? type : (type === 'danger' ? 'error' : 'info');
      const cfg = TYPE_CFG[t];
      const titleStr = String(title || '').trim();
      const detailStr = String(detail || '').trim();
      if (!titleStr) return null;

      const dedupKey = `${t}|${titleStr}|${detailStr}`;
      const now = Date.now();
      if (dedupKey === lastDedupKey && (now - lastDedupTs) < 600) {
        return null;
      }
      lastDedupKey = dedupKey;
      lastDedupTs = now;

      while (activeToasts.length >= 4) {
        dismissToast(activeToasts[0]);
      }

      const ttl = Number(durationMs) > 0 ? Number(durationMs) : (t === 'error' ? 4600 : 3400);

      const card = document.createElement('div');
      card.className = 'pd-toast-card';
      card.style.cssText = [
        'position:relative',
        'overflow:hidden',
        'pointer-events:auto',
        'background:rgba(255,255,255,0.97)',
        'backdrop-filter:blur(10px)',
        `-webkit-backdrop-filter:blur(10px)`,
        `border:1px solid ${cfg.border}`,
        `border-left:5px solid ${cfg.accent}`,
        'border-radius:16px',
        'box-shadow:0 16px 36px -10px rgba(15,23,42,0.22), 0 4px 12px -4px rgba(15,23,42,0.08)',
        'padding:12px 34px 13px 13px',
        'display:flex',
        'align-items:flex-start',
        'gap:10px',
        'color:#0f172a'
      ].join(';');

      card.innerHTML = `
        <div style="width:28px; height:28px; border-radius:999px; background:${cfg.softBg}; display:flex; align-items:center; justify-content:center; flex-shrink:0; margin-top:1px;">
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">${cfg.svg}</svg>
        </div>
        <div style="flex:1; min-width:0;">
          <div style="font-size:13.5px; font-weight:800; line-height:1.35; color:${cfg.titleColor}; word-break:break-word;">
            ${escToastHtml(titleStr)}
          </div>
          ${detailStr ? `<div style="font-size:11.5px; font-weight:600; color:#475569; margin-top:2px; line-height:1.35; word-break:break-word;">${escToastHtml(detailStr)}</div>` : ''}
        </div>
        <button type="button" aria-label="ปิดการแจ้งเตือน" style="position:absolute; top:8px; right:8px; width:22px; height:22px; border:none; background:transparent; color:#94a3b8; font-size:16px; line-height:1; cursor:pointer; border-radius:6px; display:flex; align-items:center; justify-content:center;">&times;</button>
        <div style="position:absolute; left:0; right:0; bottom:0; height:3px; background:rgba(148,163,184,0.18);">
          <div style="height:100%; width:100%; transform-origin:left center; background:${cfg.accent}; animation:pdToastShrink ${ttl}ms linear forwards;"></div>
        </div>
      `;

      const closeBtn = card.querySelector('button');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => dismissToast(card));
      }

      container.appendChild(card);
      activeToasts.push(card);

      setTimeout(() => dismissToast(card), ttl);
      return card;
    }

    // แจ้งเตือนอัตโนมัติเมื่อหน้าใดๆ สั่งดาวน์โหลดไฟล์/รูปภาพ (PNG / XLSX / JSON)
    if (typeof HTMLAnchorElement !== 'undefined' && !HTMLAnchorElement.prototype.__pdToastHooked) {
      const origAnchorClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.__pdToastHooked = true;
      HTMLAnchorElement.prototype.click = function () {
        const dlName = (this.getAttribute('download') || this.download || '').trim();
        if (dlName) {
          setTimeout(() => {
            show('ดาวน์โหลด / บันทึกไฟล์สำเร็จ', dlName, 'success');
          }, 80);
        }
        return origAnchorClick.apply(this, arguments);
      };
    }

    window.ActionToast = {
      show,
      success: (title, detail = '', ms) => show(title, detail, 'success', ms),
      info:    (title, detail = '', ms) => show(title, detail, 'info', ms),
      warning: (title, detail = '', ms) => show(title, detail, 'warning', ms),
      error:   (title, detail = '', ms) => show(title, detail, 'error', ms)
    };
    window.showStatusToast = (title, detail = '', type = 'success') => show(title, detail, type);
  })();

  // ==========================================================
  // เอฟเฟกต์สวยงามตอนกดเข้าหน้า "ระเบียนพนักงานผลิต" และตอนสลับหน้าในหมวดพนักงาน
  // ==========================================================
  window.openEmployeePageWithEffect = function (event, targetUrl) {
    if (event && (event.ctrlKey || event.metaKey || event.shiftKey || event.button === 1)) {
      return true;
    }
    if (event) event.preventDefault();
    const url = targetUrl || 'employees.html';

    let overlay = document.getElementById('emp-portal-transition-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'emp-portal-transition-overlay';
      overlay.style.cssText = [
        'position:fixed',
        'inset:0',
        'z-index:99999',
        'display:flex',
        'flex-direction:column',
        'align-items:center',
        'justify-content:center',
        'background:radial-gradient(circle at center, rgba(15,23,42,0.88) 0%, rgba(2,6,23,0.97) 100%)',
        'backdrop-filter:blur(10px)',
        'opacity:0',
        'transition:opacity 0.28s cubic-bezier(0.16, 1, 0.3, 1)',
        'font-family:"Prompt",sans-serif',
        'color:#ffffff',
        'pointer-events:all'
      ].join(';');

      overlay.innerHTML = `
        <style>
          @keyframes empPortalPop {
            0% { transform: scale(0.75) translateY(16px); opacity: 0; }
            60% { transform: scale(1.04) translateY(-2px); opacity: 1; }
            100% { transform: scale(1) translateY(0); opacity: 1; }
          }
          @keyframes empRingPulse {
            0% { transform: scale(0.9); opacity: 0.85; }
            100% { transform: scale(1.55); opacity: 0; }
          }
          @keyframes empBarSlide {
            0% { width: 15%; }
            100% { width: 100%; }
          }
        </style>
        <div style="animation: empPortalPop 0.38s cubic-bezier(0.16, 1, 0.3, 1) forwards; text-align:center; padding: 28px 36px; border-radius: 28px; background: linear-gradient(145deg, rgba(30,41,59,0.9), rgba(15,23,42,0.95)); border: 1px solid rgba(251,146,60,0.4); box-shadow: 0 25px 60px -15px rgba(249,115,22,0.35);">
          <div style="position:relative; width:76px; height:76px; margin:0 auto 16px auto; display:flex; align-items:center; justify-content:center;">
            <div style="position:absolute; inset:0; border-radius:22px; background:linear-gradient(135deg,#f97316,#f59e0b); animation: empRingPulse 1s cubic-bezier(0,0,0.2,1) infinite;"></div>
            <div style="position:relative; width:72px; height:72px; border-radius:22px; background:linear-gradient(135deg,#f97316,#d97706); display:flex; align-items:center; justify-content:center; font-size:30px; color:#fff; box-shadow:0 10px 25px rgba(249,115,22,0.5);">
              <i class="fa-solid fa-id-card-clip"></i>
            </div>
          </div>
          <div style="font-size:18px; font-weight:900; letter-spacing:0.3px; background:linear-gradient(90deg,#fff,#fed7aa); -webkit-background-clip:text; -webkit-text-fill-color:transparent;">
            ระเบียนพนักงานฝ่ายผลิต (PD)
          </div>
          <div style="font-size:12px; color:#cbd5e1; margin-top:4px; font-weight:500;">
            กำลังเข้าสู่ระบบทะเบียนประวัติและข้อมูลพนักงาน...
          </div>
          <div style="width:200px; height:5px; background:rgba(255,255,255,0.12); border-radius:99px; margin:16px auto 0 auto; overflow:hidden;">
            <div style="height:100%; background:linear-gradient(90deg,#f97316,#fbbf24); border-radius:99px; animation: empBarSlide 0.36s ease-out forwards;"></div>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);
    }

    requestAnimationFrame(() => {
      overlay.style.opacity = '1';
    });

    setTimeout(() => {
      window.location.href = url;
    }, 340);
    return false;
  };

  // เพิ่มเอฟเฟกต์เปิดตัวนุ่มนวล (Smooth Staggered Entrance) เมื่อเข้ามาที่หน้ากลุ่มระเบียนพนักงาน
  document.addEventListener('DOMContentLoaded', () => {
    const pageName = (window.location.pathname.split('/').pop() || '').toLowerCase();
    const empPages = ['employees.html', 'dashboard.html', 'chart.html', 'attendance.html', 'ot.html', 'kpi.html', 'users.html'];
    if (empPages.includes(pageName)) {
      const styleEl = document.createElement('style');
      styleEl.textContent = `
        @keyframes pdPageReveal {
          0% { opacity: 0; transform: translateY(18px) scale(0.985); filter: blur(4px); }
          100% { opacity: 1; transform: translateY(0) scale(1); filter: blur(0); }
        }
        main {
          animation: pdPageReveal 0.48s cubic-bezier(0.16, 1, 0.3, 1) both;
        }
        main > * {
          animation: pdPageReveal 0.55s cubic-bezier(0.16, 1, 0.3, 1) both;
        }
        main > *:nth-child(1) { animation-delay: 0.05s; }
        main > *:nth-child(2) { animation-delay: 0.11s; }
        main > *:nth-child(3) { animation-delay: 0.17s; }
        main > *:nth-child(4) { animation-delay: 0.22s; }
      `;
      document.head.appendChild(styleEl);
    }
  });

  window.fetch = async function (input, init) {
    const urlStr = typeof input === 'string' ? input : (input?.url || '');
    const matched = matchPhpRoute(urlStr);

    if (!matched) {
      return origFetch(input, init);
    }

    // สำหรับ api.php ให้ใช้ Fast Client/Snapshot Engine เสมอเพื่อให้เปลี่ยนตัวกรองแสดงผลทันที (< 5ms)
    if (isStaticHost || matched.handler === handleApiPhp) {
      return matched.handler(matched.urlObj, init);
    }

    // ถ้าอยู่บนเซิร์ฟเวอร์อื่น ลองเรียก PHP ก่อน หากไม่สำเร็จหรือคืนค่าเป็นโค้ด <?php ให้สลับมาใช้ Static Engine อัตโนมัติ
    try {
      const res = await origFetch(input, init);
      if (!res.ok) {
        return matched.handler(matched.urlObj, init);
      }
      const cloned = res.clone();
      const txt = await cloned.text();
      if (txt.trim().startsWith('<?php') || txt.trim().startsWith('<html') || txt.trim().startsWith('<!DOCTYPE')) {
        return matched.handler(matched.urlObj, init);
      }
      return res;
    } catch (e) {
      return matched.handler(matched.urlObj, init);
    }
  };

  // ==========================================================
  // Universal Ultra-HD LINE-Ready Image Capture Engine (คมชัดสูงสุด + ส่ง LINE เป็นรูปปกติ <= 7600px / <= 8.8 MB ทุกหน้า)
  // ==========================================================
  if (typeof window.computeUltraHdScale !== 'function') {
    window.computeUltraHdScale = function (width, height, preferredScale = 5.0) {
      const w = Math.max(100, Number(width) || 100);
      const h = Math.max(100, Number(height) || 100);
      const maxSide = 7600;
      const maxArea = 42000000;
      const limitBySide = Math.min(maxSide / w, maxSide / h);
      const limitByArea = Math.sqrt(maxArea / (w * h));
      const safeMax = Math.min(Number(preferredScale) || 5.0, limitBySide, limitByArea);
      return Math.max(1.0, Math.floor(safeMax * 100) / 100);
    };
  }

  if (typeof window.downloadCanvasAsPngBlob !== 'function') {
    window.downloadCanvasAsPngBlob = async function (canvas, filename) {
      if (!canvas) {
        throw new Error('Missing canvas');
      }

      const MAX_LINE_SIDE = 7600;
      const TARGET_MAX_BYTES = Math.round(8.8 * 1024 * 1024);
      const HARD_MAX_BYTES = Math.round(9.5 * 1024 * 1024);

      const resizeCanvasSmooth = (srcCanvas, targetW, targetH) => {
        const dst = document.createElement('canvas');
        dst.width = Math.max(1, Math.round(targetW));
        dst.height = Math.max(1, Math.round(targetH));
        const ctx = dst.getContext('2d');
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(srcCanvas, 0, 0, dst.width, dst.height);
        }
        return dst;
      };

      const canvasToBlobAsync = (c, mime, quality) => new Promise((resolve) => {
        if (typeof c.toBlob !== 'function') {
          resolve(null);
          return;
        }
        try {
          c.toBlob((b) => resolve(b), mime, quality);
        } catch (e) {
          resolve(null);
        }
      });

      const triggerDownloadHref = (href, finalFilename, outCanvas, sizeBytes) => {
        const link = document.createElement('a');
        link.download = finalFilename;
        link.href = href;
        document.body.appendChild(link);
        link.click();
        link.remove();
        return {
          width: outCanvas.width,
          height: outCanvas.height,
          sizeBytes,
          sizeMB: (sizeBytes / (1024 * 1024)).toFixed(2),
          filename: finalFilename
        };
      };

      let workCanvas = canvas;
      if (workCanvas.width > MAX_LINE_SIDE || workCanvas.height > MAX_LINE_SIDE) {
        const fitRatio = Math.min(MAX_LINE_SIDE / workCanvas.width, MAX_LINE_SIDE / workCanvas.height);
        workCanvas = resizeCanvasSmooth(workCanvas, workCanvas.width * fitRatio, workCanvas.height * fitRatio);
      }

      let finalFilename = String(filename || `capture_${Date.now()}.png`);
      let blob = await canvasToBlobAsync(workCanvas, 'image/png', 1.0);

      for (let pass = 0; pass < 4 && blob && blob.size > TARGET_MAX_BYTES; pass++) {
        const targetRatio = Math.min(0.86, Math.max(0.62, Math.sqrt((8.0 * 1024 * 1024) / blob.size)));
        workCanvas = resizeCanvasSmooth(workCanvas, workCanvas.width * targetRatio, workCanvas.height * targetRatio);
        blob = await canvasToBlobAsync(workCanvas, 'image/png', 1.0);
      }

      if (blob && blob.size > HARD_MAX_BYTES) {
        const jpgBlob = await canvasToBlobAsync(workCanvas, 'image/jpeg', 0.95);
        if (jpgBlob && jpgBlob.size > 0) {
          blob = jpgBlob;
          finalFilename = finalFilename.replace(/\.png$/i, '.jpg');
          if (!/\.jpe?g$/i.test(finalFilename)) finalFilename += '.jpg';
        }
      }

      if (blob && blob.size > 0) {
        const url = URL.createObjectURL(blob);
        const info = triggerDownloadHref(url, finalFilename, workCanvas, blob.size);
        setTimeout(() => URL.revokeObjectURL(url), 15000);
        return info;
      }

      const dataUrl = workCanvas.toDataURL('image/png', 1.0);
      const approxBytes = Math.round((dataUrl.length * 3) / 4);
      return triggerDownloadHref(dataUrl, finalFilename, workCanvas, approxBytes);
    };
  }

  let msLoadPromise = null;
  window.ensureModernScreenshotLoaded = function () {
    if (window.modernScreenshot && typeof window.modernScreenshot.domToCanvas === 'function') {
      return Promise.resolve(window.modernScreenshot);
    }
    if (msLoadPromise) return msLoadPromise;
    msLoadPromise = new Promise((resolve, reject) => {
      const loadScript = (src, onFail) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => {
          if (window.modernScreenshot && typeof window.modernScreenshot.domToCanvas === 'function') {
            resolve(window.modernScreenshot);
          } else {
            onFail(new Error('modernScreenshot loaded but domToCanvas missing'));
          }
        };
        s.onerror = () => onFail(new Error('Failed to load ' + src));
        document.head.appendChild(s);
      };
      loadScript('assets/js/modern-screenshot.min.js', () => {
        loadScript('https://cdn.jsdelivr.net/npm/modern-screenshot@4.6.0/dist/index.js', (err) => {
          msLoadPromise = null;
          reject(err);
        });
      });
    });
    return msLoadPromise;
  };

  let legacyHtml2CanvasFn = (typeof window.html2canvas === 'function' && !window.html2canvas.__pdNativeWrapper)
    ? window.html2canvas
    : null;
  let h2cLoadPromise = null;

  function loadLegacyHtml2CanvasOnly() {
    if (typeof legacyHtml2CanvasFn === 'function') {
      return Promise.resolve(legacyHtml2CanvasFn);
    }
    if (h2cLoadPromise) return h2cLoadPromise;
    h2cLoadPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
      s.onload = () => {
        if (typeof legacyHtml2CanvasFn === 'function') resolve(legacyHtml2CanvasFn);
        else reject(new Error('html2canvas loaded but undefined'));
      };
      s.onerror = () => {
        h2cLoadPromise = null;
        reject(new Error('ไม่สามารถโหลด html2canvas ได้'));
      };
      document.head.appendChild(s);
    });
    return h2cLoadPromise;
  }

  function createHtml2CanvasWrapper() {
    const wrapper = async function pdNativeHtml2Canvas(target, opts = {}) {
      if (opts && opts.__forceLegacyH2c) {
        const legacy = await loadLegacyHtml2CanvasOnly();
        return legacy(target, opts);
      }
      return window.renderDomToCanvas(target, opts, legacyHtml2CanvasFn);
    };
    wrapper.__pdNativeWrapper = true;
    return wrapper;
  }

  (function installNativeHtml2CanvasUpgrade() {
    try {
      const desc = Object.getOwnPropertyDescriptor(window, 'html2canvas');
      if (desc && desc.configurable === false) return;
      const wrapper = createHtml2CanvasWrapper();
      Object.defineProperty(window, 'html2canvas', {
        configurable: true,
        enumerable: true,
        get() {
          return wrapper;
        },
        set(fn) {
          if (typeof fn === 'function' && !fn.__pdNativeWrapper) {
            legacyHtml2CanvasFn = fn;
          }
        }
      });
    } catch (e) {}
  })();

  window.ensureHtml2CanvasLoaded = async function () {
    try {
      await window.ensureModernScreenshotLoaded();
      return window.html2canvas;
    } catch (e) {
      return loadLegacyHtml2CanvasOnly();
    }
  };

  function buildClonedNodeDocAdapter(clonedNode) {
    const rewriteSelector = (sel) => {
      if (!sel || !clonedNode || !clonedNode.id) return sel;
      const idPrefix = '#' + clonedNode.id;
      return String(sel)
        .split(',')
        .map(part => {
          const p = part.trim();
          if (p === idPrefix) return ':scope';
          if (p.startsWith(idPrefix + ' ')) return p.slice(idPrefix.length).trim();
          if (p.startsWith(idPrefix + '>')) return ':scope ' + p.slice(idPrefix.length);
          return p;
        })
        .join(', ');
    };
    return {
      head: clonedNode,
      body: clonedNode,
      documentElement: clonedNode,
      createElement: (tag) => document.createElement(tag),
      getElementById: (id) => {
        if (!id || !clonedNode) return null;
        if (clonedNode.id === id) return clonedNode;
        try { return clonedNode.querySelector('#' + CSS.escape(id)); } catch (e) { return null; }
      },
      querySelector: (sel) => {
        try { return clonedNode.querySelector(rewriteSelector(sel)); } catch (e) { return null; }
      },
      querySelectorAll: (sel) => {
        try { return Array.from(clonedNode.querySelectorAll(rewriteSelector(sel))); } catch (e) { return []; }
      }
    };
  }

  const embeddedFontCssCache = new Map();
  const embeddedFontDataCache = new Map();

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(new Error('FileReader error'));
      reader.readAsDataURL(blob);
    });
  }

  async function fetchFontAsDataUrl(fontUrl) {
    if (embeddedFontDataCache.has(fontUrl)) {
      return embeddedFontDataCache.get(fontUrl);
    }
    const p = (async () => {
      try {
        const resp = await fetch(fontUrl, { mode: 'cors', credentials: 'omit' });
        if (!resp.ok) return '';
        const blob = await resp.blob();
        let dataUrl = await blobToDataUrl(blob);
        if (!dataUrl) return '';
        // Ensure explicit font MIME type (CDNs like cdnjs serve .woff2 as application/octet-stream)
        let fontMime = '';
        if (/\.woff2(?:\?|#|$)/i.test(fontUrl)) fontMime = 'font/woff2';
        else if (/\.woff(?:\?|#|$)/i.test(fontUrl)) fontMime = 'font/woff';
        else if (/\.ttf(?:\?|#|$)/i.test(fontUrl)) fontMime = 'font/ttf';
        else if (/\.otf(?:\?|#|$)/i.test(fontUrl)) fontMime = 'font/otf';
        if (fontMime) {
          dataUrl = dataUrl.replace(/^data:[^,]*;base64,/i, `data:${fontMime};base64,`);
        }
        return dataUrl;
      } catch (e) {
        return '';
      }
    })();
    embeddedFontDataCache.set(fontUrl, p);
    return p;
  }

  async function buildEmbeddedFontFaceCssForUrl(sheetUrl) {
    if (!sheetUrl) return '';
    if (embeddedFontCssCache.has(sheetUrl)) {
      return embeddedFontCssCache.get(sheetUrl);
    }
    const p = (async () => {
      try {
        const resp = await fetch(sheetUrl, { mode: 'cors', credentials: 'omit' });
        if (!resp.ok) return '';
        const cssText = await resp.text();
        const blocks = cssText.match(/@font-face\s*\{[^}]*\}/gi) || [];
        if (!blocks.length) return '';

        const isFontAwesome = /font-awesome|fontawesome/i.test(sheetUrl);
        const outBlocks = await Promise.all(blocks.map(async (blk) => {
          // Prefer WOFF2 when multiple formats are listed so we don't download bulky .ttf fallbacks
          let cleanBlk = blk;
          if (isFontAwesome) {
            const woff2Match = blk.match(/url\((['"]?)([^)'"]+\.woff2(?:\?[^)'"]*)?)\1\)/i);
            if (woff2Match) {
              const absUrl = new URL(woff2Match[2], sheetUrl).href;
              const dataUri = await fetchFontAsDataUrl(absUrl);
              if (dataUri) {
                cleanBlk = blk.replace(/src\s*:[^;}]+(?:;|\s*(?=\}))/i, `src: url("${dataUri}") format("woff2");`);
                return cleanBlk;
              }
            }
          }

          const urlMatches = [...cleanBlk.matchAll(/url\((['"]?)([^)'"]+)\1\)/gi)];
          let replaced = cleanBlk;
          for (const m of urlMatches) {
            const rawUrl = (m[2] || '').trim();
            if (!rawUrl || rawUrl.startsWith('data:')) continue;
            let absUrl = '';
            try { absUrl = new URL(rawUrl, sheetUrl).href; } catch (e) { continue; }
            const dataUri = await fetchFontAsDataUrl(absUrl);
            if (dataUri) {
              replaced = replaced.replace(m[0], `url("${dataUri}")`);
            }
          }
          return replaced;
        }));

        return outBlocks.join('\n');
      } catch (e) {
        return '';
      }
    })();
    embeddedFontCssCache.set(sheetUrl, p);
    return p;
  }

  async function collectDocumentEmbeddedFontCss() {
    const urls = new Set();
    try {
      document.querySelectorAll('link[rel="stylesheet"][href]').forEach((lnk) => {
        const href = lnk.href || '';
        if (!href) return;
        if (/fonts\.googleapis\.com|font-awesome|fontawesome/i.test(href)) {
          urls.add(href);
        } else {
          try {
            const sheet = lnk.sheet;
            if (sheet) void sheet.cssRules.length;
          } catch (e) {
            urls.add(href);
          }
        }
      });
    } catch (e) {}

    if (!urls.size) return '';
    const chunks = await Promise.all(Array.from(urls).map(u => buildEmbeddedFontFaceCssForUrl(u)));
    return chunks.filter(Boolean).join('\n');
  }

  window.renderDomToCanvas = async function (target, opts = {}, legacyFn = null) {
    if (!target) {
      throw new Error('ไม่พบองค์ประกอบสำหรับบันทึกภาพ');
    }
    if (document.fonts && document.fonts.ready) {
      try { await document.fonts.ready; } catch (e) {}
    }

    const w = opts.width || target.scrollWidth || target.offsetWidth || 1200;
    const h = opts.height || target.scrollHeight || target.offsetHeight || 600;
    const reqScale = (typeof opts.scale === 'number' && isFinite(opts.scale) && opts.scale > 0)
      ? opts.scale
      : 3.5;
    const msScale = typeof window.computeUltraHdScale === 'function'
      ? window.computeUltraHdScale(w, h, Math.min(reqScale, 3.5))
      : Math.min(reqScale, 3.5);

    // Strip html2canvas-specific baseline-shift workaround class during Browser-Native capture
    const strippedH2cNodes = [];
    const checkAndStripH2c = (el) => {
      if (el && el.classList && el.classList.contains('h2c-capturing')) {
        el.classList.remove('h2c-capturing');
        strippedH2cNodes.push(el);
      }
    };
    let ancestor = target;
    while (ancestor && ancestor.nodeType === 1) {
      checkAndStripH2c(ancestor);
      ancestor = ancestor.parentElement;
    }
    if (target.querySelectorAll) {
      target.querySelectorAll('.h2c-capturing').forEach(checkAndStripH2c);
    }

    const restoreH2cClasses = () => {
      while (strippedH2cNodes.length > 0) {
        const el = strippedH2cNodes.pop();
        try { el.classList.add('h2c-capturing'); } catch (e) {}
      }
    };

    try {
      const [ms, embeddedFontCss] = await Promise.all([
        window.ensureModernScreenshotLoaded(),
        collectDocumentEmbeddedFontCss()
      ]);
      const origControls = target.querySelectorAll ? Array.from(target.querySelectorAll('input, textarea, select')) : [];
      const bg = opts.backgroundColor === null
        ? null
        : (opts.backgroundColor !== undefined ? opts.backgroundColor : '#ffffff');

      const canvas = await ms.domToCanvas(target, {
        scale: msScale,
        backgroundColor: bg,
        width: opts.width || undefined,
        height: opts.height || undefined,
        features: { removeControlCharacter: false },
        fetch: { requestInit: { mode: 'cors', credentials: 'omit' } },
        font: embeddedFontCss ? { cssText: embeddedFontCss, minify: false } : { minify: false },
        filter: (node) => {
          if (!node || node.nodeType !== 1) return true;
          if (node.getAttribute && node.getAttribute('data-html2canvas-ignore') === 'true') return false;
          if (node.classList && node.classList.contains('no-capture')) return false;
          if (typeof opts.ignoreElements === 'function') {
            try {
              if (opts.ignoreElements(node)) return false;
            } catch (e) {}
          }
          return true;
        },
        onCloneNode: (clonedNode) => {
          if (!clonedNode || clonedNode.nodeType !== 1) return;
          try {
            clonedNode.classList && clonedNode.classList.remove('h2c-capturing');
            if (clonedNode.classList && clonedNode.classList.contains('v55-reveal')) {
              clonedNode.style.opacity = '1';
              clonedNode.style.transform = 'none';
            }
            clonedNode.querySelectorAll && clonedNode.querySelectorAll('.v55-reveal').forEach(el => {
              el.style.opacity = '1';
              el.style.transform = 'none';
            });
            clonedNode.querySelectorAll && clonedNode.querySelectorAll('[data-html2canvas-ignore="true"], .no-capture').forEach(el => {
              el.style.display = 'none';
            });
          } catch (e) {}

          // Sync live input/textarea/select values
          try {
            if (origControls.length > 0 && clonedNode.querySelectorAll) {
              const clonedControls = Array.from(clonedNode.querySelectorAll('input, textarea, select'));
              origControls.forEach((orig, i) => {
                const cl = clonedControls[i];
                if (!cl) return;
                if (orig.tagName === 'INPUT') {
                  if (orig.type === 'checkbox' || orig.type === 'radio') {
                    cl.checked = orig.checked;
                    if (orig.checked) cl.setAttribute('checked', 'checked');
                    else cl.removeAttribute('checked');
                  } else {
                    cl.value = orig.value;
                    cl.setAttribute('value', orig.value);
                  }
                } else if (orig.tagName === 'TEXTAREA') {
                  cl.value = orig.value;
                  cl.textContent = orig.value;
                } else if (orig.tagName === 'SELECT') {
                  cl.value = orig.value;
                  Array.from(cl.options || []).forEach(opt => {
                    if (opt.value === orig.value) opt.setAttribute('selected', 'selected');
                    else opt.removeAttribute('selected');
                  });
                }
              });
            }
          } catch (e) {}

          if (typeof opts.onclone === 'function') {
            try {
              opts.onclone(buildClonedNodeDocAdapter(clonedNode), target);
            } catch (e) {}
          }

          // Protect FontAwesome icon families from page-level `* { font-family: 'Prompt' !important }` overrides
          try {
            const faFix = document.createElement('style');
            faFix.textContent = `
              .fa, .fas, .fa-solid { font-family: "Font Awesome 6 Free", "Font Awesome 5 Free" !important; font-weight: 900 !important; }
              .far, .fa-regular { font-family: "Font Awesome 6 Free", "Font Awesome 5 Free" !important; font-weight: 400 !important; }
              .fab, .fa-brands { font-family: "Font Awesome 6 Brands", "Font Awesome 5 Brands" !important; font-weight: 400 !important; }
            `;
            clonedNode.appendChild(faFix);
          } catch (e) {}
        }
      });

      if (canvas && canvas.width >= 10 && canvas.height >= 10) {
        return canvas;
      }
      throw new Error('modern-screenshot returned empty canvas');
    } catch (msErr) {
      console.warn('[PD Capture] modern-screenshot fallback to html2canvas:', msErr);
      restoreH2cClasses();
      const legacy = (typeof legacyFn === 'function') ? legacyFn : await loadLegacyHtml2CanvasOnly();
      return legacy(target, opts);
    } finally {
      restoreH2cClasses();
    }
  };

  window.captureElementUltraHd = async function (elOrSelector, filename, opts = {}) {
    const target = typeof elOrSelector === 'string'
      ? document.querySelector(elOrSelector)
      : elOrSelector;
    if (!target) {
      throw new Error('ไม่พบองค์ประกอบสำหรับบันทึกภาพ');
    }

    await window.ensureHtml2CanvasLoaded();
    if (document.fonts && document.fonts.ready) {
      try { await document.fonts.ready; } catch (e) {}
    }

    // Inline live high-res avatars (512x512) if helper is present
    const restoreImgs = [];
    if (typeof window.resolveLiveAvatarDataUrl === 'function') {
      const imgs = Array.from(target.querySelectorAll('img'));
      await Promise.all(imgs.map(async (img) => {
        const origSrc = img.getAttribute('src') || '';
        if (!origSrc || origSrc.startsWith('data:image/')) return;
        const code = (img.getAttribute('data-emp-code') || '').trim();
        const b64 = await window.resolveLiveAvatarDataUrl(origSrc, {
          code,
          fallbackUrl: img.getAttribute('data-fallback-src') || '',
          cropSquare: true,
          size: 512
        });
        if (b64 && b64 !== origSrc) {
          restoreImgs.push({ img, origSrc });
          img.setAttribute('src', b64);
          try { await img.decode(); } catch (e) {}
        }
      }));
    }

    // Temporarily expand scroll containers inside target so no columns/rows are clipped
    const savedScrolls = [];
    const savedTargetStyle = {
      width: target.style.width,
      minWidth: target.style.minWidth,
      overflow: target.style.overflow
    };
    if (opts.expandScroll !== false) {
      const extraBoxes = Array.isArray(opts.expandElements) ? opts.expandElements : [];
      const scrollBoxes = new Set([
        ...Array.from(target.querySelectorAll('.overflow-x-auto, .table-responsive')),
        ...extraBoxes.filter(Boolean)
      ]);
      scrollBoxes.forEach((box) => {
        savedScrolls.push({
          box,
          overflow: box.style.overflow,
          overflowX: box.style.overflowX,
          maxHeight: box.style.maxHeight,
          width: box.style.width,
          minWidth: box.style.minWidth
        });
        box.style.overflow = 'visible';
        box.style.overflowX = 'visible';
        box.style.maxHeight = 'none';
      });
    }
    if (opts.expandTargetWidth) {
      target.style.width = 'max-content';
      target.style.minWidth = '100%';
    }

    try {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const w = opts.width || target.scrollWidth || target.offsetWidth || 1200;
      const h = opts.height || target.scrollHeight || target.offsetHeight || 600;
      const scale = window.computeUltraHdScale(w, h, opts.preferredScale || 6.0);

      const canvas = await window.renderDomToCanvas(target, {
        scale,
        useCORS: true,
        allowTaint: false,
        backgroundColor: opts.backgroundColor || '#ffffff',
        width: opts.width || undefined,
        height: opts.height || undefined,
        windowWidth: opts.windowWidth || Math.max(w + 80, 1400),
        scrollX: 0,
        scrollY: 0,
        imageTimeout: 20000,
        logging: false,
        ignoreElements: (node) => {
          if (!node || !node.getAttribute) return false;
          if (node.getAttribute('data-html2canvas-ignore') === 'true') return true;
          if (node.classList && node.classList.contains('no-capture')) return true;
          return false;
        },
        onclone: opts.onclone
      }, legacyHtml2CanvasFn);

      const info = await window.downloadCanvasAsPngBlob(canvas, filename);
      if (window.ActionToast) {
        window.ActionToast.success('บันทึกภาพ Ultra-HD สำเร็จ', `${info.width}×${info.height} px • ${info.sizeMB} MB (${scale}x)`, 4000);
      }
      return { ...info, scale };
    } finally {
      restoreImgs.forEach(({ img, origSrc }) => img.setAttribute('src', origSrc));
      savedScrolls.forEach(s => {
        s.box.style.overflow = s.overflow;
        s.box.style.overflowX = s.overflowX;
        s.box.style.maxHeight = s.maxHeight;
        s.box.style.width = s.width;
        s.box.style.minWidth = s.minWidth;
      });
      target.style.width = savedTargetStyle.width;
      target.style.minWidth = savedTargetStyle.minWidth;
      target.style.overflow = savedTargetStyle.overflow;
    }
  };

  const GLOBAL_FAB_PAGE_TARGETS = {
    'dashboard.html': { selectors: ['main'], prefix: 'HR_Dashboard_UltraHD', bg: '#f8fafc', bottomPx: 20 },
    'employees.html': { selectors: ['main'], prefix: 'Employees_Registry_UltraHD', bg: '#f8fafc', bottomPx: 20 },
    'targets.html':   { selectors: ['main'], prefix: 'Targets_Settings_UltraHD', bg: '#f8fafc', bottomPx: 88 },
    'upload.html':    { selectors: ['main'], prefix: 'Upload_History_UltraHD', bg: '#f8fafc', bottomPx: 20 },
    'users.html':     { selectors: ['main'], prefix: 'Users_Management_UltraHD', bg: '#f8fafc', bottomPx: 20 },
    'machine.html':   { selectors: ['#hdReportCaptureArea', 'main', '#appRoot'], prefix: 'Preference_SHIFT_UltraHD', bg: '#f8fafc', bottomPx: 20 }
  };

  window.captureCurrentPageUltraHd = async function () {
    const pageName = (window.location.pathname.split('/').pop() || 'index.html').toLowerCase();
    const cfg = GLOBAL_FAB_PAGE_TARGETS[pageName] || { selectors: ['main', '#appRoot', 'body'], prefix: 'NewdataPD_UltraHD', bg: '#f8fafc', bottomPx: 20 };
    let targetEl = null;
    for (const sel of (cfg.selectors || ['main'])) {
      const candidate = document.querySelector(sel);
      if (candidate) { targetEl = candidate; break; }
    }
    const fab = document.getElementById('pd-global-ultrahd-fab');
    const origHtml = fab ? fab.innerHTML : '';
    if (fab) {
      fab.disabled = true;
      fab.innerHTML = '<span style="display:inline-flex;align-items:center;gap:8px;"><i class="fa-solid fa-spinner fa-spin"></i><span>กำลังเรนเดอร์ 6x UHD...</span></span>';
    }
    try {
      window.ActionToast?.info('กำลังสร้างภาพ Ultra-HD (5+ MB)...', 'กรุณารอสักครู่', 2800);
      const dateStr = new Date().toISOString().slice(0, 10);
      const info = await window.captureElementUltraHd(targetEl || document.body, `${cfg.prefix}_${dateStr}.png`, {
        backgroundColor: cfg.bg,
        preferredScale: 6.0,
        expandScroll: true
      });
      if (fab) {
        fab.innerHTML = `<span style="display:inline-flex;align-items:center;gap:8px;"><i class="fa-solid fa-circle-check"></i><span>บันทึกแล้ว (${info.sizeMB} MB)</span></span>`;
      }
    } catch (e) {
      window.ActionToast?.error('ไม่สามารถบันทึกภาพได้', e.message || '');
      if (!window.ActionToast) alert('เกิดข้อผิดพลาดในการบันทึกภาพ: ' + (e.message || e));
    } finally {
      if (fab) {
        setTimeout(() => {
          fab.disabled = false;
          fab.innerHTML = origHtml;
        }, 2200);
      }
    }
  };

  function ensureGlobalUltraHdFab() {
    const pageName = (window.location.pathname.split('/').pop() || '').toLowerCase();
    const cfg = GLOBAL_FAB_PAGE_TARGETS[pageName];
    if (!cfg || !document.body) return;
    if (document.getElementById('pd-global-ultrahd-fab')) return;

    const btn = document.createElement('button');
    btn.id = 'pd-global-ultrahd-fab';
    btn.type = 'button';
    btn.className = 'no-capture';
    btn.setAttribute('data-html2canvas-ignore', 'true');
    btn.title = 'บันทึกภาพหน้านี้ความละเอียดสูง Ultra-HD (6x PNG • 5+ MB)';
    btn.style.cssText = [
      'position:fixed',
      `bottom:${cfg.bottomPx || 20}px`,
      'right:20px',
      'z-index:40',
      'display:inline-flex',
      'align-items:center',
      'gap:8px',
      'padding:11px 18px',
      'border-radius:9999px',
      'border:1px solid rgba(16,185,129,0.45)',
      'background:linear-gradient(135deg,#059669,#0d9488)',
      'color:#ffffff',
      'font-family:"Prompt",sans-serif',
      'font-size:13px',
      'font-weight:800',
      'box-shadow:0 12px 28px -6px rgba(5,150,105,0.45)',
      'cursor:pointer',
      'transition:transform 0.18s ease, box-shadow 0.18s ease'
    ].join(';');
    btn.innerHTML = '<i class="fa-solid fa-camera-retro"></i><span>บันทึกรูป Ultra-HD</span>';
    btn.addEventListener('mouseenter', () => { btn.style.transform = 'translateY(-2px)'; });
    btn.addEventListener('mouseleave', () => { btn.style.transform = 'translateY(0)'; });
    btn.addEventListener('click', window.captureCurrentPageUltraHd);
    document.body.appendChild(btn);
  }

  document.addEventListener('DOMContentLoaded', () => {
    const pageName = (window.location.pathname.split('/').pop() || '').toLowerCase();
    if (!GLOBAL_FAB_PAGE_TARGETS[pageName]) return;
    ensureGlobalUltraHdFab();
    // Re-attach automatically if an SPA shell (e.g. machine.html) replaces document.body contents
    if (pageName === 'machine.html' && typeof MutationObserver === 'function' && document.body) {
      const obs = new MutationObserver(() => {
        if (!document.getElementById('pd-global-ultrahd-fab')) {
          ensureGlobalUltraHdFab();
        }
      });
      obs.observe(document.body, { childList: true });
    }
  });
})();
