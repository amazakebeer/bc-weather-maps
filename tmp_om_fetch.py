import json,time,os,requests
S=requests.Session(); S.headers["User-Agent"]="personal-bc-weather-app/0.1"
LOG=[]
os.makedirs("raw",exist_ok=True)
os.path.exists("tmp_sites.json") and os.replace("tmp_sites.json","sites.json")
# ---- Open-Meteo：エラーになったら（種類を問わず）接続を閉じて1から作り直し、送り直す。やり直しは最大5回（待ち 1・2・4・8・12秒）
OM_URL="https://api.open-meteo.com/v1/forecast"
OM_RETRIES=5
def _om_new():
    s=requests.Session(); s.headers["User-Agent"]=S.headers["User-Agent"]; return s
OM=_om_new()
def om_get(name,url,params=None):
    global OM
    t=time.time(); r=None; st=None; i=0
    for i in range(OM_RETRIES+1):
        try: r=OM.get(url,params=params,timeout=90); st=r.status_code
        except Exception as e: r=None; st=str(e)[:60]
        if st==200 or i==OM_RETRIES: break
        try: OM.close()
        except Exception: pass
        OM=_om_new()
        time.sleep(min(60,5*2**i)/5)
    LOG.append(dict(name=name,status=st,kb=round(len(r.content)/1024,1) if (st==200 and r is not None) else 0,sec=round(time.time()-t,2),retries=i))
    return r if st==200 else None
# 地点とアメダスは sites.json（ページの scripts/sites.json）で決める。地点の追加はこのファイルに1件足すだけ
_SJ=json.load(open("sites.json")) if os.path.exists("sites.json") else None
SITES=_SJ["sites"] if _SJ else {
 "happo":dict(name="八方池",lat=36.700,lon=137.800,elev=2060,amedas=["hakuba"],pref="200000",town="白馬村"),
 "kata":dict(name="肩の小屋",lat=36.836,lon=138.929,elev=1940,amedas=["minakami","fujiwara","yuzawa"],pref="100000",town="みなかみ町"),
}
AMEDAS=_SJ["amedas"] if _SJ else {"hakuba":dict(name="白馬",id="48141",prec=48,block="0396",elev=703),
 "minakami":dict(name="みなかみ",id="42091",prec=42,block="1019",elev=524),
 "fujiwara":dict(name="藤原",id="42046",prec=42,block="1222",elev=700),
 "yuzawa":dict(name="湯沢",id="54841",prec=54,block="0544",elev=340)}
GV="temperature_2m,relative_humidity_2m,precipitation,snowfall,wind_speed_10m,wind_direction_10m,cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,shortwave_radiation,visibility,weather_code"
UV=",".join(f"{v}_{l}hPa" for v in ["temperature","relative_humidity","wind_speed","wind_direction","geopotential_height"] for l in [925,900,850,800,700,600,500])  # 925〜600は稜線の風（地点の標高での上空の風）の補間に使う。3000m級の地点にも対応
for k,s in SITES.items():
    base=dict(latitude=s["lat"],longitude=s["lon"],elevation=s["elev"],past_days=15,forecast_days=16,timezone="Asia/Tokyo",wind_speed_unit="ms")
    r=om_get(f"地上 {s['name']}",OM_URL,dict(base,hourly=GV,models="jma_seamless,ecmwf_ifs,gfs_global"))
    if r: open(f"raw/ground_{k}.json","w").write(r.text)
    time.sleep(1)
    r=om_get(f"上空 {s['name']}",OM_URL,dict(base,hourly=UV,models="jma_msm,jma_gsm,ecmwf_ifs025,gfs_global"))
    if r: open(f"raw/upper_{k}.json","w").write(r.text)
    time.sleep(1)
# 各モデルの最新の初期時刻（Open-Meteoのモデル情報）
META={}
for m in ["jma_msm","jma_gsm","ecmwf_ifs","ecmwf_ifs025","ncep_gfs013","ncep_gfs025"]:
    r=om_get(f"初期時刻 {m}",f"https://api.open-meteo.com/data/{m}/static/meta.json")
    if r:
        j=r.json(); META[m]=dict(init=j.get("last_run_initialisation_time"),end=j.get("data_end_time"),avail=j.get("last_run_availability_time"))
json.dump(META,open("raw/model_meta.json","w"))
json.dump(LOG,open("raw/om_log.json","w"),ensure_ascii=False,indent=1)
print("成功",sum(l["status"]==200 for l in LOG),"/",len(LOG),"作り直し",sum(l["retries"] for l in LOG))
