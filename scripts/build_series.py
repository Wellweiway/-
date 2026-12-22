import json, math, os, re
from datetime import date

KEEP = 60

def valid_date_folder(value):
    if not isinstance(value, str) or re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) is None:
        return False
    try:
        return date.fromisoformat(value).isoformat() == value
    except ValueError:
        return False
SRC = [
    ("twse_price", "Code", "ClosingPrice"),
    ("tpex_price", "SecuritiesCompanyCode", "Close"),
    ("twse_etf_price", "Code", "ClosingPrice"),
]


def load(p):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


NUMBER_PATTERN = re.compile(
    r"^[+-]?(?:(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$"
)


def num(x):
    if x is None or isinstance(x, bool):
        return None
    text = str(x).strip()
    if not text or not NUMBER_PATTERN.fullmatch(text):
        return None
    try:
        value = float(text.replace(",", ""))
    except (TypeError, ValueError, OverflowError):
        return None
    return value if math.isfinite(value) and value > 0 else None


def run():
    root = "data/history"
    if not os.path.isdir(root):
        raise RuntimeError("歷史資料目錄不存在；為避免清空既有序列，已停止更新")
    dates = sorted(
        d for d in os.listdir(root)
        if valid_date_folder(d) and os.path.isdir(os.path.join(root, d))
    )[-KEEP:]
    if not dates:
        raise RuntimeError("沒有有效的歷史交易日資料夾；為避免清空既有序列，已停止更新")
    by = {}
    for i, d in enumerate(dates):
        for name, ck, pk in SRC:
            j = load("%s/%s/%s.json" % (root, d, name))
            if not isinstance(j, dict) or not isinstance(j.get("records"), list):
                continue
            for r in j["records"]:
                if not isinstance(r, dict):
                    continue
                c = str(r.get(ck, "")).strip()
                p = num(r.get(pk))
                if c and p is not None:
                    by.setdefault(c, {})[i] = round(p, 2)
    if not by:
        raise RuntimeError("歷史資料夾中沒有任何有效收盤價；為避免清空既有序列，已停止更新")
    closes = {c: [m.get(i) for i in range(len(dates))] for c, m in sorted(by.items())}
    out = {"meta": {"dates": dates, "keep": KEEP,
                    "note": "各日收盤價,來源為 data/history;未還原除權息;null=當日沒有資料"},
           "closes": closes}
    os.makedirs("data/series", exist_ok=True)
    with open("data/series/closes.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print("series:", len(dates), "days,", len(closes), "codes")


if __name__ == "__main__":
    run()
