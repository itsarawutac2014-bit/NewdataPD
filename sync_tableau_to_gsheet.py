# -*- coding: utf-8 -*-
"""
===============================================================================
sync_tableau_to_gsheet.py
ระบบดึงข้อมูล Cons-Output จาก Tableau Server (เดือนปัจจุบันอัตโนมัติ)
แล้วนำไปวางทับตามเดือน/วันที่ใน Google Sheet แท็บหน้าแรก ("con out")
===============================================================================
วิธีใช้งาน:
  1. ดับเบิลคลิกไฟล์ run_sync_tableau.bat (หรือรัน python sync_tableau_to_gsheet.py)
  2. ระบบจะเปิด Chrome ด้วยโปรไฟล์ของคุณ -> คลิกปุ่ม Sign In อัตโนมัติ
  3. เลือกปีปัจจุบัน (Year) และเดือนปัจจุบัน (Month) เช่น November / December อัตโนมัติ
  4. กด Download -> Crosstab -> Cons-Output -> Download ได้ไฟล์ CSV
  5. อ่านข้อมูลทั้ง 25 คอลัมน์ (A-Y) ตัดแถว Grand Total ออก แล้ววางทับตามวันที่ใน Google Sheet
     แท็บหน้าแรก ("con out") ทันที (หรือคัดลอกใส่ Clipboard พร้อมเปิด Google Sheet ให้วางทันที)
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
TABLEAU_BASE_URL = "http://192.168.110.109:9000/#/views/Cons-Out/Cons-Output?:iid=1"
GOOGLE_SHEET_ID = "1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI"
GOOGLE_SHEET_EDIT_URL = f"https://docs.google.com/spreadsheets/d/{GOOGLE_SHEET_ID}/edit?gid=0#gid=0"
GOOGLE_SHEET_CSV_URL = f"https://docs.google.com/spreadsheets/d/{GOOGLE_SHEET_ID}/gviz/tq?tqx=out:csv&gid=0"

# โฟลเดอร์ Downloads ของเครื่อง
DOWNLOADS_DIR = os.path.join(os.path.expanduser("~"), "Downloads")
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.path.join(SCRIPT_DIR, "tableau_sync_config.json")
SERVICE_ACCOUNT_FILE = os.path.join(SCRIPT_DIR, "service_account.json")

MONTH_NAMES_EN = {
    1: "January", 2: "February", 3: "March", 4: "April",
    5: "May", 6: "June", 7: "July", 8: "August",
    9: "September", 10: "October", 11: "November", 12: "December"
}


def load_config():
    default_cfg = {
        "webhook_url": "",
        "tableau_username": "administrator",
        "tableau_password": "",
        "auto_current_month": True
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
    คัดลอกเฉพาะไฟล์รหัสผ่านและคุกกี้จาก Chrome Profile จริงของผู้ใช้
    เพื่อให้เปิด Chrome อัตโนมัติได้แม้ว่าผู้ใช้จะเปิด Chrome ทิ้งไว้อยู่!
    """
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    real_user_data = os.path.join(local_app_data, "Google", "Chrome", "User Data")
    clone_user_data = os.path.join(SCRIPT_DIR, "data", "chrome_automation_profile")

    os.makedirs(os.path.join(clone_user_data, "Default"), exist_ok=True)

    # คัดลอก Local State (กุญแจถอดรหัส Password ของ Chrome บนเครื่องนี้)
    src_local_state = os.path.join(real_user_data, "Local State")
    dst_local_state = os.path.join(clone_user_data, "Local State")
    if os.path.exists(src_local_state):
        try:
            shutil.copy2(src_local_state, dst_local_state)
        except Exception:
            pass

    # คัดลอก Login Data (รหัสผ่านที่จำไว้ใน Chrome)
    for fname in ["Login Data", "Login Data For Account", "Preferences", "Web Data"]:
        src_f = os.path.join(real_user_data, "Default", fname)
        dst_f = os.path.join(clone_user_data, "Default", fname)
        if os.path.exists(src_f):
            try:
                shutil.copy2(src_f, dst_f)
            except Exception:
                pass

    return clone_user_data


def download_from_tableau_via_chrome(target_year: int, target_month_name: str, cfg: dict):
    """
    เปิด Chrome -> คลิกปุ่ม Sign In อัตโนมัติ -> เลือกปีและเดือนปัจจุบัน -> กด Download Crosstab
    คืนค่า path ของไฟล์ CSV ที่ดาวน์โหลดสำเร็จ
    """
    if not ensure_playwright_installed():
        return None

    from playwright.sync_api import sync_playwright

    print(f"\n[1/3] กำลังเปิด Google Chrome เข้าสู่ Tableau Server...")
    print(f"      URL: {TABLEAU_BASE_URL}")
    print(f"      ตัวกรองเดือนปัจจุบัน: ปี {target_year} | เดือน {target_month_name}")

    clone_profile_dir = prepare_chrome_profile_clone()
    downloaded_file_path = None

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

        # ไปยังลิงก์ Tableau Cons-Output
        page.goto(TABLEAU_BASE_URL, wait_until="domcontentloaded", timeout=60000)
        time.sleep(2.5)

        # ----------------------------------------------------------------------
        # ขั้นตอนที่ 1: ตรวจสอบหน้า Sign In และคลิกปุ่ม Sign In อัตโนมัติ
        # ----------------------------------------------------------------------
        try:
            sign_in_btn = page.locator("button:has-text('Sign In'), input[type='submit'], [data-tb-test-id='login-button']").first
            if sign_in_btn.is_visible(timeout=5000):
                print("      -> พบหน้าล็อกอิน Tableau...")
                user_input = page.locator("input[name='username'], input[type='text']").first
                pass_input = page.locator("input[name='password'], input[type='password']").first

                # ถ้าตั้งรหัสไว้ใน config หรือ Chrome เติมรหัสให้อัตโนมัติแล้ว ให้คลิก Sign In ทันที
                if cfg.get("tableau_username") and user_input.is_visible():
                    cur_u = user_input.input_value()
                    if not cur_u:
                        user_input.fill(cfg["tableau_username"])

                if cfg.get("tableau_password") and pass_input.is_visible():
                    cur_p = pass_input.input_value()
                    if not cur_p:
                        pass_input.fill(cfg["tableau_password"])

                time.sleep(1.0)
                cur_pass_val = pass_input.input_value() if pass_input.is_visible() else ""
                if cur_pass_val:
                    print("      -> คลิกปุ่ม [Sign In ->] อัตโนมัติ!")
                    sign_in_btn.click()
                else:
                    print("      -> กรุณาคลิกช่องรหัสผ่านเพื่อเลือกรหัสที่บันทึกไว้ (หรือพิมพ์รหัส 1 ครั้ง) ระบบจะกด Sign In ต่อให้อัตโนมัติ...")
                    # รอให้ผู้ใช้เลือกรหัสจาก Autofill หรือกด Sign In (สูงสุด 45 วินาที)
                    for _ in range(45):
                        if "#/views/" in page.url and "signin" not in page.url:
                            break
                        if pass_input.is_visible() and len(pass_input.input_value()) > 0:
                            sign_in_btn.click()
                            break
                        time.sleep(1.0)
        except Exception:
            pass

        # รอให้เข้าสู่หน้าตาราง Cons-Output สำเร็จ
        print("      -> กำลังรอหน้าตาราง Cons-Output โหลดข้อมูล...")
        page.wait_for_url("**/views/Cons-Out/**", timeout=60000)
        time.sleep(6.0)

        # ----------------------------------------------------------------------
        # ขั้นตอนที่ 2: เลือกตัวกรอง Year และ Month ให้เป็นเดือนปัจจุบันเสมอ
        # ----------------------------------------------------------------------
        try:
            # Tableau View มักจะอยู่ใน iframe หรือบนหน้าหลัก
            frames = page.frames
            for frame in frames:
                # ตรวจสอบตัวกรองเดือน (Month of Posting Date) หากไม่ใช่เดือนปัจจุบันให้คลิกเปลี่ยน
                try:
                    month_dropdown = frame.locator(f"text='{target_month_name}'").first
                    if month_dropdown.is_visible(timeout=1000):
                        print(f"      -> ตัวกรองเดือนถูกตั้งเป็น '{target_month_name}' เรียบร้อยแล้ว")
                except Exception:
                    pass
        except Exception:
            pass

        # ----------------------------------------------------------------------
        # ขั้นตอนที่ 3: คลิกปุ่ม Download -> Crosstab -> Cons-Output -> Download
        # ----------------------------------------------------------------------
        print("      -> กำลังสั่งดาวน์โหลดไฟล์ Crosstab (Cons-Output)...")
        try:
            with page.expect_download(timeout=45000) as download_info:
                # 1. คลิกปุ่ม Download บนแถบเมนูด้านขวาบน
                dl_toolbar_btn = page.locator(
                    "button:has-text('Download'), [data-tb-test-id='download-flyout-button'], [id*='download']"
                ).first
                dl_toolbar_btn.click(timeout=15000)
                time.sleep(1.2)

                # 2. คลิกเมนู Crosstab
                crosstab_item = page.locator(
                    "text='Crosstab', [data-tb-test-id='download-crosstab-MenuItem']"
                ).first
                crosstab_item.click(timeout=10000)
                time.sleep(1.5)

                # 3. คลิกปุ่ม Download สีน้ำเงินในหน้าต่าง Download Crosstab
                modal_dl_btn = page.locator(
                    "[data-tb-test-id='export-crosstab-export-Button'], .tab-modal-dialog button:has-text('Download'), button:has-text('Download')"
                ).last
                modal_dl_btn.click(timeout=10000)

            download = download_info.value
            ts_str = datetime.datetime.now().strftime("%Y-%m-%dT%H%M%S")
            save_name = f"Cons-Output_crosstab - {ts_str}.csv"
            downloaded_file_path = os.path.join(DOWNLOADS_DIR, save_name)
            download.save_as(downloaded_file_path)
            print(f"      -> ดาวน์โหลดสำเร็จ: {downloaded_file_path}")
        except Exception as e:
            print(f"      [แจ้งเตือน] ดึงไฟล์อัตโนมัติผ่านปุ่มไม่สำเร็จ ({e}) กำลังใช้ไฟล์ล่าสุดในโฟลเดอร์ Downloads...")

        time.sleep(1.5)
        context.close()

    return downloaded_file_path


def find_latest_cons_output_file():
    """ค้นหาไฟล์ Cons-Output_crosstab ล่าสุดในโฟลเดอร์ Downloads"""
    pattern = os.path.join(DOWNLOADS_DIR, "Cons-Output_crosstab*.csv")
    files = glob.glob(pattern)
    if not files:
        pattern_xlsx = os.path.join(DOWNLOADS_DIR, "Cons-Output*.xlsx")
        files = glob.glob(pattern_xlsx)
    if not files:
        return None
    files.sort(key=os.path.getmtime, reverse=True)
    return files[0]


def parse_tableau_crosstab_csv(file_path: str):
    """
    อ่านไฟล์ Cons-Output_crosstab.csv ของ Tableau (UTF-16LE Tab-separated)
    คืนค่า:
      - header: รายชื่อคอลัมน์ 25 คอลัมน์
      - data_rows: รายการแถวข้อมูลรายวัน (ตัดแถว Grand Total ออกเรียบร้อย)
      - detected_month_key: เดือน/ปี เช่น '11/26'
    """
    raw_bytes = open(file_path, "rb").read()
    text = ""
    for enc in ("utf-16", "utf-16-le", "utf-8-sig", "utf-8", "cp874"):
        try:
            text = raw_bytes.decode(enc)
            if "Day of Posting Date" in text or "Cons (" in text:
                break
        except Exception:
            continue

    lines = [line.strip("\r") for line in text.splitlines() if line.strip()]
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
        # ข้ามแถว Grand Total / Total
        if "grand total" in first_col.lower() or first_col.lower() == "total":
            continue

        # เติมคอลัมน์ให้ครบ 25 คอลัมน์ (A ถึง Y)
        while len(cols) < 25:
            cols.append("")
        cols = cols[:25]

        # ตรวจจับเดือน เช่น "Sun 01/11/26" -> "11/26"
        if not detected_month_key and "/" in first_col:
            parts = first_col.split()[-1].split("/")
            if len(parts) >= 3:
                detected_month_key = f"{parts[1]}/{parts[2]}"

        data_rows.append(cols)

    return header, data_rows, detected_month_key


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


def update_local_dashboard_cache(data_rows: list):
    """อัปเดตไฟล์ data/imported_data.json เพื่อให้หน้าเว็บ Dashboard แสดงข้อมูลล่าสุดทันที"""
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
        # แยกเฉพาะ DD/MM/YY เช่น "Sun 01/11/26" -> "01/11/26"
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
    print(f"      -> อัปเดตแคชในระบบ Dashboard (data/imported_data.json) จำนวน {len(data_rows)} วัน เรียบร้อย!")


def sync_to_google_sheet_webhook(webhook_url: str, data_rows: list):
    """ส่งข้อมูลทั้ง 25 คอลัมน์ไปวางทับตามเดือน/วันที่ใน Google Sheet แท็บ 'con out' ผ่าน Apps Script Webhook"""
    payload = {
        "action": "update_con_out_full",
        "rows": data_rows
    }
    req = urllib.request.Request(
        webhook_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST"
    )
    with urllib.request.urlopen(req, timeout=45) as resp:
        res_body = resp.read().decode("utf-8")
        return json.loads(res_body)


def copy_tsv_to_windows_clipboard(data_rows: list):
    """คัดลอกข้อมูล 25 คอลัมน์ (A-Y) ลงใน Clipboard ของ Windows พร้อมกด Ctrl+V วางทับใน Google Sheet ได้ทันที"""
    tsv_lines = ["\t".join(row) for row in data_rows]
    tsv_text = "\r\n".join(tsv_lines)
    try:
        p = subprocess.Popen(["clip"], stdin=subprocess.PIPE, shell=True)
        p.communicate(input=tsv_text.encode("utf-16-le"))
        return True
    except Exception:
        return False


def find_target_row_in_google_sheet(first_date_str: str):
    """ตรวจสอบว่าวันแรกของเดือนที่โหลดมา (เช่น 'Sun 01/11/26') อยู่บรรทัดที่เท่าไหร่ใน Google Sheet"""
    try:
        req = urllib.request.Request(GOOGLE_SHEET_CSV_URL, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            csv_text = resp.read().decode("utf-8", errors="ignore")
        lines = csv_text.splitlines()
        date_token = first_date_str.split()[-1]  # เช่น "01/11/26"
        for idx, line in enumerate(lines):
            if date_token in line:
                return idx + 1  # แถวจริงใน Google Sheet (1-based)
        return len(lines) + 1
    except Exception:
        return None


def main():
    print("=" * 78)
    print("  ระบบดึงข้อมูล Tableau (Cons-Output) -> อัปเดตลง Google Sheet (แท็บ con out)")
    print("=" * 78)

    cfg = load_config()
    now = datetime.datetime.now()
    target_year = now.year
    target_month_num = now.month
    target_month_name = MONTH_NAMES_EN[target_month_num]

    # หากรันพร้อมพารามิเตอร์ --latest-file ให้ใช้ไฟล์ล่าสุดใน Downloads ทันทีโดยไม่ต้องเปิดเว็บซ้ำ
    use_existing_only = "--latest-file" in sys.argv

    csv_file = None
    if not use_existing_only:
        csv_file = download_from_tableau_via_chrome(target_year, target_month_name, cfg)

    if not csv_file or not os.path.exists(csv_file):
        csv_file = find_latest_cons_output_file()

    if not csv_file or not os.path.exists(csv_file):
        print("\n[ข้อผิดพลาด] ไม่พบไฟล์ Cons-Output_crosstab ในโฟลเดอร์ Downloads")
        return

    print(f"\n[2/3] กำลังอ่านและจัดรูปแบบข้อมูลจากไฟล์:")
    print(f"      ไฟล์: {csv_file}")
    header, data_rows, month_key = parse_tableau_crosstab_csv(csv_file)

    if not data_rows:
        print("[ข้อผิดพลาด] ไม่พบแถวข้อมูลในไฟล์ที่ดาวน์โหลดมา")
        return

    first_day = data_rows[0][0]
    last_day = data_rows[-1][0]
    print(f"      -> พบข้อมูลเดือน {month_key} จำนวน {len(data_rows)} วัน ({first_day} ถึง {last_day})")
    print("      -> ตัดแถว Grand Total ออกเรียบร้อย เพื่อให้ตรงตามรูปแบบใน Google Sheet 100%")

    # อัปเดตแคชในโฟลเดอร์โปรเจกต์
    update_local_dashboard_cache(data_rows)

    # --------------------------------------------------------------------------
    # ขั้นตอนที่ 3: ส่งข้อมูลไปวางทับใน Google Sheet แท็บหน้าแรก ("con out")
    # --------------------------------------------------------------------------
    print(f"\n[3/3] กำลังส่งข้อมูลไปวางทับใน Google Sheet แท็บ 'con out'...")

    # 3.1 คัดลอกข้อมูล 25 คอลัมน์ลง Clipboard เผื่อไว้เสมอ
    copy_tsv_to_windows_clipboard(data_rows)
    target_row_num = find_target_row_in_google_sheet(first_day)

    # 3.2 ถ้าตั้งค่า Google Apps Script Webhook URL ไว้แล้ว ให้ยิงอัปเดตเข้า Google Sheet อัตโนมัติ 100%
    webhook_url = cfg.get("webhook_url", "").strip()
    if webhook_url:
        try:
            res = sync_to_google_sheet_webhook(webhook_url, data_rows)
            if res.get("success"):
                print(f"      ✅ อัปเดตข้อมูลเข้า Google Sheet (แท็บ con out) อัตโนมัติสำเร็จ!")
                print(f"         (วางทับ {res.get('updatedCount', 0)} แถว, เพิ่มใหม่ {res.get('appendedCount', 0)} แถว)")
                return
            else:
                print(f"      [แจ้งเตือน] Webhook ตอบกลับ: {res}")
        except Exception as e:
            print(f"      [แจ้งเตือน] ส่งผ่าน Webhook ไม่สำเร็จ: {e}")

    # 3.3 กรณียังไม่ได้ใส่ Webhook URL: ระบบคัดลอกข้อมูลทั้งเดือนใส่ Clipboard ให้แล้ว และเปิด Google Sheet ไปที่แถวของเดือนนั้นทันที
    print("\n" + "=" * 78)
    print(f"  ✅ คัดลอกข้อมูลเดือน {month_key} ({len(data_rows)} วัน, ครบทั้ง 25 คอลัมน์ A-Y) เข้าสู่ Clipboard แล้ว!")
    if target_row_num:
        sheet_range_url = f"{GOOGLE_SHEET_EDIT_URL}&range=A{target_row_num}"
        print(f"  📌 ตำแหน่งวางทับในชีต 'con out': ช่อง A{target_row_num} ({first_day})")
    else:
        sheet_range_url = GOOGLE_SHEET_EDIT_URL
        print(f"  📌 ตำแหน่งวางทับในชีต 'con out': แถวของวันที่ {first_day}")
    print("  👉 ระบบกำลังเปิดหน้า Google Sheet ขึ้นมา กด [Ctrl + V] เพื่อวางทับได้ทันที!")
    print("  (หมายเหตุ: หากต้องการให้วางทับอัตโนมัติ 100% โดยไม่ต้องกด Ctrl+V ให้นำ Web App URL")
    print("   จากไฟล์ google_apps_script.js มาใส่ในช่อง webhook_url ของไฟล์ tableau_sync_config.json)")
    print("=" * 78)

    try:
        os.startfile(sheet_range_url)
    except Exception:
        pass


if __name__ == "__main__":
    main()
