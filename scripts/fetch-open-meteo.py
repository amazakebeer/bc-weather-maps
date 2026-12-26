"""Open-Meteo の取得。アプリの更新（ページの scripts/fetch.py.txt）から渡された要求の一覧（PLAN）を、そのまま取って out/ に保存する。
- 地点・要素・モデルはすべてアプリ側で決める。ここには持たない（地点を足しても、このファイルは変えなくてよい）
- 取得先は https://api.open-meteo.com だけ
- エラーは接続を作り直して最大5回やり直す（待ち 1・2・4・8・12秒）。1日の上限に達しているときは、やり直しても無駄なのですぐ止める
- 3分たったら残りは送らずに終える（取れた分だけ渡し、残りはアプリ側が別の1台で取り直す）"""
import json, os, re, sys, time
import requests

HOST = "https://api.open-meteo.com"
RETRIES = 5
WAIT = [1, 2, 4, 8, 12]
LIMIT_SEC = 180
OUT = os.environ.get("OUT_DIR", "out")
PLAN = json.loads(os.environ["PLAN"])


def new_session():
    s = requests.Session()
    s.headers["User-Agent"] = "personal-bc-weather-app/0.1"
    return s


def main():
    os.makedirs(OUT, exist_ok=True)
    s, log, daily, t0 = new_session(), [], False, time.time()
    for q in PLAN["requests"]:
        path, file = q["path"], q["file"]
        if not re.fullmatch(r"/v1/forecast|/data/[a-z0-9_]+/static/meta\.json", path) or not re.fullmatch(r"[A-Za-z0-9_]+\.json", file):
            sys.exit(f"想定外の要求です: {path} {file}")
        if daily:
            log.append(dict(name=q["name"], status=429, kb=0, sec=0, retries=0, reason="daily limit"))
            continue
        if time.time() - t0 > LIMIT_SEC:
            log.append(dict(name=q["name"], status="時間切れ", kb=0, sec=0, retries=0))
            continue
        params = {**PLAN.get("common", {}), **q["params"]} if q.get("params") else None
        t, r, st, i = time.time(), None, None, 0
        for i in range(RETRIES + 1):
            try:
                r = s.get(HOST + path, params=params, timeout=60)
                st = r.status_code
            except Exception as e:
                r, st = None, str(e)[:60]
            if st == 200 or i == RETRIES:
                break
            if st == 429 and "daily" in r.text.lower():
                daily = True
                break
            s.close()
            s = new_session()
            time.sleep(WAIT[i])
        ok = st == 200
        e = dict(name=q["name"], status=st, kb=round(len(r.content) / 1024, 1) if ok else 0, sec=round(time.time() - t, 2), retries=i)
        if daily:
            e["reason"] = "daily limit"
        log.append(e)
        if ok:
            with open(os.path.join(OUT, file), "wb") as f:
                f.write(r.content)
        time.sleep(1 if params else 0.2)
    with open(os.path.join(OUT, "om_log.json"), "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=1)
    n = sum(1 for x in log if x["status"] == 200)
    print(f"Open-Meteo 成功 {n}/{len(log)} やり直し {sum(x['retries'] for x in log)}回{'（1日の上限に達していた）' if daily else ''}")
    if n < len(log):
        sys.exit(1)


main()
