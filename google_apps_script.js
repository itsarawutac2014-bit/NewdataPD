/**
 * =========================================================================
 * Google Apps Script: Waste Production Webhook
 * =========================================================================
 * 
 * วิธีการติดตั้งลงใน Google Sheet:
 * 1. เปิดไฟล์ Google Sheet ของคุณ
 * 2. ไปที่เมนู "ส่วนขยาย" (Extensions) > "Apps Script"
 * 3. ลบโค้ดเดิมออกทั้งหมด แล้ววางโค้ดชุดนี้ลงไป
 * 4. กดปุ่มบันทึก (รูปแผ่นดิสก์)
 * 5. กดปุ่มสีน้ำเงินด้านขวาบน "การทำให้ใช้งานได้" (Deploy) > "การทำให้ใช้งานได้รายการใหม่" (New deployment)
 * 6. เลือกประเภทเป็น "เว็บแอปพลิเคชัน" (Web app)
 * 7. ตั้งค่า:
 *    - คำอธิบาย: Waste Production Webhook
 *    - ปฏิบัติการในฐานะ: ตัวฉัน (Me)
 *    - ผู้ที่มีสิทธิ์เข้าถึง: ทุกคน (Anyone)  <-- สำคัญมาก! เพื่อให้ส่งข้อมูลเข้ามาได้
 * 8. กดปุ่ม "ทำให้ใช้งานได้" (Deploy) แล้วคัดลอก "URL เว็บแอป" (Web App URL)
 * 9. นำ URL ที่ได้ไปวางในช่อง "Google Apps Script Web App URL" ในหน้านำเข้าไฟล์ (upload.html)
 * =========================================================================
 */

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000); // ป้องกันการเขียนชนกัน รอคิวไม่เกิน 30 วินาที

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return ContentService.createTextOutput(JSON.stringify({ success: false, error: 'No payload received' }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    var payload = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var action = payload.action;
    var result = { success: true, message: 'บันทึกข้อมูลเรียบร้อยแล้ว' };

    // 0. อัปเดตตาราง con out แบบเต็ม 25 คอลัมน์ (A-Y) จากไฟล์ Tableau Cons-Output_crosstab.csv
    if (action === 'update_con_out_full') {
      var sheet = ss.getSheetByName('con out') || ss.getSheets()[0];
      var rows = payload.rows || []; // Array of 25-element arrays [colA, colB, ..., colY]
      var lastRow = sheet.getLastRow();
      var dataRange = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues() : [];

      // สร้าง Map ของวันที่ที่มีอยู่ในชีต (จับคู่ด้วย DD/MM/YY เช่น "01/11/26")
      var dateRowMap = {};
      for (var i = 0; i < dataRange.length; i++) {
        var cellText = String(dataRange[i][0] || '').trim();
        var m = cellText.match(/(\d{1,2}\/\d{1,2}\/\d{2,4})/);
        var key = m ? m[1] : cellText;
        if (key) {
          dateRowMap[key] = i + 2; // แถวจริงใน Google Sheet (เริ่มแถว 2)
        }
      }

      var updatedCount = 0;
      var appendedCount = 0;

      rows.forEach(function(rowVals) {
        if (!rowVals || !rowVals.length) return;
        var rawDate = String(rowVals[0] || '').trim();
        if (!rawDate || /grand total|total|รวม/i.test(rawDate)) return;

        var m = rawDate.match(/(\d{1,2}\/\d{1,2}\/\d{2,4})/);
        var dateKey = m ? m[1] : rawDate;

        // เตรียมข้อมูล 25 คอลัมน์ (A ถึง Y)
        var cleanRow = [];
        for (var c = 0; c < 25; c++) {
          var v = rowVals[c] !== undefined && rowVals[c] !== null ? String(rowVals[c]).trim() : '';
          if (c === 0) {
            cleanRow.push(v);
          } else if (v === '') {
            cleanRow.push('');
          } else if (v.indexOf('%') !== -1) {
            cleanRow.push(v);
          } else {
            var num = Number(v.replace(/,/g, ''));
            cleanRow.push(isNaN(num) ? v : num);
          }
        }

        var targetRow = dateRowMap[dateKey];
        if (targetRow) {
          sheet.getRange(targetRow, 1, 1, 25).setValues([cleanRow]);
          updatedCount++;
        } else {
          var newRow = sheet.getLastRow() + 1;
          sheet.getRange(newRow, 1, 1, 25).setValues([cleanRow]);
          dateRowMap[dateKey] = newRow;
          appendedCount++;
        }
      });

      result.updatedCount = updatedCount;
      result.appendedCount = appendedCount;
      result.totalProcessed = updatedCount + appendedCount;
    }

    // 1. อัปเดตข้อมูล Consumption & Output รายวันลง Sheet "con out"
    else if (action === 'update_con_out') {
      var sheet = ss.getSheetByName('con out') || ss.getSheets()[0];
      var rows = payload.rows || [];
      var lastRow = sheet.getLastRow();
      var dataRange = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 25).getValues() : [];

      rows.forEach(function(item) {
        var foundRow = -1;
        for (var i = 0; i < dataRange.length; i++) {
          var cellDate = String(dataRange[i][0]).trim();
          if (cellDate.indexOf(item.date) !== -1 || item.date.indexOf(cellDate) !== -1) {
            foundRow = i + 2;
            break;
          }
        }

        var targetRow = foundRow > 0 ? foundRow : sheet.getLastRow() + 1;
        sheet.getRange(targetRow, 1).setValue(item.date);

        // BHS: Col 8 (H) = Consumption, Col 9 (I) = Output
        if (item.bhs_consum !== undefined && item.bhs_consum !== '') {
          sheet.getRange(targetRow, 8).setValue(Number(item.bhs_consum));
        }
        if (item.bhs_output !== undefined && item.bhs_output !== '') {
          sheet.getRange(targetRow, 9).setValue(Number(item.bhs_output));
        }

        // YUELI: Col 14 (N) = Consumption, Col 15 (O) = Output
        if (item.yueli_consum !== undefined && item.yueli_consum !== '') {
          sheet.getRange(targetRow, 14).setValue(Number(item.yueli_consum));
        }
        if (item.yueli_output !== undefined && item.yueli_output !== '') {
          sheet.getRange(targetRow, 15).setValue(Number(item.yueli_output));
        }

        // ISOWA: Col 2 (B) = Consumption, Col 3 (C) = Output
        if (item.isowa_consum !== undefined && item.isowa_consum !== '') {
          sheet.getRange(targetRow, 2).setValue(Number(item.isowa_consum));
        }
        if (item.isowa_output !== undefined && item.isowa_output !== '') {
          sheet.getRange(targetRow, 3).setValue(Number(item.isowa_output));
        }
      });

      result.updatedCount = rows.length;
    }

    // 2. อัปเดตข้อมูลตาราง Waste รายวันลง Sheet "Waste " ตามบล็อกของเดือน (baseCol = (month - 1) * 9) และแถวของวันที่ (1-31)
    else if (action === 'update_waste_crosstab_block') {
      var sheet = ss.getSheetByName('Waste ') || ss.getSheetByName('Waste');
      if (!sheet) {
        return ContentService.createTextOutput(JSON.stringify({ success: false, error: 'ไม่พบชีต Waste' }))
          .setMimeType(ContentService.MimeType.JSON);
      }

      // แผนที่บรรทัดเริ่มต้น (1-based row) ของแต่ละวัน (วันที่ 1 ถึง 31) ในชีต "Waste "
      var DAY_START_ROWS = {
        1: 1, 2: 24, 3: 49, 4: 73, 5: 99, 6: 128, 7: 154, 8: 181, 9: 206, 10: 232,
        11: 260, 12: 287, 13: 312, 14: 336, 15: 360, 16: 386, 17: 412, 18: 439, 19: 465, 20: 490,
        21: 515, 22: 541, 23: 566, 24: 590, 25: 615, 26: 639, 27: 666, 28: 692, 29: 716, 30: 742, 31: 768
      };

      var blocks = payload.blocks || []; // [{ day: 27, month: 11, year: 2026, dateStr: '27/11/2026', grid: [[7 cols], ...] }]
      var updatedDays = [];

      blocks.forEach(function(blk) {
        var day = Number(blk.day);
        var month = Number(blk.month);
        var year = Number(blk.year || 2026);
        if (!day || !month || !DAY_START_ROWS[day]) return;

        var startRow = DAY_START_ROWS[day];
        var nextDayStartRow = DAY_START_ROWS[day + 1] ? DAY_START_ROWS[day + 1] : (startRow + 26);
        var maxRowsInSlot = nextDayStartRow - startRow; // จำนวนบรรทัดทั้งหมดของช่องวันที่นั้น (ประมาณ 23-29 บรรทัด)
        var startCol = ((month - 1) * 9) + 1; // 1-based column (เช่น เดือน 11 = คอลัมน์ 91 หรือ CM)

        // ล้างข้อมูลเดิมในช่องของวันนั้น (7 คอลัมน์) ก่อนวางข้อมูลใหม่
        sheet.getRange(startRow, startCol, maxRowsInSlot, 7).clearContent();

        // บรรทัดแรกของบล็อก: ใส่วันที่ เช่น "27/11/2026"
        var dateLabel = blk.dateStr || (day + '/' + month + '/' + year);
        sheet.getRange(startRow, startCol).setValue(dateLabel);

        // บรรทัดที่ 2 เป็นต้นไป: วางตาราง 7 คอลัมน์ (Reason Code | Description | LastDim | BHS | ISOWA | YUELI | Grand Total)
        var grid = blk.grid || [];
        if (grid.length > 0) {
          var maxGridRows = Math.min(grid.length, maxRowsInSlot - 1);
          var cleanGrid = [];
          for (var r = 0; r < maxGridRows; r++) {
            var rowArr = grid[r] || [];
            var outRow = [];
            for (var c = 0; c < 7; c++) {
              var v = (rowArr[c] !== undefined && rowArr[c] !== null) ? String(rowArr[c]).trim() : '';
              if (c >= 2 && r >= 1 && v !== '') {
                var num = Number(v.replace(/,/g, ''));
                outRow.push(isNaN(num) ? v : num);
              } else {
                outRow.push(v);
              }
            }
            cleanGrid.push(outRow);
          }
          sheet.getRange(startRow + 1, startCol, cleanGrid.length, 7).setValues(cleanGrid);
        }

        updatedDays.push(dateLabel);
      });

      result.updatedDays = updatedDays;
      result.updatedCount = updatedDays.length;
    }

    // 3. อัปเดตข้อมูลของเสีย 11 รายการลง Sheet "Waste " (แบบเดิม)
    else if (action === 'update_waste') {
      var sheet = ss.getSheetByName('Waste ') || ss.getSheetByName('Waste') || ss.insertSheet('Waste ');
      var dateStr = payload.date; // เช่น "19/10/2026"
      var machine = (payload.machine || 'BHS').toUpperCase();
      var items = payload.items || []; // [{ code: 'BL18', name: 'NCP', kg: 1500 }, ...]

      // ค้นหาว่ามีวันที่นี้บันทึกไว้หรือยัง หรือเขียนต่อท้าย
      var lastRow = sheet.getLastRow();
      var startRow = lastRow + 1;

      // เพิ่มหัวข้อวันที่และเครื่อง
      sheet.getRange(startRow, 1).setValue(dateStr);
      sheet.getRange(startRow, 2).setValue(machine);
      sheet.getRange(startRow, 3).setValue('--- บันทึกข้อมูลของเสีย 11 รายการ ---');

      var nextRow = startRow + 1;
      items.forEach(function(it) {
        if (Number(it.kg) > 0) {
          sheet.getRange(nextRow, 1).setValue(dateStr);
          sheet.getRange(nextRow, 2).setValue(machine);
          sheet.getRange(nextRow, 3).setValue(it.code);
          sheet.getRange(nextRow, 4).setValue(it.name);
          sheet.getRange(nextRow, 5).setValue(Number(it.kg));
          nextRow++;
        }
      });

      result.wasteCount = items.length;
    }

    return ContentService.createTextOutput(JSON.stringify(result))
      .setMimeType(ContentService.MimeType.JSON);

  } catch (error) {
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: error.toString() }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  return ContentService.createTextOutput(JSON.stringify({
    status: 'online',
    message: 'Waste Production Webhook พร้อมรับข้อมูลจาก Dashboard'
  })).setMimeType(ContentService.MimeType.JSON);
}
