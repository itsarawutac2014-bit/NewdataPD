/**
 * =========================================================================
 * Google Sheet Two-Way Sync Module for Workforce & Attendance (ฝ่ายผลิต PD)
 * =========================================================================
 */
const GoogleSheetSync = (function() {
  const WEBHOOK_KEY = 'pd_google_sheet_webhook_url';
  const LAST_SYNC_KEY = 'pd_google_sheet_last_sync';
  const DEFAULT_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbzb0kYfl3zjl4FIgGpTriM_UrsWC6j2UxELSNaLyMLl0bZyC45jiLE-FAh3wmHCp1WH/exec';
  const RETIRED_WEBHOOK_IDS = [
    'AKfycby76NkRsdrlJE5STix5sCl1cQyM9Go9Wtx8vTCIIPM-GWwzxHZYmiGhNqdzp0Rh0QhO'
  ];

  function getWebhookUrl() {
    let saved = (localStorage.getItem(WEBHOOK_KEY) || '').trim();
    if (saved && RETIRED_WEBHOOK_IDS.some(oldId => saved.includes(oldId))) {
      localStorage.setItem(WEBHOOK_KEY, DEFAULT_WEBHOOK_URL);
      return DEFAULT_WEBHOOK_URL;
    }
    return (saved || DEFAULT_WEBHOOK_URL).trim();
  }

  function setWebhookUrl(url) {
    if (url) {
      localStorage.setItem(WEBHOOK_KEY, url.trim());
    } else {
      localStorage.removeItem(WEBHOOK_KEY);
    }
  }

  function hasWebhook() {
    const url = getWebhookUrl();
    return url.length > 10 && url.startsWith('http');
  }

  // คิวเขียนข้อมูลแบบเรียงลำดับ ป้องกันคลิกรัวๆ แล้วชนกัน พร้อม Cooldown ไม่ให้ Live Poll ดึงทับก่อนเขียนเสร็จ
  let writeQueue = Promise.resolve();
  let pendingWrites = 0;
  let lastWriteTs = 0;
  let postWriteVerifyTimer = null;
  let liveSyncTimer = null;
  let modalWatchTimer = null;
  let liveSyncCallback = null;
  let lastSnapshotHash = '';
  let lastFocusPullTs = 0;
  let pendingUiRefreshAfterModal = false;
  let liveSyncBound = false;
  let pullInFlight = null;

  function markLocalWrite() {
    lastWriteTs = Date.now();
  }

  function isAnyEditModalOpen() {
    const modalIds = [
      'cellEditModal',
      'bulkAttendanceModal',
      'annualHolidayManagerModal',
      'addEmployeeModal',
      'editEmployeeModal',
      'global-quick-edit-emp-modal',
      'gs-sync-settings-modal',
      'moveEmployeeModal',
      'assignEmployeeModal',
      'disciplineFormModal',
      'disciplineDetailModal'
    ];
    for (const id of modalIds) {
      const el = document.getElementById(id);
      if (el && !el.classList.contains('hidden') && el.style.display !== 'none') return true;
    }
    if (document.querySelector('.swal2-container')) return true;
    return false;
  }

  function schedulePostWriteVerify() {
    if (postWriteVerifyTimer) clearTimeout(postWriteVerifyTimer);
    postWriteVerifyTimer = setTimeout(async () => {
      if (pendingWrites > 0) {
        schedulePostWriteVerify();
        return;
      }
      if (liveSyncCallback) {
        await pullDataFromSheet(false, { isBackgroundPoll: false, notifyCallback: true });
      }
    }, 4500);
  }

  /**
   * ส่งข้อมูลไปยัง Google Apps Script Web App แบบเรียงคิว (Sequential Queue)
   * ใช้ Content-Type: text/plain และ mode: no-cors เพื่อเลี่ยง CORS preflight options
   */
  function postToWebhook(payload) {
    const url = getWebhookUrl();
    if (!url) {
      return Promise.resolve({ success: false, reason: 'no_webhook' });
    }

    pendingWrites++;
    lastWriteTs = Date.now();

    const task = async () => {
      try {
        lastWriteTs = Date.now();
        await fetch(url, {
          method: 'POST',
          mode: 'no-cors',
          headers: {
            'Content-Type': 'text/plain;charset=utf-8'
          },
          body: JSON.stringify(payload)
        });

        const nowIso = new Date().toISOString();
        localStorage.setItem(LAST_SYNC_KEY, nowIso);
        lastWriteTs = Date.now();
        updateBadges();
        return { success: true };
      } catch (err) {
        console.warn('Google Sheet Webhook Sync Warning:', err);
        return { success: false, error: err };
      } finally {
        pendingWrites = Math.max(0, pendingWrites - 1);
        lastWriteTs = Date.now();
        if (pendingWrites === 0) {
          schedulePostWriteVerify();
        }
      }
    };

    const resultPromise = writeQueue.then(task, task);
    writeQueue = resultPromise.catch(() => {});
    return resultPromise;
  }

  /**
   * ซิงค์พนักงานใหม่ 1 คนไปยัง Google Sheet
   */
  async function syncEmployee(employee) {
    if (!hasWebhook()) return false;
    showToast('กำลังส่งข้อมูลพนักงานไปที่ Google Sheet...', 'info');
    const res = await postToWebhook({
      action: 'add_employee',
      employee: employee
    });
    if (res.success) {
      showToast(`บันทึก ${employee.first_name || ''} ลง Google Sheet สำเร็จ ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ซิงค์การแก้ไขข้อมูลพนักงานไปยัง Google Sheet
   */
  async function syncEditEmployee(employee) {
    if (!hasWebhook()) return false;
    showToast(`กำลังอัปเดตข้อมูล ${employee.first_name || ''} ใน Google Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'edit_employee',
      employee: employee
    });
    if (res.success) {
      showToast(`อัปเดต ${employee.first_name || ''} ใน Google Sheet เรียบร้อย ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ซิงค์เฉพาะรูปภาพของพนักงาน 1 คนไปยัง Google Sheet (ไม่แตะคอลัมน์ประวัติอื่น)
   */
  async function syncEmployeeAvatar(employeeCode, avatarData) {
    if (!hasWebhook()) return false;
    showToast(`กำลังส่งรูปภาพ ${employeeCode} ไปที่ Google Drive & Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'update_avatar',
      employee_code: String(employeeCode),
      avatar: avatarData
    });
    if (res.success) {
      showToast(`อัปเดตเฉพาะรูปภาพใน Google Sheet เรียบร้อย ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ซิงค์เฉพาะสถานะพนักงาน (ปกติ, ลาออก, ไล่ออก, พักงาน) ไปยัง Google Sheet ทันที!
   */
  async function syncEmployeeStatus(employeeCode, status, resignedDate = '', notes = '') {
    if (!hasWebhook()) return false;
    const isAct = (status === 'active');
    showToast(`กำลังอัปเดตสถานะเป็น "${isAct ? 'ปกติ (Active)' : status}" ใน Google Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'update_status',
      employee_code: String(employeeCode),
      status: status,
      resigned_date: isAct ? '' : (resignedDate || ''),
      notes: isAct ? '' : (notes || '')
    });
    if (res.success) {
      showToast(`อัปเดตสถานะใน Google Sheet ทันทีเรียบร้อย ✅`, 'success');
    }
    return res.success;
  }

  /**
   * สั่งให้ Google Apps Script กู้คืนข้อมูลวันเริ่มงาน/วันเกิดที่หายไป และผูกลิงก์รูปภาพทั้งหมด
   */
  async function repairSheet() {
    if (!hasWebhook()) {
      alert('กรุณาบันทึก Webhook URL ก่อน');
      return false;
    }
    showToast('กำลังกู้คืนข้อมูลประวัติและรูปภาพใน Google Sheet...', 'info');
    const res = await postToWebhook({ action: 'repair_sheet' });
    if (res.success) {
      showToast('กู้คืนข้อมูลในชีตเรียบร้อย! กำลังดึงข้อมูลล่าสุด...', 'success');
      setTimeout(async () => {
        await pullDataFromSheet(true);
        if (typeof renderEmployees === 'function') renderEmployees();
        if (typeof renderDashboard === 'function') renderDashboard();
      }, 1500);
    }
    return res.success;
  }

  /**
   * สั่งให้ Google Apps Script ผูกลิงก์รูปภาพทั้งหมดจาก Google Drive โฟลเดอร์ "รูปภาพพนักงานฝ่ายผลิต"
   * ลงคอลัมน์ O ใน Google Sheet และดึงข้อมูลใหม่กลับมาทันที
   */
  async function syncAvatarLinksFromDrive() {
    if (!hasWebhook()) {
      alert('กรุณาบันทึก Google Apps Script Webhook URL ก่อน');
      return false;
    }
    showToast('กำลังผูกลิงก์รูปภาพจาก Google Drive เข้า Google Sheet...', 'info');
    const res = await postToWebhook({ action: 'sync_avatar_links' });
    if (res.success) {
      showToast('ผูกลิงก์รูปภาพลงชีตสำเร็จแล้ว! กำลังดึงรูปลงระบบ...', 'success');
      setTimeout(async () => {
        await pullDataFromSheet(true);
        if (typeof renderEmployees === 'function') renderEmployees();
        if (typeof renderChart === 'function') renderChart();
      }, 1500);
    }
    return res.success;
  }

  /**
   * ซิงค์การลงเวลาทำงาน 1 รายการไปยัง Google Sheet ทันที (เขียนทับหากวันเดียวกัน+คนเดียวกัน)
   */
  async function syncAttendance(record) {
    if (!hasWebhook()) return false;
    showToast(`กำลังอัปเดตลง Google Sheet (${record.work_date})...`, 'info');
    const res = await postToWebhook({
      action: 'save_attendance',
      record: record
    });
    if (res.success) {
      showToast(`อัปเดต ${record.full_name || record.employee_code} (${record.status_label || record.status}) ลง Google Sheet แล้ว ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ลบรายการลงเวลาทำงานใน Google Sheet ทันทีเมื่อผู้ใช้กดลบหรือล้างสถานะ
   */
  async function deleteAttendance(records) {
    if (!hasWebhook() || !records || records.length === 0) return false;
    showToast(`กำลังลบข้อมูล ${records.length} รายการใน Google Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'delete_attendance',
      records: records
    });
    if (res.success) {
      showToast(`ลบข้อมูล ${records.length} รายการใน Google Sheet แล้ว ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ซิงค์การลงเวลาทำงานแบบกลุ่ม (Bulk Attendance)
   */
  async function syncBulkAttendance(records) {
    if (!hasWebhook() || !records || records.length === 0) return false;
    showToast(`กำลังส่งบันทึกการทำงาน ${records.length} รายการไป Google Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'bulk_attendance',
      records: records
    });
    if (res.success) {
      showToast(`บันทึกการทำงาน ${records.length} รายการลง Google Sheet สำเร็จ ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ซิงค์ข้อมูลใบเตือน / ประวัติการลงโทษ 1 รายการขึ้น Google Sheet (แท็บ Disciplinary)
   */
  async function syncDisciplinaryRecord(record) {
    if (!hasWebhook() || !record) return false;
    showToast(`กำลังบันทึกใบเตือน ${record.doc_no || ''} ลง Google Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'save_disciplinary_record',
      record: record
    });
    if (res.success) {
      showToast(`บันทึกใบเตือน ${record.doc_no || ''} ลง Google Sheet สำเร็จ ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ลบรายการใบเตือนใน Google Sheet (แท็บ Disciplinary)
   */
  async function deleteDisciplinaryRecord(recordId) {
    if (!hasWebhook() || !recordId) return false;
    showToast(`กำลังลบใบเตือนออกจาก Google Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'delete_disciplinary_record',
      record_id: String(recordId)
    });
    if (res.success) {
      showToast(`ลบรายการใบเตือนใน Google Sheet แล้ว ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ซิงค์ประวัติใบเตือนทั้งหมดในเครื่องขึ้นแท็บ Disciplinary ของ Google Sheet
   */
  async function syncAllDisciplinaryRecords(records) {
    if (!hasWebhook()) return false;
    const list = Array.isArray(records) ? records : [];
    showToast(`กำลังส่งประวัติใบเตือน ${list.length} รายการขึ้น Google Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'sync_all_disciplinary',
      records: list
    });
    if (res.success) {
      showToast(`ซิงค์ประวัติใบเตือน ${list.length} รายการขึ้น Google Sheet สำเร็จ ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ซิงค์รอบกะทำงานประจำวัน (เช้า / ดึก / PM) ลงคอลัมน์ L ("รอบกะทำงาน") ในแท็บ Attendance
   */
  async function syncDailyShifts(shifts) {
    if (!hasWebhook() || !Array.isArray(shifts) || shifts.length === 0) return false;
    showToast(`กำลังอัปเดตตารางกะทำงาน ${shifts.length} วันลง Google Sheet...`, 'info');
    const res = await postToWebhook({
      action: 'save_daily_shifts',
      shifts: shifts
    });
    if (res.success) {
      showToast(`อัปเดตรอบกะทำงาน ${shifts.length} วันลง Google Sheet แล้ว ✅`, 'success');
    }
    return res.success;
  }

  /**
   * ซิงค์บันทึกการทำงานทั้งหมดในเครื่อง (LocalStorage) ขึ้นแท็บ Attendance ใน Google Sheet ทันที (เขียนทับไม่ซ้ำ)
   */
  async function syncAllLocalAttendance() {
    if (!hasWebhook()) {
      alert('กรุณาบันทึก Webhook URL ก่อนทำการซิงค์');
      return false;
    }
    let store = {};
    try {
      const raw = localStorage.getItem('datamanbhs_attendance_v1');
      if (raw) store = JSON.parse(raw);
    } catch (e) {}

    const emps = Array.isArray(store.employees) && store.employees.length > 0
      ? store.employees
      : ((window.DATAMANBHS_INITIAL && window.DATAMANBHS_INITIAL.employees) || []);
    const empById = {};
    emps.forEach(e => { if (e && e.id != null) empById[String(e.id)] = e; });

    const labelMap = {
      present: 'มา',
      holiday_work: 'มาทำงานวันหยุด',
      annual_holiday: 'วันหยุดประจำปี',
      holiday: 'วันหยุด',
      vacation: 'พักร้อน',
      sick: 'ลาป่วย',
      personal: 'ลากิจ',
      maternity: 'ลาคลอด',
      ordain: 'ลาบวช',
      absent: 'ขาดงาน',
      late: 'มาสาย'
    };

    const rawAtt = store.attendance || {};
    const rows = Array.isArray(rawAtt) ? rawAtt : Object.values(rawAtt);
    const localShifts = store.dailyShifts || store.daily_shifts || {};
    const records = [];
    rows.forEach(r => {
      if (!r || !r.work_date || !r.status) return;
      const emp = empById[String(r.employee_id)];
      if (!emp || !emp.employee_code) return;
      const machUp = String(emp.machine || '').toUpperCase();
      const shUp = String(emp.shift || '').toUpperCase();
      const sType = (typeof localShifts === 'object' && !Array.isArray(localShifts))
        ? (localShifts[`${machUp}_${shUp}_${r.work_date}`] || '')
        : '';
      records.push({
        work_date: r.work_date,
        employee_code: String(emp.employee_code).trim(),
        full_name: `${emp.first_name || ''} ${emp.last_name || ''}`.trim(),
        nickname: emp.nickname || '',
        machine: emp.machine || '',
        shift: emp.shift || '',
        station: emp.station || '',
        status: r.status,
        status_label: labelMap[r.status] || r.status,
        days_count: parseFloat(r.days_count || 1.0),
        remarks: r.remarks || '',
        shift_type: sType
      });
    });

    const shiftList = [];
    if (typeof localShifts === 'object' && !Array.isArray(localShifts)) {
      Object.entries(localShifts).forEach(([k, val]) => {
        const parts = String(k).split('_');
        if (parts.length === 3 && val) {
          shiftList.push({ machine: parts[0], shift_group: parts[1], work_date: parts[2], shift_type: val });
        }
      });
    }

    if (records.length === 0 && shiftList.length === 0) {
      showToast('ไม่พบรายการลงเวลาทำงานในเครื่องสำหรับซิงค์', 'warning');
      return false;
    }
    let ok = true;
    if (records.length > 0) ok = await syncBulkAttendance(records);
    if (shiftList.length > 0) await syncDailyShifts(shiftList);
    return ok;
  }

  /**
   * ซิงค์พนักงานทั้งหมดเข้าแท็บ "ระเบียนพนักงาน" ใน Google Sheet
   */
  async function syncAllEmployees() {
    if (!hasWebhook()) {
      alert('กรุณาบันทึก Webhook URL ก่อนทำการซิงค์');
      return false;
    }
    showToast('กำลังส่งข้อมูลพนักงานทั้งหมดเข้า Google Sheet...', 'info');
    
    let emps = [];
    try {
      const saved = localStorage.getItem('datamanbhs_attendance_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        emps = parsed.employees || [];
      }
    } catch(e) {}
    if (emps.length === 0 && window.DATAMANBHS_INITIAL) {
      emps = window.DATAMANBHS_INITIAL.employees || [];
    }

    const res = await postToWebhook({
      action: 'sync_all_employees',
      count: emps.length
    });

    if (res.success) {
      showToast('ซิงค์ข้อมูลพนักงานเข้า Google Sheet เรียบร้อยแล้ว ✅ (ดูที่แท็บ "ระเบียนพนักงาน")', 'success');
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          icon: 'success',
          title: 'ซิงค์ข้อมูลพนักงานสำเร็จ!',
          html: 'ข้อมูลพนักงานทั้งหมดถูกส่งเข้า Google Sheet แล้ว<br><span class="text-xs text-slate-500 mt-2 block">ใน Google Sheet ให้คลิกดูที่แท็บด้านล่างชื่อ <b>"ระเบียนพนักงาน"</b> (อยู่ทางซ้ายมือของแท็บ "บันทึกการทำงาน")</span>',
          confirmButtonColor: '#10b981'
        });
      }
    }
    return res.success;
  }

  /**
   * ดึงข้อมูลพนักงานและรูปภาพล่าสุดจาก Google Sheet โดยตรง (ผ่าน Gviz JSONP ไม่ติด CORS ทำงานได้ 100% ทุกเครื่อง)
   * และ fallback ไปที่ Webhook URL หากมี
   */
  const DEFAULT_SHEET_ID = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';
  const ANNUAL_HOLIDAYS_GID = '734199425';
  const DISCIPLINARY_GID = '1867848172';

  function parseAnnualHolidaysGvizTable(table) {
    const holidays = {};
    if (!table) return holidays;

    const THAI_MONTH_MAP = {
      'มกราคม': 1, 'ม.ค.': 1, 'ม.ค': 1,
      'กุมภาพันธ์': 2, 'ก.พ.': 2, 'ก.พ': 2,
      'มีนาคม': 3, 'มี.ค.': 3, 'มี.ค': 3,
      'เมษายน': 4, 'เม.ย.': 4, 'เม.ย': 4,
      'พฤษภาคม': 5, 'พ.ค.': 5, 'พ.ค': 5,
      'มิถุนายน': 6, 'มิ.ย.': 6, 'มิ.ย': 6,
      'กรกฎาคม': 7, 'ก.ค.': 7, 'ก.ค': 7,
      'สิงหาคม': 8, 'ส.ค.': 8, 'ส.ค': 8,
      'กันยายน': 9, 'ก.ย.': 9, 'ก.ย': 9,
      'ตุลาคม': 10, 'ต.ค.': 10, 'ต.ค': 10,
      'พฤศจิกายน': 11, 'พ.ย.': 11, 'พ.ย': 11,
      'ธันวาคม': 12, 'ธ.ค.': 12, 'ธ.ค': 12
    };
    const monthKeys = Object.keys(THAI_MONTH_MAP);
    const pad = n => String(n).padStart(2, '0');
    const toAdYear = (yNum) => {
      const n = parseInt(yNum, 10);
      if (!n || isNaN(n)) return null;
      return n >= 2400 ? n - 543 : n;
    };

    const cols = Array.isArray(table.cols) ? table.cols : [];
    const rows = Array.isArray(table.rows) ? table.rows : [];
    const colYearState = {};

    const parseRawText = (rawText, colIdx) => {
      const txt = String(rawText || '').trim();
      if (!txt) return;

      // ตรวจสอบหัวข้อปี เช่น "ปี 2569" หรือ "2026"
      const yearHeaderMatch = txt.match(/^(?:ปี\s*)?(2[05]\d{2})$/);
      if (yearHeaderMatch) {
        const ad = toAdYear(yearHeaderMatch[1]);
        if (ad) colYearState[colIdx] = ad;
        return;
      }

      const activeYear = colYearState[colIdx] || 2026;
      const lines = txt.split(/\r?\n/).map(s => s.trim()).filter(Boolean);

      // รูปแบบหลักจากชีต: บรรทัดแรกชื่อเดือน, บรรทัดถัดมาวันที่ (01..31), บรรทัดสุดท้ายชื่อวันหยุด
      if (lines.length >= 2) {
        const mKey = monthKeys.find(k => lines[0].includes(k));
        if (mKey) {
          const mo = THAI_MONTH_MAP[mKey];
          let dayNum = null;
          let nameParts = [];
          for (let i = 1; i < lines.length; i++) {
            const dMatch = lines[i].match(/^(\d{1,2})$/);
            if (dayNum === null && dMatch) {
              dayNum = parseInt(dMatch[1], 10);
            } else {
              const inlineDay = lines[i].match(/^(\d{1,2})\s+(.+)$/);
              if (dayNum === null && inlineDay) {
                dayNum = parseInt(inlineDay[1], 10);
                nameParts.push(inlineDay[2].trim());
              } else {
                nameParts.push(lines[i]);
              }
            }
          }
          if (dayNum >= 1 && dayNum <= 31) {
            const dateStr = `${activeYear}-${pad(mo)}-${pad(dayNum)}`;
            const holidayName = nameParts.join(' ').trim() || 'วันหยุดประจำปี';
            holidays[dateStr] = { date: dateStr, name: holidayName, source: 'sheet' };
            return;
          }
        }
      }

      // รูปแบบสำรองกรณีเขียนบรรทัดเดียว เช่น "YYYY-MM-DD ชื่อวันหยุด" หรือ "1 มกราคม 2569 วันขึ้นปีใหม่"
      const isoMatch = txt.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
      if (isoMatch) {
        const ad = toAdYear(isoMatch[1]) || activeYear;
        const dateStr = `${ad}-${pad(isoMatch[2])}-${pad(isoMatch[3])}`;
        const hName = txt.replace(isoMatch[0], '').trim() || 'วันหยุดประจำปี';
        holidays[dateStr] = { date: dateStr, name: hName, source: 'sheet' };
        return;
      }

      const dmyMatch = txt.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
      if (dmyMatch) {
        const ad = toAdYear(dmyMatch[3]) || activeYear;
        const dateStr = `${ad}-${pad(dmyMatch[2])}-${pad(dmyMatch[1])}`;
        const hName = txt.replace(dmyMatch[0], '').trim() || 'วันหยุดประจำปี';
        holidays[dateStr] = { date: dateStr, name: hName, source: 'sheet' };
        return;
      }

      const singleLineThai = txt.match(/^(\d{1,2})\s+([^\s\d]+)(?:\s+(2[05]\d{2}))?\s*(.*)$/);
      if (singleLineThai) {
        const mKey = monthKeys.find(k => singleLineThai[2].includes(k));
        if (mKey) {
          const dayNum = parseInt(singleLineThai[1], 10);
          const ad = (singleLineThai[3] ? toAdYear(singleLineThai[3]) : null) || activeYear;
          if (dayNum >= 1 && dayNum <= 31) {
            const dateStr = `${ad}-${pad(THAI_MONTH_MAP[mKey])}-${pad(dayNum)}`;
            const hName = (singleLineThai[4] || '').trim() || 'วันหยุดประจำปี';
            holidays[dateStr] = { date: dateStr, name: hName, source: 'sheet' };
          }
        }
      }
    };

    cols.forEach((col, cIdx) => {
      if (col && col.label) parseRawText(col.label, cIdx);
    });

    rows.forEach((row) => {
      const cells = Array.isArray(row.c) ? row.c : [];
      cells.forEach((cell, cIdx) => {
        if (!cell) return;
        const val = cell.f || cell.v;
        if (val !== null && val !== undefined) parseRawText(val, cIdx);
      });
    });

    return holidays;
  }

  function fetchAnnualHolidaysSheetDirectGviz() {
    return new Promise((resolve) => {
      const cbName = '__hol_gviz_cb_' + Math.random().toString(36).slice(2);
      const script = document.createElement('script');
      let done = false;
      const cleanup = () => {
        try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        resolve({ ok: false, holidays: {} });
      }, 10000);

      window[cbName] = function (resp) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        try {
          if (!resp || !resp.table) {
            resolve({ ok: false, holidays: {} });
            return;
          }
          const holidays = parseAnnualHolidaysGvizTable(resp.table);
          resolve({ ok: true, holidays });
        } catch (e) {
          resolve({ ok: false, holidays: {} });
        }
      };

      script.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        resolve({ ok: false, holidays: {} });
      };
      script.src = `https://docs.google.com/spreadsheets/d/${DEFAULT_SHEET_ID}/gviz/tq?tqx=responseHandler:${cbName}&gid=${ANNUAL_HOLIDAYS_GID}&_t=${Date.now()}`;
      document.head.appendChild(script);
    });
  }

  function mapDisciplinaryLevelFallback(labelOrCode) {
    const s = String(labelOrCode || '').trim();
    if (['behavior_note', 'verbal', 'written_1', 'written_2', 'suspension', 'termination'].includes(s)) return s;
    if (s.includes('พฤติกรรม')) return 'behavior_note';
    if (s.includes('วาจา')) return 'verbal';
    if (s.includes('ครั้งที่ 2') || s.includes('ขั้นสุดท้าย')) return 'written_2';
    if (s.includes('พักงาน')) return 'suspension';
    if (s.includes('เลิกจ้าง') || s.includes('พ้นสภาพ')) return 'termination';
    return 'written_1';
  }

  function mapDisciplinarySignFallback(val) {
    const s = String(val || '').trim();
    if (['signed', 'pending', 'refused'].includes(s)) return s;
    if (s.includes('รอ')) return 'pending';
    if (s.includes('ปฏิเสธ')) return 'refused';
    return 'signed';
  }

  function fetchDisciplinarySheetDirectGviz() {
    return new Promise((resolve) => {
      const cbName = '__disc_gviz_cb_' + Math.random().toString(36).slice(2);
      const script = document.createElement('script');
      let done = false;
      const cleanup = () => {
        try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        resolve({ ok: false, records: [] });
      }, 12000);

      window[cbName] = function (resp) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        try {
          if (!resp || !resp.table) {
            resolve({ ok: false, records: [] });
            return;
          }
          const rows = Array.isArray(resp.table.rows) ? resp.table.rows : [];
          const pad = n => String(n).padStart(2, '0');
          const cellVal = (c) => {
            if (!c || (c.v === null || c.v === undefined)) return '';
            if (typeof c.v === 'string' && c.v.startsWith('Date(')) {
              const m = c.v.match(/Date\((\d+),(\d+),(\d+)\)/);
              if (m) return `${m[1]}-${pad(parseInt(m[2], 10) + 1)}-${pad(parseInt(m[3], 10))}`;
            }
            return c.f ? String(c.f).trim() : String(c.v).trim();
          };
          const records = [];
          rows.forEach((row, idx) => {
            const c = row?.c || [];
            const id = cellVal(c[0]);
            const docNo = cellVal(c[1]);
            const empCode = cellVal(c[2]);
            if (!empCode || id === 'รหัสรายการ' || empCode === 'รหัสพนักงาน') return;
            const levelCode = mapDisciplinaryLevelFallback(cellVal(c[7]) || cellVal(c[8]));
            records.push({
              id: id || `disc_sheet_${idx + 2}`,
              doc_no: docNo,
              employee_code: empCode,
              employee_name: cellVal(c[3]),
              nickname: cellVal(c[4]),
              machine: cellVal(c[5]),
              shift: cellVal(c[6]),
              level: levelCode,
              suspension_days: levelCode === 'suspension' ? (parseInt(cellVal(c[9]), 10) || 0) : 0,
              incident_date: cellVal(c[10]),
              issued_date: cellVal(c[11]) || cellVal(c[10]),
              category: cellVal(c[13]) || 'อื่นๆ',
              details: cellVal(c[14]),
              action_note: cellVal(c[15]),
              issuer: cellVal(c[16]) || 'หัวหน้าแผนก',
              sign_status: mapDisciplinarySignFallback(cellVal(c[17])),
              attachment: cellVal(c[18]),
              updated_at: cellVal(c[19])
            });
          });
          resolve({ ok: true, records });
        } catch (e) {
          resolve({ ok: false, records: [] });
        }
      };

      script.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        resolve({ ok: false, records: [] });
      };
      script.src = `https://docs.google.com/spreadsheets/d/${DEFAULT_SHEET_ID}/gviz/tq?tqx=responseHandler:${cbName}&gid=${DISCIPLINARY_GID}&_t=${Date.now()}`;
      document.head.appendChild(script);
    });
  }

  async function pullDisciplinaryFromSheet(showNotification = false, options = {}) {
    if (options.isBackgroundPoll && (pendingWrites > 0 || (Date.now() - lastWriteTs < 6500))) {
      return { ok: false, skipped: true, records: [] };
    }
    const res = await fetchDisciplinarySheetDirectGviz();
    if (!res.ok) {
      if (showNotification) showToast('ไม่สามารถดึงข้อมูลชีต Disciplinary ได้', 'warning');
      return { ok: false, records: [] };
    }
    const sorted = [...res.records].sort((a, b) => {
      const dA = a.issued_date || a.incident_date || '';
      const dB = b.issued_date || b.incident_date || '';
      return dB.localeCompare(dA) || String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
    });
    let existingLocal = [];
    try {
      const raw = localStorage.getItem('datamanbhs_disciplinary_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) existingLocal = parsed;
      }
    } catch (e) {}

    if (sorted.length > 0 || existingLocal.length === 0 || options.allowEmptyOverwrite) {
      try {
        localStorage.setItem('datamanbhs_disciplinary_v1', JSON.stringify(sorted));
      } catch (e) {}
    } else {
      sorted.push(...existingLocal);
    }
    window.dispatchEvent(new CustomEvent('google-sheet-disciplinary-synced', {
      detail: { count: sorted.length, fromSheetCount: res.records.length, timestamp: new Date().toISOString() }
    }));
    if (showNotification) {
      showToast(`ซิงค์ประวัติใบเตือนจาก Google Sheet (${res.records.length} รายการ) สำเร็จ ✅`, 'success');
    }
    return { ok: true, records: sorted, fromSheetCount: res.records.length };
  }

  function fetchEmployeesSheetDirectGviz() {
    return new Promise((resolve) => {
      const cbName = '__emp_gviz_cb_' + Math.random().toString(36).slice(2);
      const script = document.createElement('script');
      let done = false;
      const cleanup = () => {
        try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        resolve(null);
      }, 10000);

      window[cbName] = function (resp) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        if (!resp || !resp.table || !Array.isArray(resp.table.rows)) {
          resolve(null);
          return;
        }
        const emps = [];
        resp.table.rows.forEach((r) => {
          const c = r.c || [];
          const code = String(c[0]?.f || c[0]?.v || '').trim();
          if (!code || !/\d/.test(code)) return;
          emps.push({
            employee_code: code,
            title: String(c[1]?.v || '').trim(),
            first_name: String(c[2]?.v || '').trim(),
            last_name: String(c[3]?.v || '').trim(),
            nickname: String(c[4]?.v || '').trim(),
            machine: String(c[5]?.v || '').trim(),
            shift: String(c[6]?.v || '').trim(),
            station: String(c[7]?.v || '').trim(),
            position: String(c[8]?.v || '').trim(),
            start_date: String(c[9]?.f || c[9]?.v || '').trim(),
            birth_date: String(c[10]?.f || c[10]?.v || '').trim(),
            phone: String(c[11]?.f || c[11]?.v || '').trim(),
            probation_status: String(c[12]?.v || 'passed').trim(),
            status: String(c[13]?.v || 'active').trim(),
            avatar: String(c[14]?.v || '').trim(),
            resigned_date: String(c[15]?.f || c[15]?.v || '').trim(),
            notes: String(c[16]?.v || '').trim()
          });
        });
        resolve(emps.length > 0 ? { success: true, employees: emps } : null);
      };

      script.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        resolve(null);
      };
      script.src = `https://docs.google.com/spreadsheets/d/${DEFAULT_SHEET_ID}/gviz/tq?tqx=responseHandler:${cbName}&sheet=Employees&_t=${Date.now()}`;
      document.head.appendChild(script);
    });
  }

  function mapThaiStatusToKey(label) {
    const s = String(label || '').trim().toLowerCase();
    if (!s) return null;
    if (s === 'present' || s === 'มา' || s.includes('มาทำงานปกติ')) return 'present';
    if (s === 'holiday_work' || s.includes('มา(หยุด)') || s.includes('มาทำงานวันหยุด')) return 'holiday_work';
    if (s === 'sick_leave' || s.includes('ลาป่วย')) return 'sick_leave';
    if (s === 'annual_leave' || s.includes('พักร้อน')) return 'annual_leave';
    if (s === 'business_leave' || s === 'personal_leave' || s.includes('ลากิจ')) return 'business_leave';
    if (s === 'absent' || s.includes('ขาด')) return 'absent';
    if (s === 'late' || s.includes('มาสาย')) return 'late';
    if (s === 'annual_holiday' || s.includes('วันหยุดประจำปี') || s.includes('หยุดประจำปี') || s.includes('นักขัตฤกษ์')) return 'annual_holiday';
    if (s === 'holiday' || s.includes('วันหยุด')) return 'holiday';
    if (s === 'ordination_leave' || s.includes('ลาบวช')) return 'ordination_leave';
    if (s === 'caregiver_leave' || s.includes('เฝ้าไข้')) return 'caregiver_leave';
    if (s === 'maternity_leave' || s.includes('ลาคลอด')) return 'maternity_leave';
    if (s === 'other_leave' || s.includes('ลาอื่นๆ')) return 'other_leave';
    return s;
  }

  function normalizeShiftTypeLabel(val) {
    const raw = String(val || '').trim();
    if (!raw) return '';
    if (raw.includes('เช้า')) return 'เช้า';
    if (raw.includes('ดึก')) return 'ดึก';
    if (raw.toUpperCase() === 'PM' || raw.toUpperCase().includes('PM')) return 'PM';
    return '';
  }

  function fetchAttendanceSheetDirectGviz() {
    return new Promise((resolve) => {
      const cbName = '__att_gviz_cb_' + Math.random().toString(36).slice(2);
      const script = document.createElement('script');
      let done = false;
      const cleanup = () => {
        try { delete window[cbName]; } catch (e) { window[cbName] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        resolve({ ok: false, rows: [], dailyShifts: {} });
      }, 18000);

      window[cbName] = function (resp) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        try {
          if (!resp || !resp.table) {
            resolve({ ok: false, rows: [], dailyShifts: {} });
            return;
          }
          const cols = Array.isArray(resp.table.cols) ? resp.table.cols : [];
          const colIdxById = {};
          cols.forEach((col, idx) => {
            if (col && col.id) colIdxById[String(col.id).trim().toUpperCase()] = idx;
          });
          const isNarrow = cols.length > 0 && cols.length <= 9;
          const idxDate = colIdxById.A !== undefined ? colIdxById.A : 0;
          const idxCode = colIdxById.B !== undefined ? colIdxById.B : 1;
          const idxMach = colIdxById.E !== undefined ? colIdxById.E : (isNarrow ? 2 : 4);
          const idxShft = colIdxById.F !== undefined ? colIdxById.F : (isNarrow ? 3 : 5);
          const idxStat = colIdxById.H !== undefined ? colIdxById.H : (isNarrow ? 4 : 7);
          const idxDays = colIdxById.I !== undefined ? colIdxById.I : (isNarrow ? 5 : 8);
          const idxRem  = colIdxById.J !== undefined ? colIdxById.J : (isNarrow ? 6 : 9);
          const idxType = colIdxById.L !== undefined ? colIdxById.L : (isNarrow ? 7 : 11);

          const rows = Array.isArray(resp.table.rows) ? resp.table.rows : [];
          const pad = n => String(n).padStart(2, '0');
          const cellVal = (c) => {
            if (!c || (c.v === null || c.v === undefined)) return '';
            if (typeof c.v === 'string' && c.v.startsWith('Date(')) {
              const m = c.v.match(/Date\((\d+),(\d+),(\d+)\)/);
              if (m) return `${m[1]}-${pad(parseInt(m[2], 10) + 1)}-${pad(parseInt(m[3], 10))}`;
            }
            return c.f ? String(c.f).trim() : String(c.v).trim();
          };
          const dedupMap = {};
          const dailyShifts = {};
          rows.forEach((row) => {
            const cells = row.c || [];
            const workDate = cellVal(cells[idxDate]);
            const empCode = cellVal(cells[idxCode]);
            if (!workDate || !empCode || workDate === 'วันที่' || empCode === 'รหัสพนักงาน') return;
            const machine = cellVal(cells[idxMach]).toUpperCase();
            const shiftGrp = cellVal(cells[idxShft]).toUpperCase();
            const shiftType = normalizeShiftTypeLabel(cellVal(cells[idxType]));
            if (machine && shiftGrp && shiftType) {
              dailyShifts[`${machine}_${shiftGrp}_${workDate}`] = shiftType;
            }
            const rawStatus = cellVal(cells[idxStat]);
            if (empCode.toUpperCase().startsWith('SHIFT_') || rawStatus === 'ตารางกะทำงาน') return;
            const statusKey = mapThaiStatusToKey(rawStatus);
            if (!statusKey) return;
            const daysCnt = parseFloat(cellVal(cells[idxDays])) || 1.0;
            const remarks = cellVal(cells[idxRem]) || '';
            // เก็บแถวล่าสุดเสมอเมื่อเจอวันที่ + รหัสพนักงานเดียวกัน
            dedupMap[`${workDate}_${empCode}`] = {
              work_date: workDate,
              employee_code: empCode,
              status: statusKey,
              days_count: daysCnt,
              remarks: remarks
            };
          });
          resolve({ ok: true, rows: Object.values(dedupMap), dailyShifts });
        } catch (e) {
          resolve({ ok: false, rows: [], dailyShifts: {} });
        }
      };

      script.onerror = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        cleanup();
        resolve({ ok: false, rows: [], dailyShifts: {} });
      };
      script.src = `https://docs.google.com/spreadsheets/d/${DEFAULT_SHEET_ID}/gviz/tq?tqx=responseHandler:${cbName}&gid=601122949&tq=${encodeURIComponent('select A,B,E,F,H,I,J,L')}&_t=${Date.now()}`;
      document.head.appendChild(script);
    });
  }

  async function pullDataFromSheet(showNotification = false, options = {}) {
    if (pullInFlight) return pullInFlight;
    const run = (async () => {
    try {
      if (options.isBackgroundPoll && (pendingWrites > 0 || (Date.now() - lastWriteTs < 6500))) {
        return false;
      }

      if (showNotification) {
        showToast('กำลังดึงข้อมูลล่าสุดจาก Google Sheet...', 'info');
      }
      // 1. ดึงตรงจากแท็บ Employees, Attendance และ วันหยุดประจำปี ของ Google Sheet ทันที
      const [empData, attRes, holRes] = await Promise.all([
        fetchEmployeesSheetDirectGviz(),
        fetchAttendanceSheetDirectGviz(),
        fetchAnnualHolidaysSheetDirectGviz()
      ]);
      let data = empData;
      let hasAuthoritativeAttendance = false;
      let sheetAttendanceRows = [];

      if (attRes && attRes.ok) {
        hasAuthoritativeAttendance = true;
        sheetAttendanceRows = attRes.rows || [];
      }

      // 2. หากดึงตรงไม่ได้ ค่อยลองดึงผ่าน Webhook URL
      if (!data) {
        const url = getWebhookUrl();
        if (url) {
          const res = await fetch(url);
          if (res.ok) {
            data = await res.json();
            if (data && Array.isArray(data.attendance)) {
              hasAuthoritativeAttendance = true;
              sheetAttendanceRows = data.attendance;
            }
          }
        }
      }

      if (data && data.success && Array.isArray(data.employees) && data.employees.length > 0) {
        let store = {};
        try {
          const raw = localStorage.getItem('datamanbhs_attendance_v1');
          if (raw) store = JSON.parse(raw);
        } catch(e) {}
        
        const initEmps = (window.DATAMANBHS_INITIAL && Array.isArray(window.DATAMANBHS_INITIAL.employees)) ? window.DATAMANBHS_INITIAL.employees : [];
        const existingEmps = (Array.isArray(store.employees) && store.employees.length > 0) ? store.employees : initEmps;

        // ฟังก์ชันล้างฟอร์แมตวันที่ให้เป็น YYYY-MM-DD มาตรฐาน ป้องกันช่อง date input ว่างเปล่า และตัด T17:00:00.000Z
        function cleanDateStr(val) {
          if (!val) return '';
          if (typeof val === 'string') {
            const trimmed = val.trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
            if (trimmed.includes('T')) {
              const d = new Date(trimmed);
              if (!isNaN(d.getTime())) {
                const thTime = new Date(d.getTime() + 7 * 3600 * 1000);
                const y = thTime.getUTCFullYear();
                const mo = String(thTime.getUTCMonth() + 1).padStart(2, '0');
                const da = String(thTime.getUTCDate()).padStart(2, '0');
                return `${y}-${mo}-${da}`;
              }
            }
            const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
            if (m) return `${m[1]}-${m[2]}-${m[3]}`;
          }
          try {
            const d = new Date(val);
            if (!isNaN(d.getTime())) {
              const y = d.getFullYear();
              const mo = String(d.getMonth() + 1).padStart(2, '0');
              const da = String(d.getDate()).padStart(2, '0');
              if (y >= 1940 && y <= 2100) return `${y}-${mo}-${da}`;
            }
          } catch(e) {}
          return String(val || '');
        }

        // รวมข้อมูลพนักงานจาก Google Sheet เท่านั้น (รักษา id และทักษะเดิมตาม employee_code)
        store.employees = data.employees.map(newEmp => {
          const codeStr = String(newEmp.employee_code || '').trim();
          const exist = existingEmps.find(o => String(o.employee_code || '').trim() === codeStr);
          const master = initEmps.find(o => String(o.employee_code || '').trim() === codeStr);
          const sDate = cleanDateStr(newEmp.start_date) || cleanDateStr(exist?.start_date) || cleanDateStr(master?.start_date);
          const bDate = cleanDateStr(newEmp.birth_date) || cleanDateStr(exist?.birth_date) || cleanDateStr(master?.birth_date);
          const rDate = cleanDateStr(newEmp.resigned_date) || cleanDateStr(exist?.resigned_date);
          return {
            ...(master || {}),
            ...(exist || {}),
            ...newEmp,
            start_date: sDate,
            birth_date: bDate,
            resigned_date: rDate,
            id: master ? master.id : (exist ? exist.id : (parseInt(codeStr) || Math.floor(Math.random() * 100000)))
          };
        });

        if (hasAuthoritativeAttendance) {
          const codeToId = {};
          (store.employees || []).forEach(e => {
            if (e && e.employee_code) codeToId[String(e.employee_code).trim()] = e.id;
          });
          // สร้าง Map ใหม่จากข้อมูลที่มีอยู่ใน Google Sheet เท่านั้น (ไม่รวมข้อมูลเก่าที่ถูกลบออกไปแล้ว)
          const attMap = {};
          sheetAttendanceRows.forEach(r => {
            if (!r || !r.work_date) return;
            const eid = r.employee_id || codeToId[String(r.employee_code || '').trim()];
            if (!eid) return;
            const key = `${eid}_${r.work_date}`;
            attMap[key] = {
              employee_id: eid,
              work_date: r.work_date,
              status: mapThaiStatusToKey(r.status) || r.status,
              days_count: parseFloat(r.days_count || 1.0),
              remarks: r.remarks || ''
            };
          });
          store.attendance = attMap;
        }

        if (holRes && holRes.ok && holRes.holidays && Object.keys(holRes.holidays).length > 0) {
          store.annual_holidays = holRes.holidays;
        }

        const sheetDailyShifts = (attRes && attRes.ok && attRes.dailyShifts)
          ? attRes.dailyShifts
          : (data && data.daily_shifts && typeof data.daily_shifts === 'object' ? data.daily_shifts : {});
        const mergedShifts = (store.dailyShifts && typeof store.dailyShifts === 'object' && !Array.isArray(store.dailyShifts))
          ? { ...store.dailyShifts }
          : {};
        if (store.daily_shifts && typeof store.daily_shifts === 'object' && !Array.isArray(store.daily_shifts)) {
          Object.assign(mergedShifts, store.daily_shifts);
        }
        Object.entries(sheetDailyShifts).forEach(([k, v]) => {
          if (v) mergedShifts[k] = v;
        });
        store.dailyShifts = mergedShifts;
        store.daily_shifts = mergedShifts;

        const nowIso = new Date().toISOString();
        store.synced_from_sheet = true;
        store.last_sheet_sync = nowIso;

        const computeLightweightSignature = (emps, attObj, holObj, dsObj) => {
          let sig = `e:${emps.length}|`;
          for (let i = 0; i < emps.length; i++) {
            const e = emps[i];
            sig += `${e.employee_code || ''}:${e.status || ''}:${e.machine || ''}:${e.shift || ''};`;
          }
          const attKeys = Object.keys(attObj);
          let hash = attKeys.length;
          for (let i = 0; i < attKeys.length; i++) {
            const k = attKeys[i];
            const v = attObj[k];
            const s = `${k}=${v.status || ''}:${v.days_count || 1}:${v.remarks || ''}`;
            for (let j = 0; j < s.length; j++) {
              hash = ((hash << 5) - hash + s.charCodeAt(j)) | 0;
            }
          }
          const holKeys = Object.keys(holObj).sort();
          const dsKeys = Object.keys(dsObj).sort();
          let dsHash = dsKeys.length;
          for (let i = 0; i < dsKeys.length; i++) {
            const dk = dsKeys[i];
            const ds = `${dk}=${dsObj[dk]}`;
            for (let j = 0; j < ds.length; j++) {
              dsHash = ((dsHash << 5) - dsHash + ds.charCodeAt(j)) | 0;
            }
          }
          return `${sig}|a:${attKeys.length}:${hash}|h:${holKeys.join(',')}|ds:${dsKeys.length}:${dsHash}`;
        };

        const nextHash = computeLightweightSignature(
          store.employees,
          store.attendance || {},
          store.annual_holidays || {},
          store.dailyShifts || {}
        );
        const changed = (nextHash !== lastSnapshotHash);
        lastSnapshotHash = nextHash;

        const serializedStore = JSON.stringify(store);
        try {
          localStorage.setItem('datamanbhs_attendance_v1', serializedStore);
        } catch (storageErr) {
          try {
            localStorage.removeItem('pd_ot_multi_raw_cache_v1');
            localStorage.setItem('datamanbhs_attendance_v1', serializedStore);
          } catch (retryErr) {
            console.warn('localStorage quota warning:', retryErr);
          }
        }
        try { localStorage.setItem(LAST_SYNC_KEY, nowIso); } catch (e) {}
        updateBadges();

        // บันทึกลง PHP/Render API เฉพาะเมื่อรันบนโฮสต์ที่รองรับ .php (ข้ามบน GitHub Pages / file://)
        const isStaticHosted = typeof location !== 'undefined' && (location.hostname.endsWith('github.io') || location.protocol === 'file:');
        if (!isStaticHosted) {
          try {
            fetch('employees_api.php', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'save_all',
                employees: store.employees,
                attendance: store.attendance,
                daily_shifts: store.dailyShifts || {},
                annual_holidays: store.annual_holidays || {},
                custom_holidays: store.custom_holidays || {}
              })
            }).catch(() => {});
          } catch(e) {}
        }

        window.dispatchEvent(new CustomEvent('google-sheet-synced', {
          detail: {
            changed,
            employeesCount: store.employees.length,
            attendanceCount: Object.keys(store.attendance || {}).length,
            timestamp: store.last_sheet_sync
          }
        }));

        if (options.notifyCallback && typeof liveSyncCallback === 'function' && (changed || !options.isBackgroundPoll)) {
          if (options.isBackgroundPoll && isAnyEditModalOpen()) {
            pendingUiRefreshAfterModal = true;
          } else {
            try { liveSyncCallback(store); } catch(e) { console.warn(e); }
          }
        }

        if (showNotification) {
          showToast('ดึงข้อมูลพนักงานและรูปภาพล่าสุดเรียบร้อย ✅', 'success');
        }
        return true;
      }
    } catch (err) {
      console.warn('GoogleSheetSync pull warning:', err);
    }
    return false;
    })();
    pullInFlight = run;
    try {
      return await run;
    } finally {
      pullInFlight = null;
    }
  }

  /**
   * แสดง Toast Notification สวยงาม (ใช้ ActionToast กลางของระบบเป็นหลัก)
   */
  function showToast(message, type = 'info') {
    if (typeof window !== 'undefined' && window.ActionToast && typeof window.ActionToast.show === 'function') {
      window.ActionToast.show(String(message || ''), 'Google Sheet Live Sync', type);
      return;
    }
    let toastContainer = document.getElementById('gs-toast-container');
    if (!toastContainer) {
      toastContainer = document.createElement('div');
      toastContainer.id = 'gs-toast-container';
      toastContainer.className = 'fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none';
      document.body.appendChild(toastContainer);
    }

    const toast = document.createElement('div');
    const colors = {
      success: 'bg-emerald-600 text-white border-emerald-700',
      info: 'bg-indigo-600 text-white border-indigo-700',
      warning: 'bg-amber-600 text-white border-amber-700',
      error: 'bg-rose-600 text-white border-rose-700'
    };
    const icons = {
      success: 'fa-check-circle',
      info: 'fa-circle-info',
      warning: 'fa-triangle-exclamation',
      error: 'fa-circle-xmark'
    };

    toast.className = `flex items-center gap-2.5 px-4 py-3 rounded-xl shadow-lg border text-sm font-bold pointer-events-auto transform transition-all duration-300 translate-y-2 opacity-0 ${colors[type] || colors.info}`;
    toast.innerHTML = `<i class="fa-solid ${icons[type] || icons.info}"></i> <span>${message}</span>`;
    toastContainer.appendChild(toast);

    requestAnimationFrame(() => {
      toast.classList.remove('translate-y-2', 'opacity-0');
    });

    setTimeout(() => {
      toast.classList.add('opacity-0', 'translate-y-2');
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  /**
   * เปิด Modal ตั้งค่าการเชื่อมต่อ Google Sheet
   */
  function openSettingsModal() {
    let modal = document.getElementById('gs-sync-settings-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'gs-sync-settings-modal';
      modal.className = 'fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4';
      document.body.appendChild(modal);
    }

    const currentUrl = getWebhookUrl();
    const lastSync = localStorage.getItem(LAST_SYNC_KEY);
    const lastSyncText = lastSync ? new Date(lastSync).toLocaleString('th-TH') : 'ยังไม่มีการซิงค์';
    const isConnected = hasWebhook();

    modal.innerHTML = `
      <div class="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        <!-- Header -->
        <div class="px-6 py-4 bg-gradient-to-r from-emerald-600 to-teal-700 text-white flex justify-between items-center">
          <div class="flex items-center gap-3">
            <span class="w-10 h-10 rounded-xl bg-white/20 flex items-center justify-center text-xl">
              <i class="fa-solid fa-file-excel"></i>
            </span>
            <div>
              <h3 class="font-black text-lg">ตั้งค่าเชื่อมต่อ Google Sheet</h3>
              <p class="text-xs text-emerald-100 font-medium">ระเบียนพนักงาน & บันทึกการทำงานฝ่ายผลิต PD</p>
            </div>
          </div>
          <button onclick="GoogleSheetSync.closeSettingsModal()" class="text-white/80 hover:text-white text-xl p-1">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>

        <!-- Body -->
        <div class="p-6 space-y-5 overflow-y-auto">
          <!-- Status Banner -->
          <div class="flex items-center gap-3 p-3.5 rounded-xl border ${isConnected ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-amber-50 border-amber-200 text-amber-800'}">
            <i class="fa-solid ${isConnected ? 'fa-circle-check text-emerald-600' : 'fa-triangle-exclamation text-amber-600'} text-2xl"></i>
            <div class="flex-1">
              <p class="font-black text-sm">${isConnected ? 'เชื่อมต่อ Google Sheet แล้ว ✅' : 'ยังไม่ได้เชื่อมต่อ Google Sheet'}</p>
              <p class="text-xs ${isConnected ? 'text-emerald-700' : 'text-amber-700'}">
                ${isConnected ? `ซิงค์ล่าสุดเมื่อ: ${lastSyncText}` : 'ข้อมูลจะถูกบันทึกในเบราว์เซอร์เครื่องนี้เท่านั้น (LocalStorage)'}
              </p>
            </div>
          </div>

          ${isConnected ? `
            <div class="p-3 bg-emerald-50/70 border border-emerald-300 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
              <div>
                <p class="text-xs text-emerald-950 font-bold"><i class="fa-solid fa-arrows-rotate text-emerald-600 mr-1"></i> ซิงค์รับ-ส่งข้อมูลกับ Google Sheet:</p>
                <p class="text-[11px] text-emerald-800">ส่งข้อมูลพนักงานขึ้นชีต หรือดึงข้อมูลล่าสุดจากชีตลงเครื่อง</p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <button onclick="GoogleSheetSync.pullDataFromSheet(true).then(() => { if(typeof renderEmployees==='function') renderEmployees(); })" type="button" class="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer shrink-0">
                  <i class="fa-solid fa-cloud-arrow-down"></i> ดึงจากชีต
                </button>
                <button onclick="GoogleSheetSync.syncAvatarLinksFromDrive()" type="button" class="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-black text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer shrink-0" title="ผูกลิงก์รูปพนักงานจาก Google Drive ลงในชีต">
                  <i class="fa-solid fa-image"></i> ผูกลิงก์รูป Drive
                </button>
                <button onclick="GoogleSheetSync.repairSheet()" type="button" class="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer shrink-0" title="กู้คืนวันเริ่มงาน/วันเกิด และรูปภาพใน Google Sheet">
                  <i class="fa-solid fa-wrench"></i> กู้คืนประวัติในชีต
                </button>
                <button onclick="GoogleSheetSync.syncAllLocalAttendance()" type="button" class="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-black text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer shrink-0" title="ส่งบันทึกเวลาทำงานทั้งหมดในเครื่องขึ้นแท็บ Attendance (เขียนทับไม่ซ้ำ)">
                  <i class="fa-solid fa-calendar-check"></i> ซิงค์เวลาทำงานขึ้นชีต
                </button>
                <button onclick="GoogleSheetSync.syncAllEmployees()" type="button" class="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer shrink-0">
                  <i class="fa-solid fa-bolt"></i> ซิงค์ 41 คนขึ้นชีต
                </button>
              </div>
            </div>
          ` : ''}

          <!-- Input Webhook URL -->
          <div class="space-y-1.5">
            <label class="block text-xs font-black text-slate-700 uppercase tracking-wider">
              Google Apps Script Web App URL
            </label>
            <input id="gs-webhook-input" type="url" value="${currentUrl}" placeholder="https://script.google.com/macros/s/.../exec"
              class="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-slate-50">
            <p class="text-[11px] text-rose-600 font-bold">
              * สำคัญมาก: ตอน Deploy ใน Google Apps Script ต้องตั้งค่า <u>"ผู้มีสิทธิ์เข้าถึง (Who has access)" เป็น "ทุกคน (Anyone)"</u> และกดปุ่ม "คัดลอก" ใต้ช่อง เว็บแอป URL มาวาง
            </p>
          </div>

          <!-- Instructions Box -->
          <div class="bg-slate-50 p-4 rounded-xl border border-slate-200 text-xs text-slate-600 space-y-2">
            <p class="font-bold text-slate-800 flex items-center gap-1.5">
              <i class="fa-solid fa-circle-question text-emerald-600"></i> ขั้นตอนการเชื่อมต่อง่ายๆ:
            </p>
            <ol class="list-decimal list-inside space-y-1 pl-1 text-[11px] leading-relaxed">
              <li>เปิด Google Sheet ของคุณ > ไปที่เมนู <b>"ส่วนขยาย" (Extensions) > "Apps Script"</b></li>
              <li>คัดลอกโค้ดจากไฟล์ <code>google_apps_script_attendance.js</code> ในระบบไปวางทั้งหมด</li>
              <li>กด <b>"การทำให้ใช้งานได้" (Deploy) > "จัดการการทำให้ใช้งานได้"</b> หรือ "การทำให้ใช้งานได้รายการใหม่"</li>
              <li>เลือกประเภท <b>"เว็บแอป" (Web app)</b>:
                <ul class="list-disc list-inside pl-3 text-slate-700 font-semibold">
                  <li>ดำเนินการในฐานะ (Execute as): <b>ฉัน (Me)</b></li>
                  <li>ผู้มีสิทธิ์เข้าถึง (Who has access): <b class="text-rose-600">ทุกคน (Anyone)</b> *(ห้ามเลือกฉันเท่านั้น)*</li>
                </ul>
              </li>
              <li>กดปุ่ม <b>"คัดลอก"</b> ใต้ช่อง <b>"เว็บแอป URL"</b> แล้วนำ URL ตัวเต็มมาวางในช่องด้านบน</li>
            </ol>
          </div>

          <!-- Direct Download CSV fallback -->
          <div class="pt-2 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
            <span class="text-slate-500 font-medium">หรือนำเข้าไฟล์ CSV โดยตรง:</span>
            <div class="flex items-center gap-2">
              <a href="assets/data/ระเบียนพนักงาน_datamanbhs.csv" download class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold border border-slate-300">
                <i class="fa-solid fa-download text-xs text-emerald-600"></i> พนักงาน (41 คน)
              </a>
              <a href="assets/data/บันทึกการทำงาน_datamanbhs.csv" download class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold border border-slate-300">
                <i class="fa-solid fa-download text-xs text-emerald-600"></i> บันทึกงาน (195 แถว)
              </a>
            </div>
          </div>
        </div>

        <!-- Footer -->
        <div class="px-6 py-3.5 bg-slate-100 border-t border-slate-200 flex justify-between items-center gap-2">
          ${isConnected ? `
            <button onclick="GoogleSheetSync.disconnect()" type="button" class="text-xs text-rose-600 hover:text-rose-700 font-bold">
              <i class="fa-solid fa-link-slash mr-1"></i> ยกเลิกการเชื่อมต่อ
            </button>
          ` : `<div></div>`}
          <div class="flex items-center gap-2">
            <button onclick="GoogleSheetSync.closeSettingsModal()" type="button" class="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-200">
              ยกเลิก
            </button>
            <button onclick="GoogleSheetSync.saveModalSettings()" type="button" class="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs">
              <i class="fa-solid fa-floppy-disk mr-1"></i> บันทึก URL
            </button>
          </div>
        </div>
      </div>
    `;

    modal.classList.remove('hidden');
  }

  function closeSettingsModal() {
    const modal = document.getElementById('gs-sync-settings-modal');
    if (modal) modal.classList.add('hidden');
  }

  function saveModalSettings() {
    const input = document.getElementById('gs-webhook-input');
    if (!input) return;
    const url = input.value.trim();
    if (url && !url.startsWith('https://script.google.com/')) {
      alert('กรุณากรอก URL ที่ขึ้นต้นด้วย https://script.google.com/macros/s/.../exec');
      return;
    }
    setWebhookUrl(url);
    closeSettingsModal();
    showToast(url ? 'บันทึกการเชื่อมต่อ Google Sheet เรียบร้อยแล้ว ✅' : 'ลบการเชื่อมต่อแล้ว', 'success');
    updateBadges();
  }

  function disconnect() {
    if (confirm('คุณต้องการยกเลิกการเชื่อมต่อ Google Sheet หรือไม่?')) {
      setWebhookUrl('');
      closeSettingsModal();
      showToast('ยกเลิกการเชื่อมต่อ Google Sheet แล้ว', 'info');
      updateBadges();
    }
  }

  function updateBadges() {
    const badges = document.querySelectorAll('.gs-sync-badge-target');
    const isConn = hasWebhook();
    let timeText = '';
    try {
      const lastIso = localStorage.getItem(LAST_SYNC_KEY);
      if (lastIso) {
        const d = new Date(lastIso);
        if (!isNaN(d.getTime())) {
          timeText = d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        }
      }
    } catch (e) {}
    badges.forEach(b => {
      b.innerHTML = isConn 
        ? `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-emerald-100 text-emerald-800 border border-emerald-300 shadow-2xs cursor-pointer hover:bg-emerald-200 transition" onclick="GoogleSheetSync.openSettingsModal()" title="คลิกเพื่อตั้งค่า Google Sheet (ซิงค์อัตโนมัติตลอดเวลา)"><span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span> Google Sheet: Live${timeText ? ` (${timeText})` : ''}</span>`
        : `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-300 shadow-2xs cursor-pointer hover:bg-slate-200 transition" onclick="GoogleSheetSync.openSettingsModal()" title="คลิกเพื่อเชื่อมต่อ Google Sheet"><i class="fa-solid fa-cloud-arrow-up text-slate-400"></i> เชื่อมต่อ Google Sheet</span>`;
    });
  }

  function stopLiveSync() {
    if (liveSyncTimer) {
      clearInterval(liveSyncTimer);
      liveSyncTimer = null;
    }
    if (modalWatchTimer) {
      clearInterval(modalWatchTimer);
      modalWatchTimer = null;
    }
  }

  function startLiveSync(onDataUpdated, intervalMs = 60000) {
    if (typeof onDataUpdated === 'function') {
      liveSyncCallback = onDataUpdated;
    }
    stopLiveSync();

    let hasWarmCache = false;
    try {
      const cachedRaw = localStorage.getItem('datamanbhs_attendance_v1');
      if (cachedRaw) {
        const cachedStore = JSON.parse(cachedRaw);
        const empOk = Array.isArray(cachedStore?.employees) && cachedStore.employees.length > 0;
        const attOk = cachedStore?.attendance && Object.keys(cachedStore.attendance).length > 0;
        if (cachedStore?.synced_from_sheet === true && empOk && attOk) {
          hasWarmCache = true;
        }
      }
    } catch (e) {}

    if (hasWarmCache) {
      setTimeout(() => {
        if (window.LiveSyncSplash) window.LiveSyncSplash.complete('โหลดข้อมูลพร้อมใช้งานแล้ว (กำลังซิงค์สดเบื้องหลัง...)');
      }, 40);
    }

    // ดึงข้อมูลสดจาก Google Sheet ทันที (หากยังไม่มีแคช ให้รอจนเสร็จแล้วค่อยปิดหน้า Loading)
    pullDataFromSheet(false, { isBackgroundPoll: hasWarmCache, notifyCallback: true }).finally(() => {
      if (!hasWarmCache && window.LiveSyncSplash) window.LiveSyncSplash.complete();
    });

    // ดึงข้อมูลซ้ำอัตโนมัติตามช่วงเวลา (เฉพาะตอนแท็บเปิดอยู่และไม่ได้ค้าง Modal)
    liveSyncTimer = setInterval(() => {
      if (!document.hidden) {
        pullDataFromSheet(false, { isBackgroundPoll: true, notifyCallback: true });
      }
    }, Math.max(45000, Number(intervalMs) || 60000));

    // เมื่อปิด Modal แล้ว ให้รีเฟรช UI ตามข้อมูลใหม่ที่พักไว้ทันที
    modalWatchTimer = setInterval(() => {
      if (pendingUiRefreshAfterModal && !isAnyEditModalOpen()) {
        pendingUiRefreshAfterModal = false;
        if (typeof liveSyncCallback === 'function') {
          try { liveSyncCallback(); } catch (e) {}
        }
      }
    }, 1500);

    if (!liveSyncBound) {
      liveSyncBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && Date.now() - lastFocusPullTs > 20000) {
          lastFocusPullTs = Date.now();
          pullDataFromSheet(false, { isBackgroundPoll: true, notifyCallback: true });
        }
      });
      window.addEventListener('focus', () => {
        if (Date.now() - lastFocusPullTs > 20000) {
          lastFocusPullTs = Date.now();
          pullDataFromSheet(false, { isBackgroundPoll: true, notifyCallback: true });
        }
      });
      window.addEventListener('storage', (ev) => {
        if (ev.key === 'datamanbhs_attendance_v1' && !isAnyEditModalOpen() && typeof liveSyncCallback === 'function') {
          try { liveSyncCallback(); } catch (e) {}
        }
      });
    }
  }

  // Initial badge update on load
  document.addEventListener('DOMContentLoaded', updateBadges);

  return {
    getWebhookUrl,
    setWebhookUrl,
    hasWebhook,
    markLocalWrite,
    syncEmployee,
    syncEmployeeAvatar,
    syncEmployeeStatus,
    syncEditEmployee,
    syncAttendance,
    deleteAttendance,
    syncBulkAttendance,
    syncDailyShifts,
    syncAllLocalAttendance,
    syncAllEmployees,
    syncAvatarLinksFromDrive,
    repairSheet,
    syncDisciplinaryRecord,
    deleteDisciplinaryRecord,
    syncAllDisciplinaryRecords,
    pullDisciplinaryFromSheet,
    fetchDisciplinarySheetDirectGviz,
    pullDataFromSheet,
    fetchAnnualHolidaysSheetDirectGviz,
    startLiveSync,
    stopLiveSync,
    openSettingsModal,
    closeSettingsModal,
    saveModalSettings,
    disconnect,
    updateBadges
  };
})();

/**
 * ============================================================================
 * Universal Employee Quick Editor (แก้ไขข้อมูล รูป / ชื่อ / รหัส / จุด / กะ ได้จากทุกหน้า)
 * และซิงค์ข้อมูลสอดคล้องกันทุกหน้า (localStorage + employees_api.php + Google Sheet)
 * ============================================================================
 */
(function() {
  let gEditCurrentAvatar = '';
  let gEditTargetEmpId = null;

  function resolveAvatarPreviewUrl(avatar, fallbackName = 'User') {
    if (typeof window.getEmployeeAvatarUrl === 'function') {
      return window.getEmployeeAvatarUrl(avatar, fallbackName);
    }
    if (!avatar || !String(avatar).trim()) {
      return 'https://ui-avatars.com/api/?name=' + encodeURIComponent(fallbackName) + '&background=ff7900&color=fff&size=256';
    }
    let s = String(avatar).trim();
    if (s.startsWith('data:image/') || s.startsWith('blob:') || s.startsWith('http://') || s.startsWith('https://')) {
      const m = s.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([a-zA-Z0-9_-]+)/);
      if (m) return `https://drive.google.com/thumbnail?id=${m[1]}&sz=w400`;
      return s;
    }
    const codeMatch = s.match(/(\d{8})/);
    if (codeMatch) {
      const isPng = s.toLowerCase().endsWith('.png') || codeMatch[1] === '24680046' || codeMatch[1] === '24680048';
      s = `${codeMatch[1]}.${isPng ? 'png' : 'jpg'}`;
    }
    return `assets/uploads/employees/${s}`;
  }

  function compressUploadedAvatar(file, maxW = 320, maxH = 320, quality = 0.82) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
          let w = img.width, h = img.height;
          if (w > h && w > maxW) { h = Math.round((h * maxW) / w); w = maxW; }
          else if (h >= w && h > maxH) { w = Math.round((w * maxH) / h); h = maxH; }
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = reject;
        img.src = ev.target.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function loadUnifiedStore() {
    let store = null;
    try {
      const raw = localStorage.getItem('datamanbhs_attendance_v1');
      if (raw) store = JSON.parse(raw);
    } catch (e) {}
    if (!store || !Array.isArray(store.employees) || store.employees.length === 0) {
      store = window.DATAMANBHS_INITIAL
        ? {
            employees: JSON.parse(JSON.stringify(window.DATAMANBHS_INITIAL.employees || [])),
            attendance: {},
            daily_shifts: JSON.parse(JSON.stringify(window.DATAMANBHS_INITIAL.daily_shifts || []))
          }
        : { employees: [], attendance: {}, daily_shifts: [] };
    }
    return store;
  }

  function saveUnifiedStore(store, updatedEmp) {
    localStorage.setItem('datamanbhs_attendance_v1', JSON.stringify(store));
    // หากหน้าปัจจุบันมีตัวแปร appData (เช่น attendance.html) ให้อัปเดตทันทีด้วย
    if (typeof window.appData === 'object' && window.appData && Array.isArray(window.appData.employees)) {
      const idx = window.appData.employees.findIndex(e => String(e.id) === String(updatedEmp.id) || String(e.employee_code) === String(updatedEmp.employee_code));
      if (idx !== -1) window.appData.employees[idx] = { ...window.appData.employees[idx], ...updatedEmp };
    }
    try {
      fetch('employees_api.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_all',
          employees: store.employees || [],
          attendance: store.attendance || {},
          daily_shifts: store.dailyShifts || store.daily_shifts || {}
        })
      }).catch(() => {});
    } catch (e) {}

    if (typeof GoogleSheetSync !== 'undefined' && GoogleSheetSync.hasWebhook() && updatedEmp) {
      GoogleSheetSync.syncEditEmployee(updatedEmp);
    }
  }

  function refreshCurrentPageUI() {
    if (typeof window.initData === 'function') {
      try { window.initData(); } catch (e) {}
    }
    if (typeof window.renderDashboard === 'function') {
      try { window.renderDashboard(); } catch (e) {}
    }
    if (typeof window.renderChart === 'function') {
      try { window.renderChart(); } catch (e) {}
    }
    if (typeof window.renderEmployees === 'function') {
      try { window.renderEmployees(); } catch (e) {}
    }
  }

  function ensureGlobalEditModalDOM() {
    let modal = document.getElementById('global-quick-edit-emp-modal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'global-quick-edit-emp-modal';
    modal.className = 'fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-xs hidden flex items-center justify-center p-4';
    modal.onclick = (e) => { if (e.target === modal) window.closeGlobalQuickEditEmployee(); };
    modal.innerHTML = `
      <div class="bg-white rounded-3xl border border-slate-200 shadow-2xl w-full max-w-xl overflow-hidden flex flex-col max-h-[92vh]">
        <div class="bg-gradient-to-r from-blue-600 to-indigo-700 p-4 px-5 text-white flex items-center justify-between shrink-0">
          <div class="flex items-center gap-2.5">
            <div class="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center text-lg">
              <i class="fa-solid fa-user-pen"></i>
            </div>
            <div>
              <h3 class="text-sm sm:text-base font-black">แก้ไขข้อมูลพนักงาน & รูปโปรไฟล์</h3>
              <p class="text-[11px] text-blue-100">บันทึกแล้วข้อมูลจะซิงค์สอดคล้องกันทุกหน้าและ Google Sheet ทันที</p>
            </div>
          </div>
          <button type="button" onclick="closeGlobalQuickEditEmployee()" class="text-white/80 hover:text-white p-1 text-lg cursor-pointer">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>

        <form id="global-quick-edit-form" onsubmit="submitGlobalQuickEditEmployee(event)" class="p-5 overflow-y-auto space-y-4 flex-1 text-xs">
          <!-- Photo Upload & Link Box -->
          <div class="p-3.5 bg-slate-50 rounded-2xl border border-slate-200 flex flex-col sm:flex-row items-center gap-4">
            <div class="relative shrink-0">
              <img id="gq-edit-avatar-preview" src="" referrerpolicy="no-referrer" alt="Preview" class="w-24 h-24 rounded-2xl object-cover border-3 border-orange-500 shadow-md bg-white">
            </div>
            <div class="flex-1 w-full space-y-2">
              <div class="flex flex-wrap items-center gap-2">
                <label class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold cursor-pointer transition inline-flex items-center gap-1.5 shadow-2xs">
                  <i class="fa-solid fa-upload"></i> เลือกรูปจากเครื่อง
                  <input type="file" id="gq-edit-avatar-file" accept="image/*" class="hidden">
                </label>
                <button type="button" id="gq-btn-open-full-page" class="px-3 py-1.5 bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 rounded-xl font-bold transition cursor-pointer inline-flex items-center gap-1.5">
                  <i class="fa-solid fa-up-right-from-square"></i> เปิดในหน้าทะเบียนเต็ม
                </button>
              </div>
              <div>
                <label class="block text-[11px] font-bold text-slate-500 mb-0.5">หรือวางลิงก์รูปภาพ (Google Drive / URL):</label>
                <input type="text" id="gq-edit-avatar-text" placeholder="วางลิงก์รูป Google Drive หรือชื่อไฟล์..." class="w-full bg-white border border-slate-300 rounded-xl px-3 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500">
              </div>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div class="sm:col-span-4">
              <label class="block font-bold text-slate-700 mb-1">รหัสพนักงาน <span class="text-rose-500">*</span></label>
              <input type="text" id="gq-edit-code" required class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div class="sm:col-span-3">
              <label class="block font-bold text-slate-700 mb-1">คำนำหน้า</label>
              <select id="gq-edit-title" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-2.5 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
                <option value="นาย">นาย</option>
                <option value="นาง">นาง</option>
                <option value="นางสาว">นางสาว</option>
              </select>
            </div>
            <div class="sm:col-span-5">
              <label class="block font-bold text-slate-700 mb-1">ชื่อเล่น</label>
              <input type="text" id="gq-edit-nickname" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-orange-700 focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block font-bold text-slate-700 mb-1">ชื่อจริง <span class="text-rose-500">*</span></label>
              <input type="text" id="gq-edit-firstname" required class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block font-bold text-slate-700 mb-1">นามสกุล</label>
              <input type="text" id="gq-edit-lastname" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label class="block font-bold text-slate-700 mb-1">เครื่องจักร</label>
              <select id="gq-edit-machine" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
                <option value="BHS">BHS</option>
                <option value="YUELI">YUELI</option>
                <option value="ISOWA">ISOWA</option>
              </select>
            </div>
            <div>
              <label class="block font-bold text-slate-700 mb-1">กะการทำงาน</label>
              <select id="gq-edit-shift" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
                <option value="A">กะ A</option>
                <option value="B">กะ B</option>
                <option value="AB">กะ AB (กลาง)</option>
                <option value="Normal">Normal</option>
              </select>
            </div>
            <div>
              <label class="block font-bold text-slate-700 mb-1">จุดประจำการ (Station)</label>
              <input type="text" id="gq-edit-station" list="gq-station-datalist" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-blue-800 focus:outline-none focus:ring-2 focus:ring-blue-500">
              <datalist id="gq-station-datalist">
                <option value="Host">Host (หัวหน้ากะ)</option>
                <option value="M1">M1</option>
                <option value="SF-C">SF-C</option>
                <option value="M2">M2</option>
                <option value="M3">M3</option>
                <option value="SF-B">SF-B</option>
                <option value="M5">M5</option>
                <option value="DOUBLE">DOUBLE</option>
                <option value="Control">Control</option>
                <option value="Stacker">Stacker</option>
                <option value="สำนักงาน BHS">สำนักงาน BHS</option>
              </datalist>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block font-bold text-slate-700 mb-1">ตำแหน่งงาน</label>
              <input type="text" id="gq-edit-position" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block font-bold text-slate-700 mb-1">สถานะการทำงาน</label>
              <select id="gq-edit-status" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
                <option value="active">🟢 ปฏิบัติงานอยู่ (Active)</option>
                <option value="probation">🟡 ทดลองงาน (Probation)</option>
                <option value="resigned">🟠 ลาออก -> ย้ายเข้าประวัติพนักงานเก่า</option>
                <option value="terminated">🔴 พ้นสภาพ / ไล่ออก -> ย้ายเข้าประวัติพนักงานเก่า</option>
                <option value="suspended">⚪ พักงาน (Suspended)</option>
              </select>
            </div>
          </div>

          <div id="gq-resigned-history-box" class="p-3.5 bg-amber-50/90 border-2 border-amber-200 rounded-2xl space-y-2.5">
            <div class="font-black text-amber-950 text-xs flex items-center gap-1.5">
              <i class="fa-solid fa-folder-open text-amber-600"></i> บันทึกประวัติพนักงานเก่า / การลาออก (ใช้เก็บประวัติ)
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label class="block font-bold text-amber-900 text-[11px] mb-1">วันที่มีผลการลาออก / พ้นสภาพ:</label>
                <input type="date" id="gq-edit-resigneddate" class="w-full bg-white border border-amber-300 rounded-xl px-2.5 py-1.5 font-bold text-slate-900">
              </div>
              <div>
                <label class="block font-bold text-amber-900 text-[11px] mb-1">สาเหตุการออก / บันทึกประวัติการทำงาน:</label>
                <input type="text" id="gq-edit-notes" placeholder="เช่น ลาออกกลับภูมิลำเนา / ประวัติการทำงานดี..." class="w-full bg-white border border-amber-300 rounded-xl px-2.5 py-1.5 font-medium text-slate-900">
              </div>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label class="block font-bold text-slate-700 mb-1">วันเริ่มงาน</label>
              <input type="date" id="gq-edit-startdate" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block font-bold text-slate-700 mb-1">วันเกิด</label>
              <input type="date" id="gq-edit-birthdate" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
            <div>
              <label class="block font-bold text-slate-700 mb-1">เบอร์โทรศัพท์</label>
              <input type="text" id="gq-edit-phone" class="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500">
            </div>
          </div>

          <div class="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
            <button type="button" onclick="closeGlobalQuickEditEmployee()" class="px-4 py-2 rounded-xl border border-slate-300 text-slate-700 font-bold hover:bg-slate-50 cursor-pointer">
              ยกเลิก
            </button>
            <button type="submit" class="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black shadow-sm flex items-center gap-1.5 cursor-pointer">
              <i class="fa-solid fa-floppy-disk"></i> บันทึกการแก้ไข
            </button>
          </div>
        </form>
      </div>
    `;
    document.body.appendChild(modal);

    const fileInput = document.getElementById('gq-edit-avatar-file');
    fileInput.addEventListener('change', async (ev) => {
      const f = ev.target.files && ev.target.files[0];
      if (!f) return;
      try {
        const b64 = await compressUploadedAvatar(f);
        gEditCurrentAvatar = b64;
        document.getElementById('gq-edit-avatar-preview').src = b64;
        document.getElementById('gq-edit-avatar-text').value = '(รูปภาพใหม่ที่อัปโหลด)';
      } catch (err) {
        alert('ไม่สามารถอ่านไฟล์รูปภาพได้');
      }
    });

    const textInput = document.getElementById('gq-edit-avatar-text');
    textInput.addEventListener('input', (ev) => {
      const val = (ev.target.value || '').trim();
      if (val && val !== '(รูปภาพใหม่ที่อัปโหลด)') {
        gEditCurrentAvatar = val;
        const fn = document.getElementById('gq-edit-firstname').value || 'User';
        document.getElementById('gq-edit-avatar-preview').src = resolveAvatarPreviewUrl(val, fn);
      }
    });

    return modal;
  }

  window.openGlobalQuickEditEmployee = function(empIdOrCode) {
    if (typeof window.closeAvatarModal === 'function') {
      try { window.closeAvatarModal(); } catch (e) {}
    }
    // หากอยู่หน้า employees.html ที่มี openEditEmployeeModal อยู่แล้ว ให้เปิด Modal เต็มของหน้านั้นทันที
    if (typeof window.openEditEmployeeModal === 'function') {
      window.openEditEmployeeModal(empIdOrCode);
      return;
    }

    const store = loadUnifiedStore();
    const emp = (store.employees || []).find(e => String(e.id) === String(empIdOrCode) || String(e.employee_code) === String(empIdOrCode));
    if (!emp) return;

    gEditTargetEmpId = emp.id;
    gEditCurrentAvatar = emp.avatar || '';

    const modal = ensureGlobalEditModalDOM();
    document.getElementById('gq-edit-avatar-preview').src = resolveAvatarPreviewUrl(emp.avatar, emp.first_name);
    document.getElementById('gq-edit-avatar-text').value = (emp.avatar && !String(emp.avatar).startsWith('data:image/')) ? emp.avatar : '';
    document.getElementById('gq-edit-code').value = emp.employee_code || '';
    document.getElementById('gq-edit-title').value = emp.title || 'นาย';
    document.getElementById('gq-edit-firstname').value = emp.first_name || '';
    document.getElementById('gq-edit-lastname').value = emp.last_name || '';
    document.getElementById('gq-edit-nickname').value = emp.nickname || '';
    document.getElementById('gq-edit-machine').value = emp.machine || 'BHS';
    document.getElementById('gq-edit-shift').value = emp.shift || 'A';
    document.getElementById('gq-edit-station').value = emp.station || '';
    document.getElementById('gq-edit-position').value = emp.position || '';
    document.getElementById('gq-edit-status').value = (emp.status || 'active').toLowerCase();
    document.getElementById('gq-edit-startdate').value = (emp.start_date || '').slice(0, 10);
    document.getElementById('gq-edit-birthdate').value = (emp.birth_date || '').slice(0, 10);
    document.getElementById('gq-edit-phone').value = emp.phone || '';
    if (document.getElementById('gq-edit-resigneddate')) document.getElementById('gq-edit-resigneddate').value = (emp.resigned_date || '').slice(0, 10);
    if (document.getElementById('gq-edit-notes')) document.getElementById('gq-edit-notes').value = emp.notes || '';

    const fullBtn = document.getElementById('gq-btn-open-full-page');
    if (fullBtn) {
      fullBtn.onclick = () => {
        window.location.href = 'employees.html?edit=' + encodeURIComponent(emp.id);
      };
    }

    modal.classList.remove('hidden');
  };

  window.closeGlobalQuickEditEmployee = function() {
    const modal = document.getElementById('global-quick-edit-emp-modal');
    if (modal) modal.classList.add('hidden');
  };

  window.submitGlobalQuickEditEmployee = function(event) {
    event.preventDefault();
    const store = loadUnifiedStore();
    const idx = (store.employees || []).findIndex(e => String(e.id) === String(gEditTargetEmpId));
    if (idx === -1) return;

    const oldEmp = store.employees[idx];
    const updatedEmp = {
      ...oldEmp,
      employee_code: document.getElementById('gq-edit-code').value.trim(),
      title: document.getElementById('gq-edit-title').value,
      first_name: document.getElementById('gq-edit-firstname').value.trim(),
      last_name: document.getElementById('gq-edit-lastname').value.trim(),
      nickname: document.getElementById('gq-edit-nickname').value.trim(),
      machine: document.getElementById('gq-edit-machine').value,
      shift: document.getElementById('gq-edit-shift').value,
      station: document.getElementById('gq-edit-station').value.trim(),
      position: document.getElementById('gq-edit-position').value.trim(),
      status: document.getElementById('gq-edit-status').value,
      start_date: document.getElementById('gq-edit-startdate').value,
      birth_date: document.getElementById('gq-edit-birthdate').value,
      phone: document.getElementById('gq-edit-phone').value.trim(),
      resigned_date: document.getElementById('gq-edit-resigneddate') ? document.getElementById('gq-edit-resigneddate').value : (oldEmp.resigned_date || ''),
      notes: document.getElementById('gq-edit-notes') ? document.getElementById('gq-edit-notes').value.trim() : (oldEmp.notes || ''),
      avatar: gEditCurrentAvatar,
      updated_at: new Date().toISOString().slice(0, 19).replace('T', ' ')
    };

    store.employees[idx] = updatedEmp;
    saveUnifiedStore(store, updatedEmp);
    window.closeGlobalQuickEditEmployee();
    refreshCurrentPageUI();

    if (typeof Swal !== 'undefined') {
      Swal.fire({
        icon: 'success',
        title: 'บันทึกข้อมูลเรียบร้อย',
        text: `อัปเดตข้อมูลคุณ ${updatedEmp.first_name} (${updatedEmp.employee_code}) สอดคล้องกันทุกหน้าแล้ว`,
        timer: 2000,
        showConfirmButton: false
      });
    }
  };

  
  // ============================================================================
  // ระบบจัดการ "จุดบันทึกประวัติพนักงานเก่า (ลาออก / พ้นสภาพ)" ใช้ร่วมกันทุกหน้า
  // ============================================================================
  window.isFormerEmployeeStatus = function(emp) {
    if (!emp) return false;
    const st = String(emp.status || 'active').trim().toLowerCase();
    return ['resigned', 'terminated', 'dismissed', 'ลาออก', 'ไล่ออก', 'พ้นสภาพ'].includes(st);
  };

  window.openRecordFormerEmployeeModal = function(preselectedEmpId = null) {
    const store = loadUnifiedStore();
    const allEmps = store.employees || [];
    let targetEmp = preselectedEmpId
      ? allEmps.find(e => String(e.id) === String(preselectedEmpId) || String(e.employee_code) === String(preselectedEmpId))
      : null;

    const todayStr = new Date().toISOString().slice(0, 10);
    const optionsHtml = allEmps.map(e => {
      const isF = window.isFormerEmployeeStatus(e);
      const sel = (targetEmp && String(targetEmp.id) === String(e.id)) ? 'selected' : '';
      return `<option value="${e.id}" ${sel}>${e.employee_code} - ${e.first_name} ${e.last_name || ''} (${e.nickname || '-'}) [${e.machine} กะ ${e.shift} • จุด ${e.station || '-'}] ${isF ? '(อยู่หน้าประวัติพนักงานเก่าแล้ว)' : ''}</option>`;
    }).join('');

    const initStatus = (targetEmp && ['resigned', 'terminated'].includes(targetEmp.status)) ? targetEmp.status : 'resigned';
    const initDate = (targetEmp && targetEmp.resigned_date) ? targetEmp.resigned_date.slice(0, 10) : todayStr;
    const initStation = (targetEmp && (targetEmp.last_station || targetEmp.station)) ? (targetEmp.last_station || targetEmp.station) : '';
    const initNotes = (targetEmp && targetEmp.notes) ? targetEmp.notes : '';

    if (typeof Swal === 'undefined') return;
    Swal.fire({
      title: `<div class="text-base sm:text-lg font-black text-slate-900 flex items-center justify-center gap-2"><i class="fa-solid fa-folder-plus text-amber-600"></i> บันทึกประวัติพนักงานเก่า / แจ้งลาออก</div>`,
      width: 560,
      html: `
        <div class="text-left text-xs space-y-3.5 mt-2">
          <div class="p-3 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 font-semibold leading-relaxed">
            <i class="fa-solid fa-circle-info text-amber-600 mr-1"></i>
            เมื่อบันทึกเป็นพนักงานลาออก/พ้นสภาพ ระบบจะ<strong>คืนช่องจุดประจำการในผังให้ว่างอัตโนมัติ</strong> และย้ายข้อมูลพนักงานไปเก็บไว้ใน <strong>"จุดบันทึกประวัติพนักงานเก่า"</strong>
          </div>

          <div>
            <label class="block font-bold text-slate-700 mb-1">เลือกพนักงาน:</label>
            <select id="swal-former-emp-id" class="w-full p-2.5 border-2 border-slate-300 rounded-xl text-xs font-bold bg-white text-slate-900 focus:outline-none focus:border-amber-500">
              ${optionsHtml}
            </select>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block font-bold text-slate-700 mb-1">ประเภทการพ้นสภาพ:</label>
              <select id="swal-former-status" class="w-full p-2.5 border-2 border-slate-300 rounded-xl text-xs font-bold bg-white text-slate-900 focus:outline-none focus:border-amber-500">
                <option value="resigned" ${initStatus==='resigned'?'selected':''}>🟠 ลาออกเอง (Resigned)</option>
                <option value="terminated" ${initStatus==='terminated'?'selected':''}>🔴 พ้นสภาพ / เลิกจ้าง (Terminated)</option>
              </select>
            </div>
            <div>
              <label class="block font-bold text-slate-700 mb-1">วันที่มีผล (วันที่ออก):</label>
              <input type="date" id="swal-former-date" value="${initDate}" class="w-full p-2 border-2 border-slate-300 rounded-xl text-xs font-bold bg-white text-slate-900 focus:outline-none focus:border-amber-500">
            </div>
          </div>

          <div>
            <label class="block font-bold text-slate-700 mb-1">จุดประจำการสุดท้ายก่อนออก (เก็บเป็นประวัติ):</label>
            <input type="text" id="swal-former-station" value="${initStation}" placeholder="เช่น M3, Stacker, SF-B, Control..." class="w-full p-2.5 border-2 border-slate-300 rounded-xl text-xs font-bold bg-white text-slate-900 focus:outline-none focus:border-amber-500">
          </div>

          <div>
            <label class="block font-bold text-slate-700 mb-1">สาเหตุการลาออก & บันทึกประวัติการทำงาน:</label>
            <textarea id="swal-former-notes" rows="3" placeholder="ระบุสาเหตุการออก, พฤติกรรมการทำงาน, หรือหมายเหตุเผื่อตรวจสอบย้อนหลัง..." class="w-full p-2.5 border-2 border-slate-300 rounded-xl text-xs font-medium bg-white text-slate-900 focus:outline-none focus:border-amber-500">${initNotes}</textarea>
          </div>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: '<i class="fa-solid fa-floppy-disk mr-1"></i> บันทึกเข้าประวัติพนักงานเก่า',
      cancelButtonText: 'ยกเลิก',
      confirmButtonColor: '#d97706',
      cancelButtonColor: '#64748b',
      didOpen: () => {
        const empSelect = document.getElementById('swal-former-emp-id');
        empSelect.addEventListener('change', () => {
          const selEmp = allEmps.find(e => String(e.id) === String(empSelect.value));
          if (selEmp) {
            document.getElementById('swal-former-station').value = selEmp.last_station || selEmp.station || '';
            document.getElementById('swal-former-notes').value = selEmp.notes || '';
            if (selEmp.resigned_date) document.getElementById('swal-former-date').value = selEmp.resigned_date.slice(0, 10);
          }
        });
      },
      preConfirm: () => {
        return {
          empId: document.getElementById('swal-former-emp-id').value,
          status: document.getElementById('swal-former-status').value,
          resignedDate: document.getElementById('swal-former-date').value,
          lastStation: document.getElementById('swal-former-station').value.trim(),
          notes: document.getElementById('swal-former-notes').value.trim()
        };
      }
    }).then((res) => {
      if (!res.isConfirmed || !res.value) return;
      const { empId, status, resignedDate, lastStation, notes } = res.value;
      const idx = (store.employees || []).findIndex(e => String(e.id) === String(empId));
      if (idx === -1) return;

      const updated = {
        ...store.employees[idx],
        status: status,
        resigned_date: resignedDate,
        last_station: lastStation || store.employees[idx].station || '',
        station: lastStation || store.employees[idx].station || '',
        notes: notes,
        updated_at: new Date().toISOString().slice(0, 19).replace('T', ' ')
      };
      store.employees[idx] = updated;
      saveUnifiedStore(store, updated);
      refreshCurrentPageUI();

      Swal.fire({
        icon: 'success',
        title: 'บันทึกประวัติพนักงานเก่าเรียบร้อย',
        text: `ย้ายคุณ ${updated.first_name} (${updated.employee_code}) ไปยังจุดบันทึกประวัติพนักงานเก่าแล้ว`,
        timer: 2200,
        showConfirmButton: false
      });
    });
  };

  window.restoreFormerEmployeeToActive = function(empId) {
    const store = loadUnifiedStore();
    const idx = (store.employees || []).findIndex(e => String(e.id) === String(empId));
    if (idx === -1) return;
    const emp = store.employees[idx];

    Swal.fire({
      title: `รับคุณ ${emp.first_name} (${emp.nickname || '-'}) กลับเข้าทำงาน?`,
      text: 'ระบบจะเปลี่ยนสถานะกลับเป็น "ปฏิบัติงานอยู่ (Active)" และส่งไปที่ช่องรอจัดตำแหน่งในผัง',
      icon: 'question',
      showCancelButton: true,
      confirmButtonText: '<i class="fa-solid fa-rotate-left mr-1"></i> ยืนยันรับกลับเข้าทำงาน',
      cancelButtonText: 'ยกเลิก',
      confirmButtonColor: '#10b981',
      cancelButtonColor: '#64748b'
    }).then((res) => {
      if (!res.isConfirmed) return;
      const updated = {
        ...emp,
        status: 'active',
        resigned_date: '',
        updated_at: new Date().toISOString().slice(0, 19).replace('T', ' ')
      };
      store.employees[idx] = updated;
      saveUnifiedStore(store, updated);
      refreshCurrentPageUI();
      Swal.fire({
        icon: 'success',
        title: 'คืนสถานะปฏิบัติงานเรียบร้อย',
        timer: 1800,
        showConfirmButton: false
      });
    });
  };

  window.buildFormerEmployeesCardsHtml = function(formerList) {
    if (!Array.isArray(formerList) || formerList.length === 0) {
      return `
        <div class="col-span-full py-8 px-4 text-center bg-slate-50/80 rounded-2xl border border-dashed border-slate-300 text-xs text-slate-500 font-bold">
          <i class="fa-solid fa-folder-open text-2xl text-slate-300 block mb-1.5"></i>
          ยังไม่มีรายชื่อในจุดบันทึกประวัติพนักงานเก่า (สามารถกดปุ่ม "+ บันทึกพนักงานลาออก / เก็บประวัติ" ด้านขวาบนเพื่อบันทึกได้ทันที)
        </div>
      `;
    }

    return formerList.map(emp => {
      const avatarSrc = resolveAvatarPreviewUrl(emp.avatar, emp.first_name);
      const isTerm = String(emp.status || '').toLowerCase() === 'terminated';
      const statusBadge = isTerm
        ? `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-rose-100 text-rose-900 border border-rose-300"><i class="fa-solid fa-ban mr-1"></i>พ้นสภาพ / เลิกจ้าง</span>`
        : `<span class="px-2.5 py-0.5 rounded-full text-[11px] font-black bg-amber-100 text-amber-900 border border-amber-300"><i class="fa-solid fa-door-open mr-1"></i>ลาออกแล้ว</span>`;
      const lastSt = emp.last_station || emp.station || '-';
      const rDate = emp.resigned_date ? emp.resigned_date.slice(0, 10) : 'ไม่ระบุวันที่';
      const sDate = emp.start_date ? emp.start_date.slice(0, 10) : '-';

      return `
        <div class="bg-gradient-to-br from-slate-50 via-white to-amber-50/40 rounded-3xl p-4 sm:p-5 border-2 border-slate-300 hover:border-amber-400 shadow-xs hover:shadow-md transition flex flex-col justify-between space-y-3.5">
          <div class="flex items-start justify-between gap-3">
            <div class="flex items-center gap-3.5 min-w-0">
              <div class="relative shrink-0 cursor-pointer" onclick="if(typeof openAvatarPreview==='function') openAvatarPreview(${emp.id}); else openGlobalQuickEditEmployee(${emp.id});" title="คลิกดูรูป / ข้อมูล">
                <img src="${avatarSrc}" referrerpolicy="no-referrer" class="w-16 h-16 sm:w-18 sm:h-18 rounded-2xl object-cover border-2 border-slate-400 grayscale-[20%] shadow-sm hover:grayscale-0 transition" alt="">
                <span class="absolute -bottom-1 -right-1 w-6 h-6 rounded-full ${isTerm ? 'bg-rose-600' : 'bg-amber-500'} text-white text-[10px] flex items-center justify-center shadow border border-white">
                  <i class="fa-solid ${isTerm ? 'fa-ban' : 'fa-door-open'}"></i>
                </span>
              </div>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 flex-wrap">
                  ${statusBadge}
                  <span class="font-mono text-xs font-bold text-slate-500 cursor-pointer hover:text-blue-600 hover:underline" onclick="openGlobalQuickEditEmployee(${emp.id})">${emp.employee_code || '-'}</span>
                </div>
                <div class="font-black text-base text-slate-900 mt-1 cursor-pointer hover:text-blue-600 hover:underline truncate" onclick="openGlobalQuickEditEmployee(${emp.id})">
                  ${emp.first_name || ''} ${emp.last_name || ''} <span class="text-orange-600">(${emp.nickname || '-'})</span>
                </div>
                <div class="text-xs font-bold text-slate-600 mt-0.5 flex items-center gap-1.5 flex-wrap">
                  <span class="px-2 py-0.5 rounded-md bg-slate-200 text-slate-800 font-black text-[11px]">อดีต: ${emp.machine || 'BHS'} กะ ${emp.shift || '-'}</span>
                  <span class="px-2 py-0.5 rounded-md bg-blue-50 text-blue-800 border border-blue-200 font-black text-[11px]">จุดสุดท้าย: ${lastSt}</span>
                </div>
              </div>
            </div>
          </div>

          <div class="p-3 rounded-2xl bg-white border border-slate-200 text-xs space-y-1.5">
            <div class="flex items-center justify-between">
              <span class="text-slate-500 font-semibold"><i class="fa-regular fa-calendar-check text-emerald-600 mr-1"></i>วันเริ่มงาน:</span>
              <span class="font-bold text-slate-800 font-mono">${sDate}</span>
            </div>
            <div class="flex items-center justify-between">
              <span class="text-rose-700 font-bold"><i class="fa-regular fa-calendar-xmark text-rose-600 mr-1"></i>วันที่มีผลออก:</span>
              <span class="font-black text-rose-700 font-mono">${rDate}</span>
            </div>
            <div class="pt-1.5 border-t border-slate-100">
              <span class="text-slate-500 font-bold block mb-0.5"><i class="fa-solid fa-file-lines text-amber-600 mr-1"></i>สาเหตุการออก / บันทึกประวัติ:</span>
              <p class="text-slate-800 font-semibold bg-amber-50/70 p-2 rounded-xl border border-amber-200/80">${emp.notes ? emp.notes : '<span class="text-slate-400 italic">ยังไม่ได้ระบุสาเหตุ (กดปุ่มบันทึกประวัติเพื่อเพิ่มรายละเอียด)</span>'}</p>
            </div>
          </div>

          <div class="grid grid-cols-3 gap-1.5 pt-1 text-xs">
            <button type="button" onclick="openRecordFormerEmployeeModal(${emp.id})" class="py-2 px-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 rounded-xl font-black transition flex items-center justify-center gap-1 cursor-pointer shadow-2xs" title="บันทึกวันที่ออก / สาเหตุ / ประวัติ">
              <i class="fa-solid fa-file-pen"></i> บันทึกประวัติ
            </button>
            <button type="button" onclick="openGlobalQuickEditEmployee(${emp.id})" class="py-2 px-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold transition flex items-center justify-center gap-1 cursor-pointer shadow-2xs" title="แก้ไขข้อมูลส่วนตัว / รูปภาพ">
              <i class="fa-solid fa-user-pen"></i> แก้ไขข้อมูล
            </button>
            <button type="button" onclick="restoreFormerEmployeeToActive(${emp.id})" class="py-2 px-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-xl font-bold transition flex items-center justify-center gap-1 cursor-pointer" title="คืนสถานะกลับเป็นพนักงานปัจจุบัน">
              <i class="fa-solid fa-rotate-left"></i> รับกลับ
            </button>
          </div>
        </div>
      `;
    }).join('');
  };

  // Shared Live-Avatar DataURL resolver for html2canvas captures across pages
  // Always resolves the live curSrc (Drive / remote URL) FIRST before static local uploads fallback
  const liveAvatarCaptureCache = new Map();

  function extractDriveFileIdForAvatar(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    const m = s.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|thumbnail\?id=|uc\?(?:[^&]*&)*id=)([a-zA-Z0-9_-]+)/i)
      || s.match(/lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/i);
    return m ? m[1] : '';
  }

  function blobToDataUrlSimple(blob) {
    return new Promise((resolve) => {
      try {
        const fr = new FileReader();
        fr.onloadend = () => resolve(typeof fr.result === 'string' ? fr.result : null);
        fr.onerror = () => resolve(null);
        fr.readAsDataURL(blob);
      } catch (e) {
        resolve(null);
      }
    });
  }

  function cropDataUrlSquareSimple(imgSourceUrl, size = 512) {
    return new Promise((resolve) => {
      try {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => {
          try {
            const c = document.createElement('canvas');
            c.width = size;
            c.height = size;
            const ctx = c.getContext('2d');
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            const w = im.naturalWidth || im.width || size;
            const h = im.naturalHeight || im.height || size;
            const minDim = Math.min(w, h);
            const sx = (w - minDim) / 2;
            const sy = (h - minDim) / 2;
            ctx.drawImage(im, sx, sy, minDim, minDim, 0, 0, size, size);
            resolve(c.toDataURL('image/png'));
          } catch (e) {
            resolve(null);
          }
        };
        im.onerror = () => resolve(null);
        im.src = imgSourceUrl;
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function fetchImageAsDataUrl(url, fetchOpts = {}) {
    try {
      const res = await fetch(url, fetchOpts);
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob || !blob.size) return null;
      if (blob.type && !blob.type.startsWith('image/')) return null;
      return await blobToDataUrlSimple(blob);
    } catch (e) {
      return null;
    }
  }

  window.resolveLiveAvatarDataUrl = async function (curSrc, opts = {}) {
    const src = String(curSrc || '').trim();
    const code = String(opts.code || '').trim();
    const cropSquare = opts.cropSquare !== false;
    const size = Number(opts.size || 512);
    const fallbackUrl = String(opts.fallbackUrl || '').trim();

    const finalize = async (rawDataUrl) => {
      if (!rawDataUrl) return null;
      if (!cropSquare) return rawDataUrl;
      return (await cropDataUrlSquareSimple(rawDataUrl, size)) || rawDataUrl;
    };

    // 1. Already a Data URL (e.g. newly picked file before reload)
    if (src.startsWith('data:image/')) {
      return await finalize(src);
    }

    const cacheKey = src ? `${src}|${cropSquare ? size : 'raw'}` : '';
    if (cacheKey && liveAvatarCaptureCache.has(cacheKey)) {
      return liveAvatarCaptureCache.get(cacheKey);
    }

    let resolved = null;

    // 2. Live HTTP/HTTPS URL FIRST (never let stale local files override a newly updated Drive image)
    if (src.startsWith('http://') || src.startsWith('https://')) {
      const driveId = extractDriveFileIdForAvatar(src);
      if (driveId) {
        // 2a. Direct CORS-enabled Google CDN high-res thumbnail URL for the live fileId
        resolved = await fetchImageAsDataUrl(
          `https://lh3.googleusercontent.com/d/${encodeURIComponent(driveId)}=w800`,
          { mode: 'cors', cache: 'no-store', referrerPolicy: 'no-referrer' }
        );
      } else {
        // 2b. Direct CORS fetch (e.g. ui-avatars or CORS image host)
        resolved = await fetchImageAsDataUrl(src, {
          mode: 'cors',
          cache: 'no-store',
          referrerPolicy: 'no-referrer'
        });
      }

      // 2c. Server-side PHP proxy (accept remote fetch ONLY here so stale local file isn't forced)
      if (!resolved) {
        try {
          const apiRes = await fetch(
            `employees_api.php?action=avatar_base64&url=${encodeURIComponent(src)}&code=${encodeURIComponent(code)}`,
            { cache: 'no-store' }
          );
          if (apiRes.ok) {
            const j = await apiRes.json();
            if (j && j.success && j.source === 'remote' && j.data_url) {
              resolved = j.data_url;
            }
          }
        } catch (e) {}
      }

      // 2d. External CORS proxy fallback (also works on GitHub Pages)
      if (!resolved) {
        resolved = await fetchImageAsDataUrl(
          `https://wsrv.nl/?url=${encodeURIComponent(src)}&w=640&h=640&fit=cover&output=png`,
          { mode: 'cors', cache: 'no-store' }
        );
      }
    } else if (src && !src.startsWith('blob:')) {
      // 3. Relative local path specified directly
      resolved = await fetchImageAsDataUrl(src, { cache: 'no-cache' });
    } else if (src.startsWith('blob:')) {
      resolved = await fetchImageAsDataUrl(src);
    }

    // 4. Offline / static local file fallback ONLY IF live URL could not be fetched
    if (!resolved && code) {
      const isPng = (code === '24680046' || code === '24680048' || src.toLowerCase().endsWith('.png'));
      const exts = isPng ? ['png', 'jpg'] : ['jpg', 'png'];
      for (const ext of exts) {
        resolved = await fetchImageAsDataUrl(`assets/uploads/employees/${code}.${ext}`, { cache: 'no-cache' });
        if (resolved) break;
      }
    }

    // 5. Fallback avatar URL (e.g. ui-avatars) if still unresolved
    if (!resolved && fallbackUrl) {
      resolved = await fetchImageAsDataUrl(fallbackUrl, { mode: 'cors', cache: 'no-store' });
    }

    if (resolved) {
      const finalDataUrl = await finalize(resolved);
      if (cacheKey && finalDataUrl) {
        liveAvatarCaptureCache.set(cacheKey, finalDataUrl);
      }
      return finalDataUrl;
    }
    return null;
  };

  // Fallback definitions only if static-api.js was not loaded first (never overwrite LINE-safe Auto-Fit engine)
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
    window.downloadCanvasAsPngBlob = function (canvas, filename) {
      return new Promise((resolve, reject) => {
        if (!canvas) {
          reject(new Error('Missing canvas'));
          return;
        }
        const triggerDownload = (href, sizeBytes) => {
          const link = document.createElement('a');
          link.download = filename;
          link.href = href;
          document.body.appendChild(link);
          link.click();
          link.remove();
          resolve({
            width: canvas.width,
            height: canvas.height,
            sizeBytes,
            sizeMB: (sizeBytes / (1024 * 1024)).toFixed(2)
          });
        };

        if (typeof canvas.toBlob === 'function') {
          canvas.toBlob((blob) => {
            if (blob && blob.size > 0) {
              const url = URL.createObjectURL(blob);
              triggerDownload(url, blob.size);
              setTimeout(() => URL.revokeObjectURL(url), 15000);
            } else {
              try {
                const dataUrl = canvas.toDataURL('image/png', 1.0);
                const approxBytes = Math.round((dataUrl.length * 3) / 4);
                triggerDownload(dataUrl, approxBytes);
              } catch (e) {
                reject(e);
              }
            }
          }, 'image/png', 1.0);
        } else {
          try {
            const dataUrl = canvas.toDataURL('image/png', 1.0);
            const approxBytes = Math.round((dataUrl.length * 3) / 4);
            triggerDownload(dataUrl, approxBytes);
          } catch (e) {
            reject(e);
          }
        }
      });
    };
  }

  // Auto-open edit modal on employees.html if URL has ?edit=<id>
  document.addEventListener('DOMContentLoaded', () => {
    try {
      const params = new URLSearchParams(window.location.search);
      const editId = params.get('edit');
      if (editId && typeof window.openEditEmployeeModal === 'function') {
        setTimeout(() => {
          window.openEditEmployeeModal(editId);
        }, 350);
      }
    } catch (e) {}
  });
})();
