
import json
import os
import sys
import time
import hashlib
import gzip
import urllib.request
import csv
import io
import re
import unicodedata
import tempfile

from datetime import datetime, timezone, timedelta


UA = {
    "User-Agent": "Mozilla/5.0 (personal research)",
    "Accept-Encoding": "gzip"
}

TW = timezone(timedelta(hours=8))

BASES = {
    "twse": "https://openapi.twse.com.tw/v1",
    "tpex": "https://www.tpex.org.tw/openapi/v1",
}

CODE_KEYS = [
    "Code",
    "SecuritiesCompanyCode",
    "證券代號",
    "公司代號",
    "股票代號",
    "基金代號"
]

SLEEP = 1.5


# =========================================================
# 資料格式正規化
# =========================================================

def normalize_text(value):
    if value is None:
        return ""

    return unicodedata.normalize(
        "NFKC",
        str(value).replace("\ufeff", "")
    ).strip()


def normalize_key(value):
    return re.sub(r"\s+", "", normalize_text(value))


def get_field(record, wanted):
    if not isinstance(record, dict):
        return None

    aliases = {
        "日期": ["日期", "Date"],
        "Date": ["Date", "日期"],
    }

    candidates = aliases.get(wanted, [wanted])

    for candidate in candidates:
        target = normalize_key(candidate)

        for key, value in record.items():
            if normalize_key(key) == target:
                if value is not None and str(value).strip():
                    return value

    return None


def parse_date(raw):
    """
    僅接受完整日期欄位：
    民國日期：1151102、115/11/02、115年11月2日
    西元日期：20261102、2026/11/02
    支援全形數字及常見分隔符號；不從任意文字中擷取數字當日期。
    """
    if raw is None:
        return None
    value = normalize_text(raw).strip().strip('"').strip("'")
    if not value:
        return None

    year_text = month_text = day_text = None
    separated = re.fullmatch(
        r"(?P<year>\d{3,4})\s*(?:[-/.]|年)\s*"
        r"(?P<month>\d{1,2})\s*(?:[-/.]|月)\s*"
        r"(?P<day>\d{1,2})\s*日?",
        value,
    )
    if separated:
        year_text = separated.group("year")
        month_text = separated.group("month")
        day_text = separated.group("day")
    elif re.fullmatch(r"\d{7,8}", value):
        if len(value) == 7:
            year_text, month_text, day_text = value[:3], value[3:5], value[5:7]
        else:
            year_text, month_text, day_text = value[:4], value[4:6], value[6:8]
    else:
        return None

    year = int(year_text)
    month = int(month_text)
    day = int(day_text)
    if len(year_text) == 3:
        if year < 1:
            return None
        year += 1911
    elif year < 1911:
        return None

    try:
        return datetime(year, month, day).date().isoformat()
    except (TypeError, ValueError, OverflowError):
        return None


def code_of(rec):
    for k in CODE_KEYS:
        value = get_field(rec, k)

        if value is not None and str(value).strip():
            return str(value).strip()

    return None

def fetch_twse_t86(fetch, fetch_date):
    """
    從證交所官方 T86 日報取得上市三大法人買賣超。
    15:30 的例行更新可能早於當日資料發布，因此回退查詢最近 8 個日曆日（含查詢當日），
    只接受官方回傳的非空 data/fields，並保留 API 實際回傳日期。
    """
    today = datetime.strptime(fetch_date, "%Y-%m-%d").date()
    last_error = None

    for offset in range(8):
        query_date = today - timedelta(days=offset)
        url = (
            "https://www.twse.com.tw/rwd/zh/fund/T86"
            "?date=%s&response=json&selectType=ALLBUT0999"
            % query_date.strftime("%Y%m%d")
        )

        try:
            payload = fetch(url)
            if not isinstance(payload, dict):
                raise ValueError("T86 回傳格式不是 JSON 物件")

            fields = payload.get("fields")
            rows = payload.get("data")
            if (
                not isinstance(fields, list)
                or not fields
                or not isinstance(rows, list)
                or not rows
            ):
                raise ValueError(
                    "T86 尚無可用資料，stat=%r"
                    % payload.get("stat")
                )

            if any(not isinstance(field, str) or not field.strip() for field in fields):
                raise ValueError("T86 欄位名稱缺漏或格式無效")
            if len(set(fields)) != len(fields):
                raise ValueError("T86 欄位名稱重複")
            records = []
            malformed_rows = 0
            for row in rows:
                if not isinstance(row, (list, tuple)) or len(row) != len(fields):
                    malformed_rows += 1
                    continue
                records.append(dict(zip(fields, row)))
            if malformed_rows:
                raise ValueError("T86 有 %d 筆資料列欄位數不符，拒絕部分匯入" % malformed_rows)
            if not records:
                raise ValueError("T86 沒有有效紀錄")
            if any(not code_of(record) for record in records):
                raise ValueError("T86 至少一筆紀錄缺少證券代號，拒絕部分匯入")

            raw_actual_date = payload.get("date")
            if raw_actual_date is None or not str(raw_actual_date).strip():
                actual_date = query_date.isoformat()
            else:
                actual_date = parse_date(raw_actual_date)
                if actual_date is None:
                    raise ValueError("T86 回傳的報表日期格式無效")
                if actual_date != query_date.isoformat():
                    raise ValueError("T86 回傳日期 %s 與查詢日期 %s 不一致" %
                                     (actual_date, query_date.isoformat()))
            return records, actual_date, url

        except Exception as exc:
            last_error = exc

    raise RuntimeError(
        "TWSE T86 最近 8 個日曆日均無可用資料：%r"
        % last_error
    )




# =========================================================
# JSON 讀寫
# =========================================================

def _twse_report_date(payload, query_date):
    raw_date = payload.get("date")
    parsed_date = parse_date(raw_date)
    if parsed_date != query_date.isoformat():
        raise ValueError(
            "TWSE RWD 報表日期與查詢日期不一致：%r != %s"
            % (raw_date, query_date.isoformat())
        )
    return parsed_date


def _twse_report_rows(fields, rows, required_fields, report_name):
    if not isinstance(fields, list) or not fields:
        raise ValueError("%s 欄位清單缺漏" % report_name)
    normalized_fields = [normalize_text(field) for field in fields]
    if any(not field for field in normalized_fields):
        raise ValueError("%s 欄位名稱空白" % report_name)
    if len(set(normalized_fields)) != len(normalized_fields):
        raise ValueError("%s 欄位名稱重複" % report_name)
    missing = sorted(set(required_fields) - set(normalized_fields))
    if missing:
        raise ValueError("%s 缺少必要欄位：%s" % (report_name, ", ".join(missing)))
    if not isinstance(rows, list) or not rows:
        raise ValueError("%s 沒有資料列" % report_name)

    records = []
    seen_codes = set()
    for index, row in enumerate(rows):
        if not isinstance(row, (list, tuple)) or len(row) != len(normalized_fields):
            raise ValueError("%s 第 %d 列欄位數不符，拒絕部分匯入" % (report_name, index + 1))
        record = dict(zip(normalized_fields, row))
        code = normalize_text(record.get("證券代號"))
        if not code:
            raise ValueError("%s 第 %d 列缺少證券代號" % (report_name, index + 1))
        if code in seen_codes:
            raise ValueError("%s 證券代號重複：%s" % (report_name, code))
        seen_codes.add(code)
        records.append(record)
    return records


def _twse_price_records(payload, query_date):
    if not isinstance(payload, dict) or normalize_text(payload.get("stat")).upper() != "OK":
        raise ValueError("TWSE MI_INDEX 尚無有效資料：%r" % (
            payload.get("stat") if isinstance(payload, dict) else type(payload).__name__
        ))
    report_date = _twse_report_date(payload, query_date)
    tables = payload.get("tables")
    if not isinstance(tables, list) or not tables:
        raise ValueError("TWSE MI_INDEX tables 缺漏")

    required = {
        "證券代號", "證券名稱", "成交股數", "成交筆數", "成交金額",
        "開盤價", "最高價", "最低價", "收盤價", "漲跌(+/-)", "漲跌價差"
    }
    selected = None
    selected_fields = None
    for table in tables:
        if not isinstance(table, dict):
            continue
        fields = table.get("fields")
        if not isinstance(fields, list):
            continue
        normalized = [normalize_text(field) for field in fields]
        if required.issubset(set(normalized)):
            selected = table
            selected_fields = normalized
            break
    if selected is None:
        raise ValueError("TWSE MI_INDEX 找不到每日收盤行情欄位表")

    raw_records = _twse_report_rows(
        selected_fields, selected.get("data"), required, "TWSE 每日收盤行情"
    )
    records = []
    for row in raw_records:
        direction = re.sub(r"<[^>]*>", "", str(row.get("漲跌(+/-)") or ""))
        direction = normalize_text(direction)
        delta = normalize_text(row.get("漲跌價差"))
        compact_delta = delta.replace(",", "").strip()
        if direction in ("+", "-") and re.fullmatch(r"(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)", compact_delta):
            magnitude = compact_delta.lstrip("+-")
            change = ("-" if direction == "-" else "+") + magnitude
        else:
            change = delta

        records.append({
            "Date": report_date,
            "Code": normalize_text(row.get("證券代號")),
            "Name": normalize_text(row.get("證券名稱")),
            "TradeVolume": normalize_text(row.get("成交股數")),
            "Transaction": normalize_text(row.get("成交筆數")),
            "TradeValue": normalize_text(row.get("成交金額")),
            "OpeningPrice": normalize_text(row.get("開盤價")),
            "HighestPrice": normalize_text(row.get("最高價")),
            "LowestPrice": normalize_text(row.get("最低價")),
            "ClosingPrice": normalize_text(row.get("收盤價")),
            "Change": change,
        })
    return records


def _twse_fiscal_period(value):
    period = normalize_text(value)
    match = re.fullmatch(r"([0-9]{3,4})\\s*[/.-]\\s*([1-4])", period)
    if match:
        year = int(match.group(1))
        if len(match.group(1)) == 3:
            year += 1911
        return "%dQ%d" % (year, int(match.group(2)))
    match = re.fullmatch(r"([0-9]{4})\\s*[Qq]\\s*([1-4])", period)
    if match:
        return "%dQ%d" % (int(match.group(1)), int(match.group(2)))
    return period


def _twse_valuation_records(payload, query_date):
    if not isinstance(payload, dict) or normalize_text(payload.get("stat")).upper() != "OK":
        raise ValueError("TWSE BWIBBU_d 尚無有效資料：%r" % (
            payload.get("stat") if isinstance(payload, dict) else type(payload).__name__
        ))
    report_date = _twse_report_date(payload, query_date)
    required = {
        "證券代號", "證券名稱", "殖利率(%)", "股利年度",
        "本益比", "股價淨值比", "財報年/季"
    }
    raw_records = _twse_report_rows(
        payload.get("fields"), payload.get("data"), required, "TWSE BWIBBU_d"
    )

    price_by_code = {}
    quote_snapshot = read_json("data/latest/twse_price.json")
    if isinstance(quote_snapshot, dict):
        quote_meta = quote_snapshot.get("meta")
        quote_rows = quote_snapshot.get("records")
        if (
            isinstance(quote_meta, dict)
            and quote_meta.get("data_date") == report_date
            and isinstance(quote_rows, list)
        ):
            for quote in quote_rows:
                if isinstance(quote, dict):
                    code = normalize_text(quote.get("Code"))
                    if code:
                        price_by_code[code] = normalize_text(quote.get("ClosingPrice"))

    records = []
    for row in raw_records:
        code = normalize_text(row.get("證券代號"))
        close_price = normalize_text(row.get("收盤價"))
        if not close_price:
            close_price = price_by_code.get(code, "")
        records.append({
            "Date": report_date,
            "Code": code,
            "Name": normalize_text(row.get("證券名稱")),
            "ClosePrice": close_price,
            "DividendYield": normalize_text(row.get("殖利率(%)")),
            "DividendYear": normalize_text(row.get("股利年度")),
            "PEratio": normalize_text(row.get("本益比")),
            "PBratio": normalize_text(row.get("股價淨值比")),
            "FiscalYearQuarter": _twse_fiscal_period(row.get("財報年/季")),
        })
    return records


def fetch_twse_dated_fallback(fetch, fetch_date, dataset_name, primary_records, primary_url):
    """
    若 TWSE OpenAPI 落後，回查最近 8 個日曆日的官方 RWD 日期報表。
    只有整張表的欄位、代號、列長度及報表日期全部有效，且日期晚於
    OpenAPI 快照時才採用；否則保留 OpenAPI 原始資料。
    """
    if dataset_name not in ("twse_price", "twse_etf_price", "twse_valuation"):
        raise ValueError("不支援的 TWSE 日期備援資料集：%s" % dataset_name)
    if not isinstance(primary_records, list) or not primary_records:
        return primary_records, None, primary_url, False

    primary_dates = {
        parse_date(get_field(record, "Date"))
        for record in primary_records
        if isinstance(record, dict)
    }
    if len(primary_dates) != 1 or None in primary_dates:
        # Preserve the original response so the standard strict date validator
        # rejects it instead of masking a malformed OpenAPI snapshot.
        return primary_records, None, primary_url, False
    primary_date = next(iter(primary_dates))

    today = datetime.strptime(fetch_date, "%Y-%m-%d").date()
    for offset in range(8):
        query_date = today - timedelta(days=offset)
        if query_date.isoformat() <= primary_date:
            break
        ymd = query_date.strftime("%Y%m%d")
        if dataset_name == "twse_valuation":
            url = (
                "https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d"
                "?date=%s&selectType=ALL&response=json" % ymd
            )
        else:
            url = (
                "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
                "?date=%s&type=ALLBUT0999&response=json" % ymd
            )
        try:
            payload = fetch(url)
            if dataset_name == "twse_valuation":
                records = _twse_valuation_records(payload, query_date)
            else:
                records = _twse_price_records(payload, query_date)
            if not records:
                raise ValueError("TWSE RWD 報表轉換後沒有紀錄")
            return records, query_date.isoformat(), url, True
        except Exception:
            # A missing report, incomplete table or mismatched response date
            # is a rejected candidate. Try the next older calendar day.
            continue

    return primary_records, primary_date, primary_url, False


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)

    except Exception:
        return None


def write_json(path, obj):
    folder = os.path.dirname(path) or "."
    os.makedirs(folder, exist_ok=True)
    fd, temporary_path = tempfile.mkstemp(
        prefix="." + os.path.basename(path) + ".",
        suffix=".tmp",
        dir=folder,
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
            f.flush()
            os.fsync(f.fileno())
        os.replace(temporary_path, path)
    except BaseException:
        try:
            os.close(fd)
        except OSError:
            pass
        try:
            os.unlink(temporary_path)
        except FileNotFoundError:
            pass
        raise


# =========================================================
# API 資料抓取：支援 JSON、CSV、GZIP
# =========================================================

def fetch_json(url, tries=4):
    last = None

    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)

            with urllib.request.urlopen(req, timeout=60) as r:
                status = getattr(r, "status", "unknown")

                content_type = r.headers.get(
                    "Content-Type", "unknown"
                )

                content_encoding = (
                    r.headers.get("Content-Encoding") or ""
                ).lower()

                body = r.read()

            if content_encoding == "gzip" or body[:2] == b"\x1f\x8b":
                body = gzip.decompress(body)

            if not body or not body.strip():
                raise ValueError(
                    f"API 回傳空白內容 "
                    f"(HTTP {status}, Content-Type: {content_type})"
                )

            text = body.decode("utf-8-sig").strip()

            if not text:
                raise ValueError("API 回傳內容解碼後為空白")

            # CSV
            if "csv" in content_type.lower():

                reader = csv.DictReader(
                    io.StringIO(text, newline="")
                )

                data = []

                for row in reader:
                    clean_row = {}

                    for key, value in row.items():
                        clean_key = normalize_text(key)

                        clean_value = (
                            normalize_text(value)
                            if value is not None
                            else None
                        )

                        clean_row[clean_key] = clean_value

                    data.append(clean_row)

                if not data:
                    raise ValueError("API 回傳 CSV 沒有資料")

                if not any(
                    key and str(key).strip()
                    for key in data[0].keys()
                ):
                    raise ValueError("CSV 沒有有效欄位名稱")

            # JSON
            else:
                try:
                    data = json.loads(text)

                except json.JSONDecodeError as e:
                    preview = (
                        text[:200]
                        .replace("\n", " ")
                        .replace("\r", " ")
                    )

                    raise ValueError(
                        f"API 回傳不是有效 JSON "
                        f"(HTTP {status}, Content-Type: {content_type})；"
                        f"內容開頭：{preview!r}"
                    ) from e

            return data

        except Exception as e:
            last = e

            if i < tries - 1:
                time.sleep(3 * (i + 1))

    raise RuntimeError(
        f"下載資料失敗，共嘗試 {tries} 次：{url}；"
        f"最後錯誤：{last!r}"
    ) from last


# =========================================================
# 資料集設定
# =========================================================

def D(
    name,
    market,
    path,
    kind,
    date_key=None,
    allow_empty=False,
    filt=True,
    fs=None,
    role=None,
    keep=None,
    min_rows=0,
    wlkey=None,
    usewl=None,
    single_date=False
):
    return dict(
        name=name,
        market=market,
        path=path,
        kind=kind,
        date_key=date_key,
        allow_empty=allow_empty,
        filt=filt,
        fs=fs,
        role=role,
        keep=keep,
        min_rows=min_rows,
        wlkey=wlkey,
        usewl=usewl,
        single_date=single_date
    )


DATASETS = [

    # 公司名單
    D(
        "twse_company", "twse",
        "/opendata/t187ap03_L", "static", "出表日期",
        filt=False, role="company", min_rows=300,
        keep=[
            "出表日期", "公司代號", "公司簡稱", "產業別",
            "上市日期", "已發行普通股數或TDR原股發行股數"
        ]
    ),

    D(
        "tpex_company", "tpex",
        "/mopsfin_t187ap03_O", "static", "Date",
        filt=False, role="company", min_rows=300,
        keep=[
            "Date", "SecuritiesCompanyCode",
            "CompanyAbbreviation", "SecuritiesIndustryCode",
            "DateOfListing", "IssueShares"
        ]
    ),

    # ETF 名單
    D(
        "twse_fund_list", "twse",
        "/opendata/t187ap47_L", "static", "出表日期",
        filt=False, role="company", wlkey="twse_fund",
        min_rows=100,
        keep=[
            "出表日期", "基金代號", "基金簡稱", "基金類型",
            "標的指數/追蹤指數名稱", "上市日期",
            "發行單位數/轉換數"
        ]
    ),

    D(
        "twse_etf_price", "twse",
        "/exchangeReport/STOCK_DAY_ALL", "daily", "Date",
        usewl="twse_fund", min_rows=100, single_date=True
    ),

    # 上市股票
    D(
        "twse_price", "twse",
        "/exchangeReport/STOCK_DAY_ALL", "daily", "Date",
        min_rows=300, single_date=True
    ),

    D(
        "twse_valuation", "twse",
        "/exchangeReport/BWIBBU_d", "daily", "Date",
        min_rows=300, single_date=True
    ),

    D(
        "twse_margin", "twse",
        "/exchangeReport/MI_MARGN", "daily", None
    ),

    D(
        "twse_institutional", "twse",
        "/fund/T86", "daily", None,
        filt=False, min_rows=300
    ),

    D(
        "twse_daytrade_list", "twse",
        "/exchangeReport/TWTB4U", "daily", "Date", single_date=True
    ),

    D(
        "twse_punish", "twse",
        "/announcement/punish", "daily", "Date",
        allow_empty=True
    ),

    D(
        "twse_notice", "twse",
        "/announcement/notice", "daily", "Date",
        allow_empty=True
    ),

    D(
        "twse_halt", "twse",
        "/exchangeReport/TWTAWU", "static", None,
        allow_empty=True
    ),

    D(
        "twse_revenue", "twse",
        "/opendata/t187ap05_L", "static", "出表日期"
    ),

    D(
        "twse_income", "twse",
        "/opendata/t187ap06_L_ci", "static", "出表日期",
        fs=("公司代號", "年度", "季別")
    ),

    D(
        "twse_balance", "twse",
        "/opendata/t187ap07_L_ci", "static", "出表日期",
        fs=("公司代號", "年度", "季別")
    ),

    D(
        "twse_dividend", "twse",
        "/opendata/t187ap45_L", "static", "出表日期"
    ),

    D(
        "twse_holidays", "twse",
        "/holidaySchedule/holidaySchedule", "static", None,
        filt=False
    ),

    D(
        "twse_index_taiex", "twse",
        "/indicesReport/MI_5MINS_HIST", "daily", "Date",
        filt=False
    ),

        # 臺灣50指數 CSV
    D(
        "twse_index_tw50", "twse",
        "/indicesReport/TAI50I", "daily", "Date",
        filt=False
    ),

    # 終止上市公司
    D(
        "twse_delisted", "twse",
        "/company/suspendListingCsvAndHtml", "static", None,
        filt=False
    ),

    # 上櫃股票
    D(
        "tpex_price", "tpex",
        "/tpex_mainboard_quotes", "daily", "Date",
        min_rows=700, single_date=True
    ),

    D(
        "tpex_valuation", "tpex",
        "/tpex_mainboard_peratio_analysis", "daily", "Date",
        min_rows=300, single_date=True
    ),

    D(
        "tpex_institutional", "tpex",
        "/tpex_3insti_daily_trading", "daily", "Date", single_date=True
    ),

    D(
        "tpex_margin", "tpex",
        "/tpex_mainboard_margin_balance", "daily", "Date", single_date=True
    ),

    D(
        "tpex_disposal", "tpex",
        "/tpex_disposal_information", "daily", "Date",
        allow_empty=True
    ),

    D(
        "tpex_warning", "tpex",
        "/tpex_trading_warning_information", "daily", "Date",
        allow_empty=True
    ),

    D(
        "tpex_revenue", "tpex",
        "/mopsfin_t187ap05_O", "static", "出表日期"
    ),

    D(
        "tpex_income", "tpex",
        "/mopsfin_t187ap06_O_ci", "static", "Date",
        fs=("SecuritiesCompanyCode", "Year", "Season")
    ),

    D(
        "tpex_balance", "tpex",
        "/mopsfin_t187ap07_O_ci", "static", "Date",
        fs=("SecuritiesCompanyCode", "年度", "季別")
    ),
]


# 歷史資料涵蓋範圍檢查
RANGE_CHECKS = [
    (
        "twse_monthly_range", "twse",
        "/exchangeReport/FMSRFK_ALL", "Month", "1101"
    ),
    (
        "twse_yearly_range", "twse",
        "/exchangeReport/FMNPTK_ALL", "Year", "1101"
    ),
]


# =========================================================
# 主要資料處理
# =========================================================

def process(cfg, whitelists, fetch_date, now_iso, first_seen, fetch):

    url = BASES[cfg["market"]] + cfg["path"]

    st = {
        "name": cfg["name"],
        "url": url
    }

    latest_path = "data/latest/%s.json" % cfg["name"]

    try:

        # TWSE T86 使用官方 RWD JSON；個股價格／估值在 OpenAPI 落後時，
        # 以同一官方日期報表補齊，避免只更新價格或只更新估值。
        if cfg["name"] == "twse_institutional":
            raw, dd, url = fetch_twse_t86(fetch, fetch_date)
            st["url"] = url
        elif cfg["name"] in ("twse_price", "twse_etf_price", "twse_valuation"):
            primary_records = fetch(url)
            raw, dd, selected_url, used_rwd = fetch_twse_dated_fallback(
                fetch, fetch_date, cfg["name"], primary_records, url
            )
            url = selected_url
            st["url"] = selected_url
            if used_rwd:
                st["note"] = "OpenAPI 尚未發布最新交易日，已改用證交所官方指定日期 RWD 報表"
        else:
            raw = fetch(url)
            dd = None

        if not isinstance(raw, list):
            raise ValueError("回傳不是清單")
        st["raw_count"] = len(raw)
        malformed_records = sum(not isinstance(record, dict) for record in raw)
        if malformed_records:
            raise ValueError("回傳含 %d 筆非物件紀錄，拒絕部分匯入" % malformed_records)

        # 取得資料日期；T86 日期由外層 JSON 的 date 欄位提供。
        if cfg["date_key"]:

            ds = [
                parse_date(get_field(r, cfg["date_key"]))
                for r in raw
            ]

            invalid_dates = sum(date is None for date in ds)
            if invalid_dates:
                raise ValueError(
                    "資料日期欄位有 %d 筆缺漏或格式無效，拒絕混入無法確認日期的紀錄"
                    % invalid_dates
                )
            distinct_dates = sorted(set(ds))
            if cfg.get("single_date") and len(distinct_dates) > 1:
                raise ValueError("單日快照包含多個資料日期：%s" % ", ".join(distinct_dates[:5]))
            dd = max(ds) if ds else None

        recs = raw

        # 公司名單過濾
        if cfg["filt"]:

            wl = whitelists.get(
                cfg["usewl"] or cfg["market"]
            )

            if not wl:
                raise ValueError("缺少公司名單，無法過濾")

            recs = [
                r for r in recs
                if code_of(r) in wl
            ]

        # 保留指定欄位
        if cfg["keep"]:

            recs = [
                {
                    k: get_field(r, k)
                    for k in cfg["keep"]
                }
                for r in recs
            ]

        st["kept_count"] = len(recs)

        if not recs and not cfg["allow_empty"]:
            raise ValueError("過濾後沒有資料")

        if len(recs) < cfg["min_rows"]:
            raise ValueError(
                "筆數過少(%d < %d)，疑似不完整"
                % (len(recs), cfg["min_rows"])
            )

        # 日期錯誤時輸出實際欄位及範例
        if recs and cfg["date_key"] and not dd:

            available_keys = (
                list(raw[0].keys())[:20]
                if raw else []
            )

            sample_value = (
                get_field(raw[0], cfg["date_key"])
                if raw else None
            )

            raise ValueError(
                "無法解析資料日期；"
                "設定日期欄位=%r；"
                "實際欄位=%r；"
                "日期欄位範例值=%r"
                % (
                    cfg["date_key"],
                    available_keys,
                    sample_value
                )
            )

        if dd and dd > fetch_date:
            st["warning"] = "資料日期晚於抓取日"
        elif dd and cfg["name"] == "twse_institutional" and dd < fetch_date:
            st["warning"] = "本次例行抓取時間早於 T86 報表發布時間，已回退使用最近可取得的官方交易日資料"

        st["data_date"] = dd

        old = read_json(latest_path)
        old_meta = old.get("meta") if isinstance(old, dict) else {}
        if not isinstance(old_meta, dict):
            old_meta = {}
        old_dd = parse_date(old_meta.get("data_date"))
        old_records = old.get("records") if isinstance(old, dict) else None
        old_name_matches = old_meta.get("name") in (None, cfg["name"])
        old_records_valid = (
            isinstance(old_records, list)
            and all(isinstance(record, dict) for record in old_records)
            and (
                (len(old_records) > 0 and len(old_records) >= cfg["min_rows"])
                or (len(old_records) == 0 and cfg["allow_empty"])
            )
        )
        old_record_dates_valid = True
        if old_records and cfg["date_key"]:
            old_record_dates = [
                parse_date(get_field(record, cfg["date_key"]))
                for record in old_records
            ]
            old_record_dates_valid = all(value is not None for value in old_record_dates)
            if old_record_dates_valid:
                old_record_dates_set = set(old_record_dates)
                old_record_dates_valid = max(old_record_dates) == old_dd
                if cfg.get("single_date"):
                    old_record_dates_valid = (
                        old_record_dates_valid and
                        len(old_record_dates_set) == 1 and
                        old_record_dates[0] == old_dd
                    )

        # A newer date is meaningful only if the old snapshot itself is a
        # structurally usable, date-consistent snapshot for this dataset.
        # Corrupt rows, mixed single-day dates, or a mismatched dataset marker
        # must not permanently block good updates.
        if (dd and old_dd and dd < old_dd and old_name_matches and
                old_records_valid and old_record_dates_valid):
            st["result"] = "stale_skipped"
            st["data_date"] = old_dd
            st["kept_count"] = len(old_records)
            st["note"] = (
                "來源回傳日期 %s 早於目前快照 %s；已保留目前可用資料"
                % (dd, old_dd)
            )
            return st, old_records

        # 計算雜湊值
        h = hashlib.sha256(
            json.dumps(
                recs,
                ensure_ascii=False,
                sort_keys=True
            ).encode("utf-8")
        ).hexdigest()

        payload = {
            "meta": {
                "name": cfg["name"],
                "source_url": url,
                "fetched_at": now_iso,
                "data_date": dd,
                "date_note": (
                    None if cfg["date_key"] or cfg["name"] == "twse_institutional"
                    else "來源沒有日期欄位，以抓取日為準"
                ),
                "raw_count": len(raw),
                "kept_count": len(recs),
                "filtered_to_listed_companies": bool(cfg["filt"]),
                "content_hash": h,
            },
            "records": recs,
        }

        changed = not (
            old
            and old.get("meta", {}).get("content_hash") == h
            and old.get("meta", {}).get("data_date") == dd
        )

        if changed:

            write_json(latest_path, payload)

            if cfg["kind"] == "daily":

                folder = dd or fetch_date

                write_json(
                    "data/history/%s/%s.json"
                    % (folder, cfg["name"]),
                    payload
                )

        else:
            # The source was fetched successfully even when its records did not change.
            # Refresh only the latest snapshot metadata; never create a duplicate
            # daily-history entry for an unchanged payload.
            write_json(latest_path, payload)

        st["result"] = (
            "ok" if changed
            else "unchanged"
        )

        # 財報首次被系統看到的日期
        if cfg["fs"]:

            ck, yk, sk = cfg["fs"]

            for r in raw:

                c = get_field(r, ck)
                y = get_field(r, yk)
                s = get_field(r, sk)

                if c and y and s:

                    key = "%s|%s|%s|%s" % (
                        cfg["name"],
                        str(c).strip(),
                        y,
                        s
                    )

                    if key not in first_seen:
                        first_seen[key] = fetch_date

        return st, recs

    except Exception as e:

        st["result"] = "failed"
        st["error"] = repr(e)

        # 特定資料來源失敗時沿用舊資料
        if cfg["name"] in (
            "twse_revenue",
            "tpex_revenue",
            "twse_delisted",
            "twse_institutional"
        ):

            old = read_json(latest_path)

            if (
                old
                and isinstance(old.get("records"), list)
                and old["records"]
            ):

                old_dd = (
                    old.get("meta", {})
                    .get("data_date")
                )

                st["result"] = "fallback_cached"
                st["data_date"] = old_dd
                st["kept_count"] = len(old["records"])

                st["note"] = (
                    "本次資料抓取失敗，沿用上次成功資料；"
                    "資料日期為 %s，並非本次更新"
                    % (old_dd or "未知")
                )

                return st, old["records"]

            # T86 是額外市場研究資料；沒有舊檔時也不應中斷每日主資料更新。
            if cfg["name"] == "twse_institutional":
                st["result"] = "unavailable_optional"
                st["note"] = (
                    "TWSE T86 本次與最近 7 日均無可用資料；"
                    "此欄位暫不顯示，不影響其他行情更新。"
                )
                return st, None

            # 終止上市資料不是行情計算必要資料
            if cfg["name"] == "twse_delisted":

                st["result"] = "unavailable_optional"

                st["note"] = (
                    "終止上市公司資料來源暫時無法取得，"
                    "目前沒有可沿用的舊資料。"
                )

                return st, None

        return st, None


# =========================================================
# 歷史資料範圍檢查
# =========================================================

def range_check(name, market, path, key, sample_code, fetch):

    url = BASES[market] + path

    st = {
        "name": name,
        "url": url
    }

    try:

        raw = [
            r for r in fetch(url)
            if isinstance(r, dict)
        ]

        vals = sorted({
            str(get_field(r, key))
            for r in raw
            if get_field(r, key)
        })

        mine = sorted({
            str(get_field(r, key))
            for r in raw
            if str(get_field(r, "Code")) == sample_code
            and get_field(r, key)
        })

        st.update(
            rows=len(raw),
            distinct_periods=len(vals),
            min=vals[0] if vals else None,
            max=vals[-1] if vals else None,
            sample_code=sample_code,
            sample_code_periods=len(mine),
            sample_first=mine[0] if mine else None,
            sample_last=mine[-1] if mine else None,
            result="ok"
        )

    except Exception as e:

        st["result"] = "failed"
        st["error"] = repr(e)

    return st


# =========================================================
# 主程式
# =========================================================

def main(fetch=fetch_json):

    now = datetime.now(TW)

    fetch_date = now.date().isoformat()

    first_seen = (
        read_json("data/index/financials_first_seen.json") or {}
    )

    whitelists = {}
    results = []
    request_cache = {}

    def cached_fetch(url):
        if url not in request_cache:
            request_cache[url] = fetch(url)
        return request_cache[url]

    for cfg in DATASETS:

        st, recs = process(
            cfg,
            whitelists,
            fetch_date,
            now.isoformat(),
            first_seen,
            cached_fetch
        )

        # 公司名單失敗時沿用舊名單
        if (
            cfg["role"] == "company"
            and st["result"] == "failed"
        ):

            old = read_json(
                "data/latest/%s.json" % cfg["name"]
            )

            if old and old.get("records"):

                recs = old["records"]

                st["result"] = "fallback_cached"

                st["note"] = (
                    "本次抓取失敗，沿用上次成功的名單"
                    "（資料日 %s）"
                    % old.get("meta", {}).get("data_date")
                )

        results.append(st)

        if (
            cfg["role"] == "company"
            and recs
            and st["result"] != "failed"
        ):

            whitelists[
                cfg["wlkey"] or cfg["market"]
            ] = {
                code_of(r)
                for r in recs
                if code_of(r)
            }

        time.sleep(SLEEP)

    # 歷史資料範圍檢查
    ranges = []

    for name, market, path, key, code in RANGE_CHECKS:

        ranges.append(
            range_check(
                name,
                market,
                path,
                key,
                code,
                cached_fetch
            )
        )

        time.sleep(SLEEP)

    failed = [
        r for r in results + ranges
        if r["result"] == "failed"
    ]

    status = {
        "run_at": now.isoformat(),
        "fetch_date": fetch_date,
        "failed_count": len(failed),
        "fallback_count": len([
            r for r in results
            if r["result"] == "fallback_cached"
        ]),
        "datasets": results,
        "ranges": ranges,
        "whitelist_sizes": {
            k: len(v)
            for k, v in whitelists.items()
        },
    }

    write_json("data/status.json", status)

    write_json(
        "data/index/financials_first_seen.json",
        first_seen
    )

    print(
        json.dumps(
            {
                "failed": [
                    (r["name"], r.get("error"))
                    for r in failed
                ],
                "fallback": [
                    (
                        r["name"],
                        r.get("note")
                    )
                    for r in results
                    if r["result"] == "fallback_cached"
                ],
                "unavailable": [
                    (
                        r["name"],
                        r.get("note")
                    )
                    for r in results
                    if r["result"] == "unavailable_optional"
                ],
                "ok": sum(
                    r["result"] in ("ok", "unchanged")
                    for r in results + ranges
                ),
            },
            ensure_ascii=False
        )
    )

    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
