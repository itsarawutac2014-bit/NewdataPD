# -*- coding: utf-8 -*-
"""
===============================================================================
sync_tableau_to_gsheet.py
ระบบดึงข้อมูลอัตโนมัติจาก Tableau Server ทั้ง 2 หน้า แล้ววางทับใน Google Sheet:
  1) หน้า Cons-Output (http://192.168.110.109:9000/#/views/Cons-Out/Cons-Output?:iid=1)
     -> ดึงข้อมูล "ทั้งเดือนล่าสุด" (เดือนปัจจุบันเสมอ)
     -> วางทับใน Google Sheet แท็บหน้าแรก ("con out", gid=0) ตามวันที่
     -> รอบเวลาดึงอัตโนมัติ: ทุกๆ 4 ชั่วโมง

  2) หน้า WASTE (http://192.168.110.109:9000/#/views/Cons-Out/WASTE?:iid=1)
     -> ดึงข้อมูล "ย้อนหลัง 3 วัน นับจากวันปัจจุบัน โดยไม่ดึงวันล่าสุด (วันนี้)"
        (เช่น วันนี้วันที่ 30 -> ดึงเฉพาะวันที่ 27, 28, 29 ทีละวัน)
     -> วางทับใน Google Sheet แท็บ "Waste " (gid=1225299819) ตามคอลัมน์เดือนและบล็อกของวันที่นั้นๆ
     -> รอบเวลาดึงอัตโนมัติ: ทุกๆ 8 ชั่วโมง
===============================================================================
คำสั่งรัน:
  - รันดึงข้อมูลทั้ง 2 หน้าทันที 1 ครั้ง:
      python sync_tableau_to_gsheet.py
  - รันดึงเฉพาะหน้า Cons-Output (ทุก 4 ชม.):
      python sync_tableau_to_gsheet.py --mode con-out
  - รันดึงเฉพาะหน้า WASTE ย้อนหลัง 3 วัน ไม่รวมวันนี้ (ทุก 8 ชม.):
      python sync_tableau_to_gsheet.py --mode waste
  - รันโหมดตั้งเวลาอัตโนมัติต่อเนื่อง (Cons-Output ทุก 4 ชม. + WASTE ทุก 8 ชม.):
      python sync_tableau_to_gsheet.py --loop
===============================================================================
"""

import os
import sys
import glob
import time
import json
import shutil
import datetime
import subprocess
import urllib.request
import urllib.error

# ==============================================================================
# ตั้งค่าหลัก (Configuration)
# ==============================================================================
TABLEAU_CON_OUT_URL = "http://192.168.110.109:9000/#/views/Cons-Out/Cons-Output?:iid=1"
TABLEAU_WASTE_URL = "http://192.168.110.109:9000/#/views/Cons-Out/WASTE?:iid=1"

GOOGLE_SHEET_ID = "1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI"
GOOGLE_SHEET_CON_OUT_EDIT_URL = f"https://docs.google.com/spreadsheets/d/{GOOGLE_SHEET_ID}/edit?gid=0#gid=0"
GOOGLE_SHEET_WASTE_EDIT_URL = f"https://docs.google.com/spreadsheets/d/{GOOGLE_SHEET_ID}/edit?gid=1225299819#gid=1225299819"
GOOGLE_SHEET_CON_OUT_CSV_URL = f"https://docs.google.com/spreadsheets/d/{GOOGLE_SHEET_ID}/gviz/tq?tqx=out:csv&gid=0"

DOWNLOADS_DIR = os.path.join(os.path.expanduser("~"), "Downloads")
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.path.join(SCRIPT_DIR, "tableau_sync_config.json")

MONTH_NAMES_EN = {
    1: "January", 2: "February", 3: "March", 4: "April",
    5: "May", 6: "June", 7: "July", 8: "August",
    9: "September", 10: "October", 11: "November", 12: "December"
}

# แผนที่บรรทัดเริ่มต้นของแต่ละวัน (วันที่ 1 - 31) ในแท็บ "Waste " ของ Google Sheet
WASTE_DAY_START_ROWS = {
    1: 1, 2: 24, 3: 49, 4: 73, 5: 99, 6: 128, 7: 154, 8: 181, 9: 206, 10: 232,
    11: 260, 12: 287, 13: 312, 14: 336, 15: 360, 16: 386, 17: 412, 18: 439, 19: 465, 20: 490,
    21: 515, 22: 541, 23: 566, 24: 590, 25: 615, 26: 639, 27: 666, 28: 692, 29: 716, 30: 742, 31: 768
}


def col_num_to_letter(n: int) -> str:
    """แปลงเลขคอลัมน์ (1-based) เป็นตัวอักษรคอลัมน์ Excel/Google Sheet เช่น 1->A, 91->CM"""
    result = ""
    while n > 0:
        n, rem = divmod(n - 1, 26)
        result = chr(65 + rem) + result
    return result


def load_config():
    default_cfg = {
        "webhook_url": "",
        "tableau_username": "administrator",
        "tableau_password": "",
        "auto_current_month": True,
        "con_out_interval_hours": 4,
        "waste_interval_hours": 8,
        "waste_lookback_days": 3
    }
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                default_cfg.update(data)
        except Exception:
            pass
    else:
        try:
            with open(CONFIG_FILE, "w", encoding="utf-8") as f:
                json.dump(default_cfg, f, indent=2, ensure_ascii=False)
        except Exception:
            pass
    return default_cfg


def ensure_playwright_installed():
    """ตรวจสอบและติดตั้ง playwright อัตโนมัติหากยังไม่มี"""
    try:
        import playwright  # noqa: F401
        return True
    except ImportError:
        print("[ระบบ] กำลังติดตั้งไลบรารี playwright สำหรับสั่งงาน Chrome อัตโนมัติ...")
        try:
            subprocess.check_call([sys.executable, "-m", "pip", "install", "playwright"])
            return True
        except Exception as e:
            print(f"[แจ้งเตือน] ไม่สามารถติดตั้ง playwright อัตโนมัติได้: {e}")
            return False


def prepare_chrome_profile_clone():
    """
    คัดลอกไฟล์รหัสผ่านและคุกกี้จาก Chrome Profile จริงของผู้ใช้
    เพื่อให้เปิด Chrome อัตโนมัติได้แม้ว่าผู้ใช้จะเปิด Chrome ทิ้งไว้อยู่
    """
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    real_user_data = os.path.join(local_app_data, "Google", "Chrome", "User Data")
    clone_user_data = os.path.join(SCRIPT_DIR, "data", "chrome_automation_profile")

    os.makedirs(os.path.join(clone_user_data, "Default"), exist_ok=True)

    src_local_state = os.path.join(real_user_data, "Local State")
    dst_local_state = os.path.join(clone_user_data, "Local State")
    if os.path.exists(src_local_state):
        try:
            shutil.copy2(src_local_state, dst_local_state)
        except Exception:
            pass

    for fname in ["Login Data", "Login Data For Account", "Preferences", "Web Data"]:
        src_f = os.path.join(real_user_data, "Default", fname)
        dst_f = os.path.join(clone_user_data, "Default", fname)
        if os.path.exists(src_f):
            try:
                shutil.copy2(src_f, dst_f)
            except Exception:
                pass

    return clone_user_data


def get_waste_target_dates(lookback_days: int = 3):
    """
    คำนวณวันที่ย้อนหลัง 3 วัน นับจากวันปัจจุบัน โดยไม่รวมวันล่าสุด (วันนี้)
    ตัวอย่าง: ถ้าวันนี้คือ 30/11/2026 -> จะได้ [27/11/2026, 28/11/2026, 29/11/2026]
    """
    today = datetime.date.today()
    target_dates = []
    for offset in range(lookback_days, 0, -1):  # 3, 2, 1 (ไม่รวม 0 คือวันนี้)
        d = today - datetime.timedelta(days=offset)
        target_dates.append(d)
    return target_dates


def auto_sign_in_tableau(page, cfg: dict):
    """คลิกปุ่ม Sign In อัตโนมัติบนหน้าล็อกอินของ Tableau"""
    try:
        sign_in_btn = page.locator(
            "button:has-text('Sign In'), input[type='submit'], [data-tb-test-id='login-button']"
        ).first
        if sign_in_btn.is_visible(timeout=5000):
            print("      -> พบหน้าล็อกอิน Tableau...")
            user_input = page.locator("input[name='username'], input[type='text']").first
            pass_input = page.locator("input[name='password'], input[type='password']").first

            if cfg.get("tableau_username") and user_input.is_visible():
                if not user_input.input_value():
                    user_input.fill(cfg["tableau_username"])

            if cfg.get("tableau_password") and pass_input.is_visible():
                if not pass_input.input_value():
                    pass_input.fill(cfg["tableau_password"])

            time.sleep(1.0)
            cur_pass_val = pass_input.input_value() if pass_input.is_visible() else ""
            if cur_pass_val:
                print("      -> คลิกปุ่ม [Sign In ->] อัตโนมัติ!")
                sign_in_btn.click()
            else:
                print("      -> กรุณาคลิกช่องรหัสผ่านเพื่อเลือกรหัสที่บันทึกไว้ ระบบจะกด Sign In ต่อให้อัตโนมัติ...")
                for _ in range(45):
                    if "#/views/" in page.url and "signin" not in page.url:
                        break
                    if pass_input.is_visible() and len(pass_input.input_value()) > 0:
                        sign_in_btn.click()
                        break
                    time.sleep(1.0)
    except Exception:
        pass


def trigger_crosstab_download(page, save_prefix: str):
    """กดปุ่ม Download -> Crosstab -> Download บนหน้า Tableau View ปัจจุบัน"""
    with page.expect_download(timeout=45000) as download_info:
        dl_toolbar_btn = page.locator(
            "button:has-text('Download'), [data-tb-test-id='download-flyout-button'], [id*='download']"
        ).first
        dl_toolbar_btn.click(timeout=15000)
        time.sleep(1.2)

        crosstab_item = page.locator(
            "text='Crosstab', [data-tb-test-id='download-crosstab-MenuItem']"
        ).first
        crosstab_item.click(timeout=10000)
        time.sleep(1.5)

        modal_dl_btn = page.locator(
            "[data-tb-test-id='export-crosstab-export-Button'], .tab-modal-dialog button:has-text('Download'), button:has-text('Download')"
        ).last
        modal_dl_btn.click(timeout=10000)

    download = download_info.value
    ts_str = datetime.datetime.now().strftime("%Y-%m-%dT%H%M%S")
    save_name = f"{save_prefix} - {ts_str}.csv"
    save_path = os.path.join(DOWNLOADS_DIR, save_name)
    download.save_as(save_path)
    return save_path


def select_tableau_day_filter(page, target_year: int, target_month_name: str, target_day: int):
    """
    เลือกตัวกรองในหน้า Tableau WASTE:
      - Year of Posting Date = target_year (เช่น 2026)
      - Month of Posting Date = target_month_name (เช่น November)
      - Day of Posting Date = เฉพาะวันที่ target_day วันเดียว (ติ๊ก All ออก แล้วติ๊กเฉพาะเลขวันนั้น แล้วกด Apply)
    """
    day_str = str(target_day)
    print(f"      -> กำลังเลือกตัวกรองใน Tableau: ปี {target_year} | เดือน {target_month_name} | วันที่ {day_str}...")

    # ค้นหาในทุก frame (เพราะ Tableau View อยู่ใน iframe)
    all_frames = [page] + list(page.frames)
    for frame in all_frames:
        try:
            # มองหาตัวกรอง Day of P...
            day_filter_box = frame.locator("[class*='CategoricalFilter'], .tabComboBox, [title*='Day of']").first
            if not day_filter_box.is_visible(timeout=800):
                continue

            # คลิกเปิด Dropdown ของ Day of Posting Date (ปกติคือ Dropdown ตัวที่ 3 ถัดจาก Year และ Month)
            combos = frame.locator(".tabComboBox")
            if combos.count() >= 3:
                combos.nth(2).click()
            else:
                day_filter_box.click()
            time.sleep(1.2)

            # 1. คลิก (All) เพื่อยกเลิกการเลือกทั้งหมดก่อน
            all_checkbox = frame.locator("text='(All)'").first
            if all_checkbox.is_visible(timeout=2000):
                all_checkbox.click()
                time.sleep(0.6)

            # 2. คลิกเลือกเฉพาะเลขวันที่ต้องการ เช่น '27', '28', '29'
            day_item = frame.locator(f".tabMenuItem:has-text('{day_str}'), label:text-is('{day_str}'), span:text-is('{day_str}')").first
            if day_item.is_visible(timeout=2000):
                day_item.click()
                time.sleep(0.6)

            # 3. กดปุ่ม Apply (Ap...) ด้านล่าง Dropdown
            apply_btn = frame.locator("button:has-text('Apply'), button:has-text('Ap'), .tabMenuApplyButton").first
            if apply_btn.is_visible(timeout=1500):
                apply_btn.click()
            else:
                page.keyboard.press("Escape")

            time.sleep(3.5)
            return True
        except Exception:
            continue

    return False


# ==============================================================================
# ส่วนการแปลงไฟล์ CSV จาก Tableau ให้ตรงกับโครงสร้าง Google Sheet 100%
# ==============================================================================
def decode_tableau_csv_bytes(file_path: str) -> list:
    """อ่านไฟล์ CSV ของ Tableau (UTF-16LE Tab-separated) ออกมาเป็น list ของบรรทัด"""
    raw_bytes = open(file_path, "rb").read()
    text = ""
    for enc in ("utf-16", "utf-16-le", "utf-8-sig", "utf-8", "cp874"):
        try:
            text = raw_bytes.decode(enc)
            if "\t" in text or "," in text:
                break
        except Exception:
            continue
    return [line.strip("\r") for line in text.splitlines() if line.strip()]


def parse_tableau_con_out_csv(file_path: str):
    """
    อ่านไฟล์ Cons-Output_crosstab.csv (25 คอลัมน์ A-Y)
    ตัดแถวหัวตารางและตัดแถวสุดท้าย Grand Total ออก
    """
    lines = decode_tableau_csv_bytes(file_path)
    if not lines:
        return [], [], ""

    sep = "\t" if "\t" in lines[0] else ","
    header = [c.strip().strip('"') for c in lines[0].split(sep)]

    data_rows = []
    detected_month_key = ""

    for line in lines[1:]:
        cols = [c.strip().strip('"') for c in line.split(sep)]
        if not cols or not cols[0]:
            continue
        first_col = cols[0]
        if "grand total" in first_col.lower() or first_col.lower() == "total":
            continue

        while len(cols) < 25:
            cols.append("")
        cols = cols[:25]

        if not detected_month_key and "/" in first_col:
            parts = first_col.split()[-1].split("/")
            if len(parts) >= 3:
                detected_month_key = f"{parts[1]}/{parts[2]}"

        data_rows.append(cols)

    return header, data_rows, detected_month_key


def parse_tableau_waste_csv_to_7cols(file_path: str):
    """
    แปลงไฟล์ WASTE_crosstab.csv จาก Tableau ให้เป็นตาราง 7 คอลัมน์ตามโครงสร้างในชีต 'Waste ':
      - ตัดคอลัมน์ที่ 1 (Reason Group Code เช่น MKT, PLAN, PD, RM) ออก
      - คอลัมน์ที่ 1: Reason Code (เช่น BL60, BL32, BL33, ..., Total)
      - คอลัมน์ที่ 2: Description (LFB Golive$Reason Code)
      - คอลัมน์ที่ 3: รหัสตัวเลขคอลัมน์สุดท้ายก่อนถึง BHS (เช่น 20102, 30104, 46100)
      - คอลัมน์ที่ 4: BHS
      - คอลัมน์ที่ 5: ISOWA (ถ้าวันนั้นไม่มี ISOWA จะเว้นว่างหรือเรียงตามชีต)
      - คอลัมน์ที่ 6: YUELI
      - คอลัมน์ที่ 7: Grand Total
    """
    lines = decode_tableau_csv_bytes(file_path)
    if not lines:
        return []

    sep = "\t" if "\t" in lines[0] else ","
    raw_rows = [[c.strip().strip('"') for c in line.split(sep)] for line in lines]

    # ค้นหาบรรทัด Header ที่มีคำว่า "Reason Code"
    header_idx = -1
    header_row = []
    for idx, r in enumerate(raw_rows):
        if any("reason code" in c.lower() for c in r):
            header_idx = idx
            header_row = r
            break

    if header_idx == -1:
        return []

    # หาตำแหน่งคอลัมน์ในไฟล์ Tableau CSV
    rc_col = 1
    desc_col = 2
    bhs_col = -1
    isowa_col = -1
    yueli_col = -1
    total_col = -1

    for c_idx, h_val in enumerate(header_row):
        h_up = h_val.upper().strip()
        if h_up == "REASON CODE":
            rc_col = c_idx
        elif "DESCRIPTION" in h_up:
            desc_col = c_idx
        elif h_up == "BHS":
            bhs_col = c_idx
        elif h_up == "ISOWA":
            isowa_col = c_idx
        elif h_up == "YUELI":
            yueli_col = c_idx
        elif "GRAND TOTAL" in h_up or h_up == "TOTAL":
            total_col = c_idx

    # คอลัมน์รหัสตัวเลขตัวสุดท้ายก่อนถึง BHS (เช่น 46100, 30104, 20102)
    first_machine_col = min([c for c in [bhs_col, isowa_col, yueli_col, total_col] if c > desc_col], default=desc_col + 1)
    dim_col = first_machine_col - 1 if first_machine_col > desc_col + 1 else -1
    dim_header_label = header_row[dim_col] if (dim_col != -1 and dim_col < len(header_row)) else ""

    grid_7cols = []
    # แถวหัวตารางในบล็อกของแต่ละวัน: Reason Code | Description (LFB Golive$Reason Code) | <dim> | BHS | ISOWA | YUELI | Grand Total
    grid_7cols.append([
        "Reason Code",
        "Description (LFB Golive$Reason Code)",
        dim_header_label,
        "BHS",
        "ISOWA" if isowa_col != -1 else "",
        "YUELI",
        "Grand Total"
    ])

    def get_cell(row_arr, col_i):
        if col_i == -1 or col_i >= len(row_arr):
            return ""
        return row_arr[col_i]

    for r in raw_rows[header_idx + 1:]:
        if not r:
            continue
        first_c = r[0] if len(r) > 0 else ""
        rc_val = get_cell(r, rc_col)
        desc_val = get_cell(r, desc_col)

        if "grand total" in first_c.lower() or rc_val.lower() == "total":
            rc_val = "Total"
            desc_val = "Total"

        if not rc_val:
            continue

        row_7 = [
            rc_val,
            desc_val,
            get_cell(r, dim_col),
            get_cell(r, bhs_col),
            get_cell(r, isowa_col),
            get_cell(r, yueli_col),
            get_cell(r, total_col)
        ]
        grid_7cols.append(row_7)

    return grid_7cols


def parse_num(val):
    if val is None:
        return 0
    s = str(val).replace(",", "").replace("%", "").strip()
    if not s:
        return 0
    try:
        return float(s)
    except Exception:
        return 0


def update_local_dashboard_cache_con_out(data_rows: list):
    """อัปเดตไฟล์ data/imported_data.json สำหรับข้อมูล con out"""
    imported_path = os.path.join(SCRIPT_DIR, "data", "imported_data.json")
    imported = {"con_out": {}, "waste": {}}
    if os.path.exists(imported_path):
        try:
            with open(imported_path, "r", encoding="utf-8") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    imported.update(loaded)
        except Exception:
            pass

    if "con_out" not in imported or not isinstance(imported["con_out"], dict):
        imported["con_out"] = {}

    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    for row in data_rows:
        raw_date = row[0]
        clean_date = raw_date.split()[-1] if " " in raw_date else raw_date
        imported["con_out"][clean_date] = {
            "date": clean_date,
            "raw_date": raw_date,
            "isowa_consum": round(parse_num(row[1])),
            "isowa_output": round(parse_num(row[2])),
            "bhs_consum": round(parse_num(row[7])),
            "bhs_output": round(parse_num(row[8])),
            "yueli_consum": round(parse_num(row[13])),
            "yueli_output": round(parse_num(row[14])),
            "updated_at": now_str
        }

    os.makedirs(os.path.dirname(imported_path), exist_ok=True)
    with open(imported_path, "w", encoding="utf-8") as f:
        json.dump(imported, f, indent=2, ensure_ascii=False)


def post_to_webhook(webhook_url: str, payload: dict):
    """ส่ง JSON Payload ไปยัง Google Apps Script Web App URL"""
    req = urllib.request.Request(
        webhook_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST"
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        res_body = resp.read().decode("utf-8")
        return json.loads(res_body)


def copy_tsv_to_windows_clipboard(rows_2d: list):
    """คัดลอกตาราง 2 มิติลงใน Clipboard ของ Windows พร้อมกด Ctrl+V วางทับใน Google Sheet ได้ทันที"""
    tsv_lines = ["\t".join(str(c) for c in row) for row in rows_2d]
    tsv_text = "\r\n".join(tsv_lines)
    try:
        p = subprocess.Popen(["clip"], stdin=subprocess.PIPE, shell=True)
        p.communicate(input=tsv_text.encode("utf-16-le"))
        return True
    except Exception:
        return False


def find_target_row_in_con_out_sheet(first_date_str: str):
    """ค้นหาแถวเริ่มต้นของเดือนที่โหลดมาในแท็บ 'con out'"""
    try:
        req = urllib.request.Request(GOOGLE_SHEET_CON_OUT_CSV_URL, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            csv_text = resp.read().decode("utf-8", errors="ignore")
        lines = csv_text.splitlines()
        date_token = first_date_str.split()[-1]
        for idx, line in enumerate(lines):
            if date_token in line:
                return idx + 1
        return len(lines) + 1
    except Exception:
        return None


def find_latest_file(pattern_str: str):
    files = glob.glob(os.path.join(DOWNLOADS_DIR, pattern_str))
    if not files:
        return None
    files.sort(key=os.path.getmtime, reverse=True)
    return files[0]


# ==============================================================================
# งานที่ 1: ดึงหน้า Cons-Output (ทั้งเดือนปัจจุบัน) -> วางในแท็บ "con out" (ทุก 4 ชั่วโมง)
# ==============================================================================
def run_sync_con_out(cfg: dict, use_existing_only: bool = False):
    now = datetime.datetime.now()
    target_year = now.year
    target_month_name = MONTH_NAMES_EN[now.month]

    print("\n" + "=" * 78)
    print(f"  [งานที่ 1 - ทุก 4 ชม.] ดึงข้อมูล Cons-Output (เดือน {target_month_name} {target_year}) -> แท็บ 'con out'")
    print("=" * 78)

    csv_file = None
    if not use_existing_only and ensure_playwright_installed():
        from playwright.sync_api import sync_playwright
        clone_profile_dir = prepare_chrome_profile_clone()
        try:
            with sync_playwright() as p:
                context = p.chromium.launch_persistent_context(
                    user_data_dir=clone_profile_dir,
                    channel="chrome",
                    headless=False,
                    accept_downloads=True,
                    downloads_path=DOWNLOADS_DIR,
                    viewport={"width": 1440, "height": 900},
                    args=["--disable-blink-features=AutomationControlled"]
                )
                page = context.pages[0] if context.pages else context.new_page()
                page.goto(TABLEAU_CON_OUT_URL, wait_until="domcontentloaded", timeout=60000)
                time.sleep(2.5)
                auto_sign_in_tableau(page, cfg)

                page.wait_for_url("**/views/Cons-Out/**", timeout=60000)
                time.sleep(6.0)
                csv_file = trigger_crosstab_download(page, "Cons-Output_crosstab")
                print(f"      -> ดาวน์โหลด Cons-Output สำเร็จ: {csv_file}")
                time.sleep(1.0)
                context.close()
        except Exception as e:
            print(f"      [แจ้งเตือน] ดึงผ่านหน้าเว็บอัตโนมัติไม่สำเร็จ ({e}) กำลังใช้ไฟล์ล่าสุดใน Downloads...")

    if not csv_file or not os.path.exists(csv_file):
        csv_file = find_latest_file("Cons-Output_crosstab*.csv")

    if not csv_file or not os.path.exists(csv_file):
        print("      [ข้อผิดพลาด] ไม่พบไฟล์ Cons-Output_crosstab.csv ในโฟลเดอร์ Downloads")
        return False

    _, data_rows, month_key = parse_tableau_con_out_csv(csv_file)
    if not data_rows:
        print("      [ข้อผิดพลาด] ไม่พบข้อมูลในไฟล์ Cons-Output")
        return False

    first_day = data_rows[0][0]
    last_day = data_rows[-1][0]
    print(f"      -> อ่านข้อมูลเดือน {month_key} สำเร็จ: {len(data_rows)} วัน ({first_day} ถึง {last_day})")

    update_local_dashboard_cache_con_out(data_rows)
    copy_tsv_to_windows_clipboard(data_rows)

    webhook_url = cfg.get("webhook_url", "").strip()
    if webhook_url:
        try:
            res = post_to_webhook(webhook_url, {"action": "update_con_out_full", "rows": data_rows})
            if res.get("success"):
                print(f"      ✅ อัปเดตลง Google Sheet แท็บ 'con out' อัตโนมัติสำเร็จ! (วางทับ {res.get('updatedCount', 0)} วัน, เพิ่มใหม่ {res.get('appendedCount', 0)} วัน)")
                return True
        except Exception as e:
            print(f"      [แจ้งเตือน] ส่งผ่าน Webhook ไม่สำเร็จ: {e}")

    target_row = find_target_row_in_con_out_sheet(first_day)
    range_str = f"A{target_row}" if target_row else "A303"
    print(f"      📌 คัดลอกตาราง Cons-Output ทั้งเดือน ({len(data_rows)} วัน) ลง Clipboard แล้ว -> ช่อง {range_str} ในแท็บ 'con out'")
    return True


# ==============================================================================
# งานที่ 2: ดึงหน้า WASTE (ย้อนหลัง 3 วัน ไม่ดึงวันนี้) -> วางในแท็บ "Waste " (ทุก 8 ชั่วโมง)
# ==============================================================================
def run_sync_waste_3days(cfg: dict, use_existing_only: bool = False):
    lookback = int(cfg.get("waste_lookback_days", 3) or 3)
    target_dates = get_waste_target_dates(lookback)
    date_labels = [f"{d.day}/{d.month}/{d.year}" for d in target_dates]

    print("\n" + "=" * 78)
    print(f"  [งานที่ 2 - ทุก 8 ชม.] ดึงข้อมูล WASTE ย้อนหลัง {lookback} วัน (ไม่รวมวันนี้)")
    print(f"  วันที่จะดึงไปวางทับในแท็บ 'Waste ': {', '.join(date_labels)}")
    print("=" * 78)

    downloaded_blocks = []

    if not use_existing_only and ensure_playwright_installed():
        from playwright.sync_api import sync_playwright
        clone_profile_dir = prepare_chrome_profile_clone()
        try:
            with sync_playwright() as p:
                context = p.chromium.launch_persistent_context(
                    user_data_dir=clone_profile_dir,
                    channel="chrome",
                    headless=False,
                    accept_downloads=True,
                    downloads_path=DOWNLOADS_DIR,
                    viewport={"width": 1440, "height": 900},
                    args=["--disable-blink-features=AutomationControlled"]
                )
                page = context.pages[0] if context.pages else context.new_page()
                page.goto(TABLEAU_WASTE_URL, wait_until="domcontentloaded", timeout=60000)
                time.sleep(2.5)
                auto_sign_in_tableau(page, cfg)

                page.wait_for_url("**/views/Cons-Out/WASTE**", timeout=60000)
                time.sleep(6.0)

                for d_obj in target_dates:
                    d_num = d_obj.day
                    m_num = d_obj.month
                    y_num = d_obj.year
                    m_name = MONTH_NAMES_EN[m_num]
                    d_str = f"{d_num}/{m_num}/{y_num}"

                    # เลือกตัวกรองเฉพาะวันที่นั้นใน Tableau แล้วกดดาวน์โหลด Crosstab
                    select_tableau_day_filter(page, y_num, m_name, d_num)
                    csv_path = trigger_crosstab_download(page, f"WASTE_crosstab_{y_num}-{m_num:02d}-{d_num:02d}")
                    print(f"      -> ดาวน์โหลด WASTE วันที่ {d_str} สำเร็จ: {csv_path}")

                    grid_7 = parse_tableau_waste_csv_to_7cols(csv_path)
                    if grid_7:
                        downloaded_blocks.append({
                            "day": d_num,
                            "month": m_num,
                            "year": y_num,
                            "dateStr": d_str,
                            "grid": grid_7
                        })

                context.close()
        except Exception as e:
            print(f"      [แจ้งเตือน] ดึงหน้า WASTE อัตโนมัติไม่สำเร็จ ({e}) กำลังตรวจสอบไฟล์ล่าสุดใน Downloads...")

    # หากทดสอบจากไฟล์ WASTE_crosstab*.csv ที่มีอยู่ในโฟลเดอร์ Downloads
    if not downloaded_blocks:
        pattern = os.path.join(DOWNLOADS_DIR, "WASTE_crosstab*.csv")
        files = sorted(glob.glob(pattern), key=os.path.getmtime, reverse=True)[:lookback]
        files.reverse()  # เรียงจากวันก่อนหน้า -> วันล่าสุดใน 3 วัน
        for idx, fpath in enumerate(files):
            d_obj = target_dates[idx] if idx < len(target_dates) else target_dates[-1]
            d_str = f"{d_obj.day}/{d_obj.month}/{d_obj.year}"
            grid_7 = parse_tableau_waste_csv_to_7cols(fpath)
            if grid_7:
                downloaded_blocks.append({
                    "day": d_obj.day,
                    "month": d_obj.month,
                    "year": d_obj.year,
                    "dateStr": d_str,
                    "grid": grid_7
                })
                print(f"      -> แปลงไฟล์ {os.path.basename(fpath)} สำหรับวันที่ {d_str} ({len(grid_7)} แถว)")

    if not downloaded_blocks:
        print("      [ข้อผิดพลาด] ไม่พบไฟล์ WASTE_crosstab.csv สำหรับนำเข้า")
        return False

    # ส่งไปวางทับใน Google Sheet แท็บ "Waste " ตามคอลัมน์เดือนและบรรทัดของวันที่นั้นๆ
    webhook_url = cfg.get("webhook_url", "").strip()
    if webhook_url:
        try:
            res = post_to_webhook(webhook_url, {
                "action": "update_waste_crosstab_block",
                "blocks": downloaded_blocks
            })
            if res.get("success"):
                print(f"      ✅ วางข้อมูล WASTE ย้อนหลัง {len(downloaded_blocks)} วัน ({', '.join(res.get('updatedDays', []))}) ลงแท็บ 'Waste ' อัตโนมัติสำเร็จ!")
                return True
        except Exception as e:
            print(f"      [แจ้งเตือน] ส่ง WASTE ผ่าน Webhook ไม่สำเร็จ: {e}")

    # แสดงตำแหน่งเซลล์ในแท็บ "Waste " ของแต่ละวันให้ชัดเจน
    for blk in downloaded_blocks:
        d_num = blk["day"]
        m_num = blk["month"]
        start_row = WASTE_DAY_START_ROWS.get(d_num, 1)
        start_col_num = ((m_num - 1) * 9) + 1
        col_letter = col_num_to_letter(start_col_num)
        print(f"      📌 วันที่ {blk['dateStr']} -> วางในแท็บ 'Waste ' ที่ช่อง {col_letter}{start_row} (แถวที่ {start_row}, คอลัมน์ {col_letter})")

    return True


# ==============================================================================
# โหมดตั้งเวลาทำงานอัตโนมัติ (Scheduler Loop: Cons-Output ทุก 4 ชม. / WASTE ทุก 8 ชม.)
# ==============================================================================
def run_scheduler_loop(cfg: dict):
    con_out_sec = float(cfg.get("con_out_interval_hours", 4) or 4) * 3600
    waste_sec = float(cfg.get("waste_interval_hours", 8) or 8) * 3600

    print("\n" + "#" * 78)
    print("  ⏰ เริ่มระบบดึงข้อมูล Tableau -> Google Sheet อัตโนมัติตามรอบเวลา")
    print(f"     - หน้า Cons-Output (ทั้งเดือนปัจจุบัน) : ดึงใหม่ทุกๆ {cfg.get('con_out_interval_hours', 4)} ชั่วโมง")
    print(f"     - หน้า WASTE (ย้อนหลัง 3 วัน ไม่รวมวันนี้): ดึงใหม่ทุกๆ {cfg.get('waste_interval_hours', 8)} ชั่วโมง")
    print("  (เปิดหน้าต่างนี้ทิ้งไว้ได้เลย กด Ctrl + C เมื่อต้องการหยุด)")
    print("#" * 78)

    last_con_out_ts = 0.0
    last_waste_ts = 0.0

    while True:
        now_ts = time.time()
        now_dt = datetime.datetime.now().strftime("%d/%m/%Y %H:%M:%S")

        if (now_ts - last_con_out_ts) >= con_out_sec:
            print(f"\n[{now_dt}] ถึงรอบดึงข้อมูล Cons-Output (ทุก 4 ชั่วโมง)...")
            try:
                run_sync_con_out(cfg, use_existing_only=False)
            except Exception as e:
                print(f"[ข้อผิดพลาด Cons-Output]: {e}")
            last_con_out_ts = time.time()

        if (now_ts - last_waste_ts) >= waste_sec:
            print(f"\n[{now_dt}] ถึงรอบดึงข้อมูล WASTE ย้อนหลัง 3 วัน (ทุก 8 ชั่วโมง)...")
            try:
                run_sync_waste_3days(cfg, use_existing_only=False)
            except Exception as e:
                print(f"[ข้อผิดพลาด WASTE]: {e}")
            last_waste_ts = time.time()

        next_con = datetime.datetime.fromtimestamp(last_con_out_ts + con_out_sec).strftime("%H:%M:%S")
        next_waste = datetime.datetime.fromtimestamp(last_waste_ts + waste_sec).strftime("%H:%M:%S")
        print(f"\n[สถานะ] รอรอบถัดไป... (Cons-Output รอบหน้า: {next_con} น. | WASTE รอบหน้า: {next_waste} น.)")
        time.sleep(60)


def register_windows_scheduled_tasks():
    """ลงทะเบียนใน Windows Task Scheduler ให้รันอัตโนมัติทุก 4 ชั่วโมง และทุก 8 ชั่วโมง"""
    py_exe = sys.executable
    script_path = os.path.abspath(__file__)

    cmd_con_out = f'"{py_exe}" "{script_path}" --mode con-out'
    cmd_waste = f'"{py_exe}" "{script_path}" --mode waste'

    try:
        subprocess.run([
            "schtasks", "/Create", "/F",
            "/SC", "HOURLY", "/MO", "4",
            "/TN", "NewdataPD_Tableau_ConOut_4Hours",
            "/TR", cmd_con_out
        ], check=True)
        subprocess.run([
            "schtasks", "/Create", "/F",
            "/SC", "HOURLY", "/MO", "8",
            "/TN", "NewdataPD_Tableau_Waste3Days_8Hours",
            "/TR", cmd_waste
        ], check=True)
        print("✅ ตั้งเวลาใน Windows Task Scheduler สำเร็จแล้ว!")
        print("   1. NewdataPD_Tableau_ConOut_4Hours      -> รันทุกๆ 4 ชั่วโมง")
        print("   2. NewdataPD_Tableau_Waste3Days_8Hours -> รันทุกๆ 8 ชั่วโมง")
    except Exception as e:
        print(f"[แจ้งเตือน] ไม่สามารถลงทะเบียน Task Scheduler ได้: {e}")


def main():
    cfg = load_config()
    use_existing = "--latest-file" in sys.argv

    if "--install-schedule" in sys.argv:
        register_windows_scheduled_tasks()
        return

    if "--loop" in sys.argv:
        run_scheduler_loop(cfg)
        return

    mode = "all"
    if "--mode" in sys.argv:
        idx = sys.argv.index("--mode")
        if idx + 1 < len(sys.argv):
            mode = sys.argv[idx + 1].lower()

    if mode in ("all", "con-out", "con_out"):
        run_sync_con_out(cfg, use_existing_only=use_existing)

    if mode in ("all", "waste"):
        run_sync_waste_3days(cfg, use_existing_only=use_existing)


if __name__ == "__main__":
    main()
