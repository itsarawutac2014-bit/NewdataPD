/**
 * Online Printable OT Request Form Generator (แบบฟอร์มขอทำ OT วันอาทิตย์ / วันหยุด)
 * Produces an official A4 printable document & downloadable PNG matching factory layout,
 * populated dynamically by Machine + Shift from live employee records.
 */
(function (global) {
  'use strict';

  const FORM_STYLE_ID = 'ot-form-printer-styles';
  const MODAL_ID = 'ot-form-printer-modal';
  const STATION_ORDER = ['HOST', 'M1', 'SF-C', 'M2', 'M3', 'SF-B', 'M5', 'DOUBLE', 'CONTROL', 'STACKER'];

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function isWorkingEmployee(emp) {
    const st = String(emp?.status || 'active').trim().toLowerCase();
    return !['resigned', 'terminated', 'dismissed', 'suspended', 'ลาออก', 'ไล่ออก', 'พ้นสภาพ', 'พักงาน'].includes(st);
  }

  function getStationRank(emp) {
    const st = String(emp?.station || '').toUpperCase().trim();
    const pos = String(emp?.position || '').trim();
    if (st === 'HOST' || pos.includes('หัวหน้า')) return 0;
    const idx = STATION_ORDER.indexOf(st);
    if (idx !== -1) return idx;
    if (st.includes('M1')) return 1;
    if (st.includes('SF-C') || st.includes('SINGLE-C')) return 2;
    if (st.includes('M2')) return 3;
    if (st.includes('M3')) return 4;
    if (st.includes('SF-B') || st.includes('SINGLE-B')) return 5;
    if (st.includes('M5')) return 6;
    if (st.includes('DOUBLE') || st === 'DF') return 7;
    if (st.includes('CONTROL')) return 8;
    if (st.includes('STACKER')) return 9;
    return 100;
  }

  function sortEmployeesForOt(list) {
    return [...(list || [])].sort((a, b) => {
      const mCmp = String(a.machine || '').localeCompare(String(b.machine || ''));
      if (mCmp !== 0) return mCmp;
      const sCmp = String(a.shift || '').localeCompare(String(b.shift || ''));
      if (sCmp !== 0) return sCmp;
      const rA = getStationRank(a);
      const rB = getStationRank(b);
      if (rA !== rB) return rA - rB;
      return String(a.employee_code || '').localeCompare(String(b.employee_code || ''));
    });
  }

  function formatFullName(emp) {
    const title = String(emp?.title || '').trim();
    const first = String(emp?.first_name || '').trim();
    const last = String(emp?.last_name || '').trim();
    const firstPart = title ? `${title}${first}` : first;
    return [firstPart, last].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  function formatThaiDateBE(dateObj) {
    const d = String(dateObj.getDate()).padStart(2, '0');
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const yBE = dateObj.getFullYear() + 543;
    return `${d}/${m}/${yBE}`;
  }

  function getNextSundayDate() {
    const now = new Date();
    const day = now.getDay();
    const diff = day === 0 ? 7 : (7 - day);
    const sun = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diff);
    return sun;
  }

  function buildDefaultTeamLabel(machine, shift) {
    const m = String(machine || '').toUpperCase().trim();
    const s = String(shift || '').trim();
    if (!m || m === 'ALL') {
      return s ? `ทีม${s}` : 'รวมทุกเครื่อง';
    }
    if (!s) return m;
    if (s.toUpperCase() === 'NORMAL') return `${m} (กลาง)`;
    return `${m} ทีม${s}`;
  }

  function getDocumentSheetCss() {
    return `
      .ot-sheet-a4 {
        width: 794px;
        min-height: 1123px;
        padding: 30px 38px 30px 38px;
        background: #ffffff;
        color: #000000;
        font-family: 'Sarabun', 'TH Sarabun New', 'Prompt', sans-serif;
        box-sizing: border-box;
        line-height: 1.25;
      }
      .ot-sheet-top-date {
        text-align: right;
        font-size: 15.5px;
        font-weight: 500;
        margin-bottom: 8px;
      }
      .ot-sheet-title {
        text-align: center;
        font-size: 20.5px;
        font-weight: 700;
        margin-bottom: 8px;
        letter-spacing: 0.2px;
      }
      .ot-sheet-meta {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        font-size: 15.5px;
        font-weight: 500;
        padding: 0 22px;
        margin-bottom: 8px;
      }
      .ot-sheet-table {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
        border: 1.4px solid #000000;
        margin-bottom: 22px;
      }
      .ot-sheet-table th,
      .ot-sheet-table td {
        border: 1px solid #000000;
        padding: 3px 6px;
        font-size: 14.5px;
        line-height: 1.2;
        height: 31px;
        vertical-align: middle;
        box-sizing: border-box;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ot-sheet-table tbody tr {
        height: 31px;
      }
      .ot-sheet-table th {
        text-align: center;
        font-weight: 700;
        background: #ffffff;
        font-size: 15px;
        height: 34px;
      }
      .ot-sheet-table td.ot-col-no {
        text-align: center;
        font-weight: 700;
      }
      .ot-sheet-table td.ot-col-name {
        text-align: left;
        padding-left: 10px;
        font-weight: 500;
      }
      .ot-sheet-table td.ot-col-time {
        text-align: center;
        font-weight: 500;
      }
      .ot-sheet-table td.ot-col-sign {
        text-align: center;
      }
      .ot-sheet-table td.ot-col-note {
        text-align: center;
        font-weight: 600;
      }
      .ot-sheet-signatures {
        margin-top: 22px;
        padding: 0 36px;
        font-size: 15.5px;
        color: #000000;
      }
      .ot-sign-row {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        margin-bottom: 26px;
      }
      .ot-sign-box {
        width: 245px;
        text-align: center;
      }
      .ot-sign-line {
        margin-bottom: 5px;
        white-space: nowrap;
      }
      .ot-sign-role {
        font-weight: 600;
      }
      .ot-sheet-footer-notes {
        margin-top: 26px;
        display: flex;
        align-items: flex-start;
        gap: 14px;
        font-size: 14.5px;
        font-weight: 600;
        line-height: 1.55;
      }
      .ot-footer-label {
        min-width: 58px;
      }
      .ot-footer-list {
        flex: 1;
      }
      .ot-cell-input {
        width: 100%;
        border: none;
        background: transparent;
        font-family: inherit;
        font-size: inherit;
        font-weight: inherit;
        color: #000000;
        text-align: inherit;
        padding: 0;
        outline: none;
      }
      .ot-cell-input:focus {
        background: #fef9c3;
        border-radius: 2px;
      }
    `;
  }

  function ensureStylesInjected() {
    if (!document.getElementById('ot-sarabun-font-link')) {
      const link = document.createElement('link');
      link.id = 'ot-sarabun-font-link';
      link.rel = 'stylesheet';
      link.href = 'https://fonts.googleapis.com/css2?family=Sarabun:wght@400;500;600;700&display=swap';
      document.head.appendChild(link);
    }

    if (!document.getElementById(FORM_STYLE_ID)) {
      const style = document.createElement('style');
      style.id = FORM_STYLE_ID;
      style.textContent = `
        ${getDocumentSheetCss()}
        #${MODAL_ID} .ot-preview-canvas-wrap {
          background: #cbd5e1;
          padding: 20px;
          overflow: auto;
          display: flex;
          justify-content: center;
          align-items: flex-start;
        }
        #${MODAL_ID} .ot-sheet-a4 {
          box-shadow: 0 18px 40px -12px rgba(15, 23, 42, 0.35);
          flex-shrink: 0;
        }
        @media print {
          body.ot-printing-fallback > *:not(#ot-inline-print-host) {
            display: none !important;
          }
          body.ot-printing-fallback #ot-inline-print-host {
            display: block !important;
          }
          body.ot-printing-fallback .ot-sheet-a4 {
            box-shadow: none !important;
            width: 100% !important;
            min-height: auto !important;
            padding: 8mm 10mm !important;
          }
        }
      `;
      document.head.appendChild(style);
    }
  }

  const state = {
    allEmployees: [],
    machine: 'BHS',
    shift: 'A',
    formTitle: 'แบบฟอร์มขอทำ OT วันอาทิตย์',
    teamLabel: 'BHS ทีมA',
    writeDate: formatThaiDateBE(new Date()),
    workDate: formatThaiDateBE(getNextSundayDate()),
    defaultTime: '08:00 - 18:00',
    defaultRemark: 'PM ทำความสะอาดเครื่องจักร',
    useDittoMarks: true,
    minRows: 18,
    rows: [], // { uid, name, time, remark, checked, custom, timeEdited, remarkEdited }
    nextCustomSeq: 1
  };

  function getFilteredBaseEmployees() {
    const active = state.allEmployees.filter(isWorkingEmployee);
    const mFilter = String(state.machine || '').toUpperCase().trim();
    const sFilter = String(state.shift || '').trim();
    const filtered = active.filter(emp => {
      if (mFilter && mFilter !== 'ALL' && String(emp.machine || '').toUpperCase().trim() !== mFilter) {
        return false;
      }
      if (sFilter && String(emp.shift || '').trim() !== sFilter) {
        return false;
      }
      return true;
    });
    return sortEmployeesForOt(filtered);
  }

  function rebuildRowsFromEmployees(customInitialList) {
    const list = Array.isArray(customInitialList) && customInitialList.length > 0
      ? customInitialList.filter(isWorkingEmployee)
      : getFilteredBaseEmployees();

    const customRows = state.rows.filter(r => r.custom);
    const mapped = list.map((emp, idx) => ({
      uid: `emp_${emp.id || emp.employee_code || idx}`,
      name: formatFullName(emp),
      station: emp.station || emp.position || '',
      machine: emp.machine || '',
      shift: emp.shift || '',
      time: state.defaultTime,
      remark: state.defaultRemark,
      checked: true,
      custom: false,
      timeEdited: false,
      remarkEdited: false
    }));
    state.rows = mapped.concat(customRows);
  }

  function buildRenderedSheetHtml(forExportOrPrint) {
    const selected = state.rows.filter(r => r.checked);
    const totalRows = Math.max(state.minRows || 18, selected.length);
    let tbodyHtml = '';

    for (let i = 0; i < totalRows; i++) {
      const row = selected[i];
      if (row) {
        const displayRemark = (i === 0 || !state.useDittoMarks || row.remarkEdited)
          ? row.remark
          : (state.defaultRemark ? '"' : '');
        if (forExportOrPrint) {
          tbodyHtml += `
            <tr>
              <td class="ot-col-no">${i + 1}</td>
              <td class="ot-col-name">${escapeHtml(row.name) || '&nbsp;'}</td>
              <td class="ot-col-time">${escapeHtml(row.time) || '&nbsp;'}</td>
              <td class="ot-col-sign">&nbsp;</td>
              <td class="ot-col-note">${escapeHtml(displayRemark) || '&nbsp;'}</td>
            </tr>
          `;
        } else {
          tbodyHtml += `
            <tr>
              <td class="ot-col-no">${i + 1}</td>
              <td class="ot-col-name">${escapeHtml(row.name) || '&nbsp;'}</td>
              <td class="ot-col-time">
                <input type="text" class="ot-cell-input" data-ot-row-uid="${escapeHtml(row.uid)}" data-ot-field="time" value="${escapeHtml(row.time)}" title="คลิกเพื่อแก้เวลาทำงานเฉพาะคนนี้">
              </td>
              <td class="ot-col-sign">&nbsp;</td>
              <td class="ot-col-note">
                <input type="text" class="ot-cell-input" data-ot-row-uid="${escapeHtml(row.uid)}" data-ot-field="remark" value="${escapeHtml(displayRemark)}" title="คลิกเพื่อแก้หมายเหตุเฉพาะคนนี้">
              </td>
            </tr>
          `;
        }
      } else {
        tbodyHtml += `
          <tr>
            <td class="ot-col-no">&nbsp;</td>
            <td class="ot-col-name">&nbsp;</td>
            <td class="ot-col-time">&nbsp;</td>
            <td class="ot-col-sign">&nbsp;</td>
            <td class="ot-col-note">&nbsp;</td>
          </tr>
        `;
      }
    }

    return `
      <div class="ot-sheet-a4" id="ot-printable-sheet">
        <div class="ot-sheet-top-date">วันเดือนปีที่เขียน ${escapeHtml(state.writeDate)}</div>
        <div class="ot-sheet-title">${escapeHtml(state.formTitle)}</div>
        <div class="ot-sheet-meta">
          <div>แผนก &nbsp;ผลิตแผ่น &nbsp;( ${escapeHtml(state.teamLabel)} )</div>
          <div>วันที่ทำงาน ${escapeHtml(state.workDate)}</div>
        </div>

        <table class="ot-sheet-table">
          <colgroup>
            <col style="width: 8%;">
            <col style="width: 31%;">
            <col style="width: 15%;">
            <col style="width: 15%;">
            <col style="width: 31%;">
          </colgroup>
          <thead>
            <tr>
              <th>ลำดับที่</th>
              <th>ชื่อ-นามสกุล</th>
              <th>เวลาทำงาน</th>
              <th>ลายเซ็น</th>
              <th>หมายเหตุ</th>
            </tr>
          </thead>
          <tbody>
            ${tbodyHtml}
          </tbody>
        </table>

        <div class="ot-sheet-signatures">
          <div class="ot-sign-row">
            <div class="ot-sign-box">
              <div class="ot-sign-line">ลงชื่อ...............................................</div>
              <div class="ot-sign-role">หัวหน้าหน่วยงาน</div>
            </div>
            <div class="ot-sign-box">
              <div class="ot-sign-line">ลงชื่อ....................................................</div>
              <div class="ot-sign-role">ผู้จัดการแผนก</div>
            </div>
          </div>
          <div class="ot-sign-row" style="margin-bottom: 0;">
            <div class="ot-sign-box"></div>
            <div class="ot-sign-box">
              <div class="ot-sign-line">ลงชื่อ.....................................................</div>
              <div class="ot-sign-role">ผู้จัดการฝ่ายบุคคล</div>
            </div>
          </div>
        </div>

        <div class="ot-sheet-footer-notes">
          <div class="ot-footer-label">หมายเหตุ</div>
          <div class="ot-footer-list">
            <div>1. หลังการทำงานล่วงเวลาต้องเขียนใบล่วงเวลาทุกครั้ง</div>
            <div>2.หากพนักงานไม่มาทำงานจะถูกลงโทษตามระเบียบบริษัท</div>
            <div>3.พนักงานต้องเข้าทำงานตรงตามเวลาที่ขอ</div>
          </div>
        </div>
      </div>
    `;
  }

  function renderChecklist() {
    const listEl = document.getElementById('ot-emp-checklist');
    const countEl = document.getElementById('ot-selected-count');
    if (!listEl) return;

    const selectedCount = state.rows.filter(r => r.checked).length;
    if (countEl) countEl.textContent = `${selectedCount} / ${state.rows.length} คน`;

    if (state.rows.length === 0) {
      listEl.innerHTML = '<div class="text-xs text-slate-400 text-center py-4">ไม่พบรายชื่อพนักงานในเครื่อง/กะที่เลือก</div>';
      return;
    }

    listEl.innerHTML = state.rows.map(row => {
      const stationBadgeHtml = (row.station && typeof global.getVividStationBadgeHtml === 'function')
        ? global.getVividStationBadgeHtml(row.station, row.station === 'Host', { size: 'sm' })
        : `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 shrink-0">${escapeHtml(row.station || (row.custom ? 'เพิ่มเอง' : `${row.machine} ${row.shift}`))}</span>`;
      return `
      <label class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border ${row.checked ? 'bg-indigo-50/70 border-indigo-300 text-slate-900' : 'bg-white border-slate-200 text-slate-500'} hover:border-indigo-400 transition cursor-pointer text-xs">
        <span class="flex items-center gap-2 min-w-0">
          <input type="checkbox" class="w-4 h-4 accent-indigo-600 rounded shrink-0" data-ot-check-uid="${escapeHtml(row.uid)}" ${row.checked ? 'checked' : ''}>
          <span class="font-bold truncate">${escapeHtml(row.name)}</span>
        </span>
        <span class="shrink-0">${stationBadgeHtml}</span>
      </label>
    `;
    }).join('');
  }

  function renderPreviewOnly() {
    const host = document.getElementById('ot-preview-canvas-wrap');
    if (!host) return;
    host.innerHTML = buildRenderedSheetHtml(false);

    host.querySelectorAll('input[data-ot-row-uid]').forEach(inp => {
      inp.addEventListener('change', (ev) => {
        const uid = ev.target.getAttribute('data-ot-row-uid');
        const field = ev.target.getAttribute('data-ot-field');
        const target = state.rows.find(r => r.uid === uid);
        if (!target) return;
        if (field === 'time') {
          target.time = ev.target.value;
          target.timeEdited = true;
        } else if (field === 'remark') {
          target.remark = ev.target.value;
          target.remarkEdited = true;
        }
      });
    });
  }

  function syncSidebarInputsFromState() {
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val;
    };
    setVal('ot-ctrl-machine', state.machine);
    setVal('ot-ctrl-shift', state.shift);
    setVal('ot-ctrl-title', state.formTitle);
    setVal('ot-ctrl-team', state.teamLabel);
    setVal('ot-ctrl-write-date', state.writeDate);
    setVal('ot-ctrl-work-date', state.workDate);
    setVal('ot-ctrl-time', state.defaultTime);
    setVal('ot-ctrl-remark', state.defaultRemark);
    const dittoEl = document.getElementById('ot-ctrl-ditto');
    if (dittoEl) dittoEl.checked = !!state.useDittoMarks;
  }

  function ensureModalCreated() {
    if (document.getElementById(MODAL_ID)) return;

    const modal = document.createElement('div');
    modal.id = MODAL_ID;
    modal.className = 'fixed inset-0 z-[100] hidden bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4';
    modal.innerHTML = `
      <div class="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-[1260px] h-[94vh] flex flex-col overflow-hidden">
        <!-- Modal Header -->
        <div class="px-5 py-3.5 bg-gradient-to-r from-indigo-700 via-blue-700 to-indigo-800 text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div class="flex items-center gap-3">
            <div class="w-10 h-10 rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center text-lg">
              <i class="fa-solid fa-file-signature"></i>
            </div>
            <div>
              <h3 class="font-black text-base sm:text-lg leading-tight">เอกสารขอทำ OT ออนไลน์ (A4 พร้อมปริ้น)</h3>
              <p class="text-[11px] text-indigo-100">ดึงรายชื่ออัตโนมัติตามเครื่องจักร & กะการทำงาน สามารถติ๊กเลือก/แก้เวลาหรือหมายเหตุก่อนพิมพ์ได้ทันที</p>
            </div>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <button type="button" id="ot-btn-download-png" class="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-black shadow-sm transition cursor-pointer flex items-center gap-1.5">
              <i class="fa-solid fa-image"></i> บันทึกเป็นรูปเอกสาร (PNG)
            </button>
            <button type="button" id="ot-btn-print-a4" class="px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black shadow-sm transition cursor-pointer flex items-center gap-1.5">
              <i class="fa-solid fa-print"></i> ปริ้นเอกสาร (A4)
            </button>
            <button type="button" id="ot-btn-close-modal" class="w-9 h-9 rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center transition cursor-pointer" title="ปิดหน้าต่าง">
              <i class="fa-solid fa-xmark text-base"></i>
            </button>
          </div>
        </div>

        <!-- Body Split: Controls Left + A4 Live Preview Right -->
        <div class="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
          <!-- Controls Panel -->
          <div class="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50 p-4 overflow-y-auto space-y-3.5">
            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="block text-[11px] font-black text-slate-700 mb-1">เครื่องจักร</label>
                <select id="ot-ctrl-machine" class="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900">
                  <option value="BHS">BHS</option>
                  <option value="YUELI">YUELI</option>
                  <option value="ISOWA">ISOWA</option>
                  <option value="ALL">ทุกเครื่อง</option>
                </select>
              </div>
              <div>
                <label class="block text-[11px] font-black text-slate-700 mb-1">กะ / ทีม</label>
                <select id="ot-ctrl-shift" class="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900">
                  <option value="A">กะ A (ทีม A)</option>
                  <option value="B">กะ B (ทีม B)</option>
                  <option value="Normal">กลาง (Normal)</option>
                  <option value="">ทุกกะ</option>
                </select>
              </div>
            </div>

            <div>
              <label class="block text-[11px] font-black text-slate-700 mb-1">หัวข้อแบบฟอร์ม</label>
              <input type="text" id="ot-ctrl-title" class="w-full bg-white border border-slate-300 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-900">
              <div class="flex flex-wrap gap-1 mt-1.5">
                <button type="button" data-ot-preset-title="แบบฟอร์มขอทำ OT วันอาทิตย์" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">วันอาทิตย์</button>
                <button type="button" data-ot-preset-title="แบบฟอร์มขอทำ OT วันหยุด" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">วันหยุด</button>
                <button type="button" data-ot-preset-title="แบบฟอร์มขอทำ OT วันหยุดสงกรานต์" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">สงกรานต์</button>
                <button type="button" data-ot-preset-title="แบบฟอร์มขอทำ OT วันหยุดเทศกาลปีใหม่" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">ปีใหม่</button>
              </div>
            </div>

            <div>
              <label class="block text-[11px] font-black text-slate-700 mb-1">ชื่อทีมในหัวเอกสาร: แผนก ผลิตแผ่น ( ... )</label>
              <input type="text" id="ot-ctrl-team" class="w-full bg-white border border-slate-300 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-900">
            </div>

            <div class="grid grid-cols-2 gap-2.5">
              <div>
                <label class="block text-[11px] font-black text-slate-700 mb-1">วันเดือนปีที่เขียน (พ.ศ.)</label>
                <input type="text" id="ot-ctrl-write-date" class="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900">
              </div>
              <div>
                <label class="block text-[11px] font-black text-slate-700 mb-1">วันที่ทำงาน (พ.ศ.)</label>
                <input type="text" id="ot-ctrl-work-date" class="w-full bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900">
              </div>
            </div>

            <div>
              <label class="block text-[11px] font-black text-slate-700 mb-1">เวลาทำงานทั้งทีม</label>
              <input type="text" id="ot-ctrl-time" class="w-full bg-white border border-slate-300 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-900">
              <div class="flex flex-wrap gap-1 mt-1.5">
                <button type="button" data-ot-preset-time="08:00 - 18:00" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">08:00 - 18:00</button>
                <button type="button" data-ot-preset-time="08:00 - 20:00" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">08:00 - 20:00</button>
                <button type="button" data-ot-preset-time="20:00 - 08:00" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">20:00 - 08:00</button>
                <button type="button" data-ot-preset-time="08:00 - 16:00" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">08:00 - 16:00</button>
                <button type="button" data-ot-preset-time="14:00 - 22:00" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">14:00 - 22:00</button>
                <button type="button" data-ot-preset-time="22:00 - 06:00" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">22:00 - 06:00</button>
              </div>
            </div>

            <div>
              <div class="flex items-center justify-between mb-1">
                <label class="text-[11px] font-black text-slate-700">หมายเหตุ</label>
                <label class="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 cursor-pointer">
                  <input type="checkbox" id="ot-ctrl-ditto" checked class="w-3.5 h-3.5 accent-indigo-600">
                  แถว 2+ ใช้ "
                </label>
              </div>
              <input type="text" id="ot-ctrl-remark" class="w-full bg-white border border-slate-300 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-900">
              <div class="flex flex-wrap gap-1 mt-1.5">
                <button type="button" data-ot-preset-remark="PM ทำความสะอาดเครื่องจักร" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">PM ทำความสะอาดเครื่องจักร</button>
                <button type="button" data-ot-preset-remark="เดินงานต่อเนื่อง" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">เดินงานต่อเนื่อง</button>
                <button type="button" data-ot-preset-remark="ทำความสะอาด" class="px-2 py-0.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50 text-[10px] font-bold text-slate-700 cursor-pointer">ทำความสะอาด</button>
              </div>
            </div>

            <!-- Employee Selection -->
            <div class="pt-2 border-t border-slate-200 space-y-2">
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-black text-slate-800">รายชื่อในใบ OT (<span id="ot-selected-count" class="text-indigo-700">0</span>)</span>
                <div class="flex items-center gap-1">
                  <button type="button" id="ot-btn-select-all" class="px-2 py-0.5 rounded-lg bg-indigo-100 hover:bg-indigo-200 text-indigo-800 text-[10px] font-bold cursor-pointer">เลือกทั้งหมด</button>
                  <button type="button" id="ot-btn-clear-all" class="px-2 py-0.5 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-700 text-[10px] font-bold cursor-pointer">ล้าง</button>
                </div>
              </div>
              <div id="ot-emp-checklist" class="space-y-1.5 max-h-56 overflow-y-auto pr-1"></div>
              <div class="flex gap-1.5 pt-1">
                <input type="text" id="ot-custom-name-input" placeholder="+ พิมพ์ชื่อ-นามสกุลเพิ่มพิเศษ..." class="flex-1 bg-white border border-slate-300 rounded-xl px-2.5 py-1.5 text-xs text-slate-900">
                <button type="button" id="ot-btn-add-custom" class="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold cursor-pointer shrink-0">เพิ่ม</button>
              </div>
            </div>
          </div>

          <!-- A4 Document Live Preview -->
          <div class="lg:col-span-8 ot-preview-canvas-wrap" id="ot-preview-canvas-wrap"></div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    bindModalEvents(modal);
  }

  function bindModalEvents(modal) {
    const closeModal = () => modal.classList.add('hidden');
    document.getElementById('ot-btn-close-modal').addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    document.getElementById('ot-ctrl-machine').addEventListener('change', (e) => {
      state.machine = e.target.value;
      state.teamLabel = buildDefaultTeamLabel(state.machine, state.shift);
      rebuildRowsFromEmployees();
      syncSidebarInputsFromState();
      renderChecklist();
      renderPreviewOnly();
    });

    document.getElementById('ot-ctrl-shift').addEventListener('change', (e) => {
      state.shift = e.target.value;
      state.teamLabel = buildDefaultTeamLabel(state.machine, state.shift);
      rebuildRowsFromEmployees();
      syncSidebarInputsFromState();
      renderChecklist();
      renderPreviewOnly();
    });

    document.getElementById('ot-ctrl-title').addEventListener('input', (e) => {
      state.formTitle = e.target.value;
      renderPreviewOnly();
    });
    document.getElementById('ot-ctrl-team').addEventListener('input', (e) => {
      state.teamLabel = e.target.value;
      renderPreviewOnly();
    });
    document.getElementById('ot-ctrl-write-date').addEventListener('input', (e) => {
      state.writeDate = e.target.value;
      renderPreviewOnly();
    });
    document.getElementById('ot-ctrl-work-date').addEventListener('input', (e) => {
      state.workDate = e.target.value;
      renderPreviewOnly();
    });

    document.getElementById('ot-ctrl-time').addEventListener('input', (e) => {
      state.defaultTime = e.target.value;
      state.rows.forEach(r => { if (!r.timeEdited) r.time = state.defaultTime; });
      renderPreviewOnly();
    });

    document.getElementById('ot-ctrl-remark').addEventListener('input', (e) => {
      state.defaultRemark = e.target.value;
      state.rows.forEach(r => { if (!r.remarkEdited) r.remark = state.defaultRemark; });
      renderPreviewOnly();
    });

    document.getElementById('ot-ctrl-ditto').addEventListener('change', (e) => {
      state.useDittoMarks = !!e.target.checked;
      renderPreviewOnly();
    });

    modal.querySelectorAll('[data-ot-preset-title]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.formTitle = btn.getAttribute('data-ot-preset-title');
        document.getElementById('ot-ctrl-title').value = state.formTitle;
        renderPreviewOnly();
      });
    });

    modal.querySelectorAll('[data-ot-preset-time]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.defaultTime = btn.getAttribute('data-ot-preset-time');
        document.getElementById('ot-ctrl-time').value = state.defaultTime;
        state.rows.forEach(r => { r.time = state.defaultTime; r.timeEdited = false; });
        renderPreviewOnly();
      });
    });

    modal.querySelectorAll('[data-ot-preset-remark]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.defaultRemark = btn.getAttribute('data-ot-preset-remark');
        document.getElementById('ot-ctrl-remark').value = state.defaultRemark;
        state.rows.forEach(r => { r.remark = state.defaultRemark; r.remarkEdited = false; });
        renderPreviewOnly();
      });
    });

    document.getElementById('ot-emp-checklist').addEventListener('change', (e) => {
      const uid = e.target.getAttribute('data-ot-check-uid');
      if (!uid) return;
      const target = state.rows.find(r => r.uid === uid);
      if (target) {
        target.checked = !!e.target.checked;
        renderChecklist();
        renderPreviewOnly();
      }
    });

    document.getElementById('ot-btn-select-all').addEventListener('click', () => {
      state.rows.forEach(r => { r.checked = true; });
      renderChecklist();
      renderPreviewOnly();
    });

    document.getElementById('ot-btn-clear-all').addEventListener('click', () => {
      state.rows.forEach(r => { r.checked = false; });
      renderChecklist();
      renderPreviewOnly();
    });

    const addCustom = () => {
      const inp = document.getElementById('ot-custom-name-input');
      const name = String(inp?.value || '').trim();
      if (!name) return;
      state.rows.push({
        uid: `custom_${state.nextCustomSeq++}`,
        name,
        station: 'เพิ่มเอง',
        machine: state.machine,
        shift: state.shift,
        time: state.defaultTime,
        remark: state.defaultRemark,
        checked: true,
        custom: true,
        timeEdited: false,
        remarkEdited: false
      });
      inp.value = '';
      renderChecklist();
      renderPreviewOnly();
      if (global.ActionToast) global.ActionToast.success('เพิ่มรายชื่อในใบขอทำ OT แล้ว', name);
    };
    document.getElementById('ot-btn-add-custom').addEventListener('click', addCustom);
    document.getElementById('ot-custom-name-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addCustom();
      }
    });

    document.getElementById('ot-btn-print-a4').addEventListener('click', printA4Document);
    document.getElementById('ot-btn-download-png').addEventListener('click', downloadDocumentPng);
  }

  function printA4Document() {
    if (global.ActionToast) {
      global.ActionToast.success('เปิดหน้าเอกสารใบขอทำ OT (A4) พร้อมพิมพ์แล้ว', state.teamLabel);
    }
    const sheetHtml = buildRenderedSheetHtml(true);
    const win = window.open('', '_blank', 'width=900,height=1150');
    if (win) {
      win.document.open();
      win.document.write(`<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8">
  <title>ใบขอทำ OT - ${escapeHtml(state.teamLabel)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    @page { size: A4 portrait; margin: 8mm; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 0; background: #ffffff; display: flex; justify-content: center; }
    ${getDocumentSheetCss()}
    .ot-sheet-a4 { width: 100%; max-width: 794px; padding: 14px 20px; }
  </style>
</head>
<body>
  ${sheetHtml}
  <script>
    window.onload = function() {
      setTimeout(function() { window.print(); }, 350);
    };
  <\/script>
</body>
</html>`);
      win.document.close();
      return;
    }

    // Fallback when popups are blocked
    let host = document.getElementById('ot-inline-print-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'ot-inline-print-host';
      host.style.display = 'none';
      document.body.appendChild(host);
    }
    host.innerHTML = sheetHtml;
    document.body.classList.add('ot-printing-fallback');
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        document.body.classList.remove('ot-printing-fallback');
        host.innerHTML = '';
      }, 500);
    }, 150);
  }

  async function downloadDocumentPng() {
    if (typeof global.html2canvas !== 'function') {
      if (global.Swal) global.Swal.fire('ไม่พบตัวสร้างภาพ', 'กรุณาใช้ปุ่ม ปริ้นเอกสาร (A4) หรือรีเฟรชหน้าเว็บแล้วลองใหม่', 'warning');
      return;
    }

    const holder = document.createElement('div');
    holder.style.cssText = 'position:fixed; left:-9999px; top:0; background:#ffffff; z-index:-1;';
    holder.innerHTML = buildRenderedSheetHtml(true);
    document.body.appendChild(holder);

    try {
      const sheetEl = holder.querySelector('#ot-printable-sheet');
      const canvas = await global.html2canvas(sheetEl, {
        scale: 2.2,
        useCORS: true,
        backgroundColor: '#ffffff'
      });
      const safeTeam = String(state.teamLabel || 'OT').replace(/[^\w\u0E00-\u0E7F-]+/g, '_');
      const link = document.createElement('a');
      link.download = `ใบขอทำOT_${safeTeam}.png`;
      link.href = canvas.toDataURL('image/png', 1.0);
      link.click();
    } catch (err) {
      if (global.Swal) global.Swal.fire('เกิดข้อผิดพลาด', 'ไม่สามารถสร้างไฟล์รูปเอกสารได้: ' + err.message, 'error');
    } finally {
      holder.remove();
    }
  }

  function open(options = {}) {
    ensureStylesInjected();
    ensureModalCreated();

    const machine = String(options.machine || 'BHS').toUpperCase().trim() || 'BHS';
    const shift = options.shift !== undefined && options.shift !== null ? String(options.shift).trim() : 'A';
    const allEmps = Array.isArray(options.allEmployees) && options.allEmployees.length > 0
      ? options.allEmployees
      : (Array.isArray(options.employees) ? options.employees : []);

    state.allEmployees = allEmps;
    state.machine = machine;
    state.shift = shift;
    state.teamLabel = options.teamLabel || buildDefaultTeamLabel(machine, shift);
    state.writeDate = formatThaiDateBE(new Date());
    state.workDate = formatThaiDateBE(getNextSundayDate());
    state.rows = [];
    rebuildRowsFromEmployees(options.employees);

    syncSidebarInputsFromState();
    renderChecklist();
    renderPreviewOnly();

    const modal = document.getElementById(MODAL_ID);
    modal.classList.remove('hidden');
  }

  global.OtFormPrinter = { open };
  global.openOtFormModal = open;
})(window);
