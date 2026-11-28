// ウェザーニュースPro「数値予報モデル」天気図の取得スクリプト
// - ログイン後のページ内で fetch して画像を取り出す
// - CAPTCHA が出たら突破せず、manifest に記録して終了（exit 2）
// - 認証情報はログ・成果物に一切出さない
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const BASE = 'https://wxbiz.weathernews.jp';
const LOGIN_URL = `${BASE}/pro/login`;
const PROG_URL = `${BASE}/data/prog`;
const MODELS = ['MSM', 'GSM', 'ECMWF', 'GFS25'];
const ELEMENTS = ['SfcPres', 'Temp850', 'Temp700', 'Temp500'];

const MODE = (process.env.MODE || 'test').toLowerCase();
const OUT = process.env.OUT_DIR || 'out';
const ID = process.env.WNI_ID;
const PW = process.env.WNI_PASSWORD;

const started = Date.now();
const manifest = {
  mode: MODE,
  status: 'running',
  started_at: new Date(started).toISOString(),
  finished_at: null,
  duration_sec: null,
  login: { ok: false, captcha: false, final_url: null },
  latest: {},
  files: [],
  count: 0,
  total_bytes: 0,
  probes: 0,
  observed_api_paths: [],
  errors: [],
};

// ---------- 時刻ユーティリティ ----------
const pad = (n) => String(n).padStart(2, '0');
function parts(ms, offsetH = 0) {
  const d = new Date(ms + offsetH * 3600e3);
  return {
    Y: d.getUTCFullYear(), M: pad(d.getUTCMonth() + 1), D: pad(d.getUTCDate()),
    h: pad(d.getUTCHours()), m: pad(d.getUTCMinutes()),
  };
}
const fmt = (ms, off = 0) => { const p = parts(ms, off); return `${p.Y}-${p.M}-${p.D} ${p.h}:${p.m}`; };
const stamp = (ms) => { const p = parts(ms); return `${p.Y}${p.M}${p.D}${p.h}${p.m}`; };

function imageUrl(model, element, initMs, targetMs) {
  const p = parts(initMs);
  return `${BASE}/api/contents/wxdata/pm_draw/${model}/${element}/${p.Y}/${p.M}/${p.D}/${p.h}/target_${stamp(targetMs)}.webp`;
}

// ---------- 保存 ----------
async function writeManifest() {
  manifest.finished_at = new Date().toISOString();
  manifest.duration_sec = Math.round((Date.now() - started) / 1000);
  manifest.count = manifest.files.length;
  manifest.total_bytes = manifest.files.reduce((a, f) => a + f.bytes, 0);
  await fs.mkdir(OUT, { recursive: true });
  await fs.writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

async function shot(page, name) {
  try {
    await fs.mkdir(path.join(OUT, 'debug'), { recursive: true });
    // 入力欄は塗りつぶして保存（ID・パスワードを残さない）
    await page.screenshot({
      path: path.join(OUT, 'debug', `${name}.png`),
      fullPage: true,
      mask: [page.locator('input')],
    });
  } catch { /* noop */ }
}

// ---------- CAPTCHA 検出 ----------
async function hasCaptcha(page) {
  for (const f of page.frames()) {
    const u = f.url();
    if (/recaptcha|hcaptcha|arkoselabs|funcaptcha|challenges\.cloudflare|turnstile/i.test(u)) return true;
  }
  const sel = [
    'iframe[src*="captcha" i]', '[class*="captcha" i]', '[id*="captcha" i]',
    'input[name="captcha"]', 'img[alt*="captcha" i]', '.cf-turnstile',
  ].join(',');
  try {
    if (await page.locator(sel).count() > 0) return true;
  } catch { /* noop */ }
  return false;
}

async function captchaStop(page) {
  manifest.login.captcha = true;
  manifest.status = 'captcha';
  manifest.errors.push('ログイン画面で画像による確認（CAPTCHA）が表示されたため停止しました');
  await shot(page, 'captcha');
  await writeManifest();
  console.log('CAPTCHA detected. Stopped without bypass.');
  process.exit(2);
}

// ---------- ログイン ----------
const EMAIL_SEL = 'input[type="email"], input[name="username"], input[name="email"], input#username, input#email, input[autocomplete="username"]';
const PASS_SEL = 'input[type="password"]';
const SUBMIT_SEL = 'button[type="submit"], button[name="action"], button:has-text("ログイン"), button:has-text("Log in"), button:has-text("Continue"), button:has-text("続ける")';

async function login(page) {
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // SPA→Auth0 へのリダイレクトやボタン押下が必要な場合に備える
  const email = page.locator(EMAIL_SEL).first();
  try {
    await email.waitFor({ state: 'visible', timeout: 20000 });
  } catch {
    const btn = page.locator('button:has-text("ログイン"), a:has-text("ログイン")').first();
    if (await btn.count()) await btn.click().catch(() => {});
    await email.waitFor({ state: 'visible', timeout: 30000 });
  }
  if (await hasCaptcha(page)) await captchaStop(page);

  await email.fill(ID);
  const pass = page.locator(PASS_SEL).first();
  if (!(await pass.isVisible().catch(() => false))) {
    // 2段階（ID→パスワード）方式
    await page.locator(SUBMIT_SEL).first().click();
    await pass.waitFor({ state: 'visible', timeout: 30000 });
    if (await hasCaptcha(page)) await captchaStop(page);
  }
  await pass.fill(PW);
  await page.locator(SUBMIT_SEL).first().click();

  // ログイン完了待ち（login/auth0 以外の画面へ移るまで）
  try {
    await page.waitForURL((u) => !/\/login|auth0|\/u\/login|authorize/i.test(u.toString()), { timeout: 60000 });
  } catch {
    if (await hasCaptcha(page)) await captchaStop(page);
    const msg = await page.locator('[role="alert"], .ulp-input-error-message, [class*="error" i]').first().innerText().catch(() => '');
    throw new Error(`ログインが完了しませんでした${msg ? `（画面表示: ${msg.slice(0, 120)}）` : ''}`);
  }
  manifest.login.ok = true;
}

// ---------- ページ内 fetch ----------
let apiAuth = null; // アプリが付ける ApiAuthorization ヘッダ（値は記録しない）

async function pageFetch(page, url, asBinary) {
  manifest.probes++;
  return page.evaluate(async ({ url, asBinary, auth }) => {
    const tryFetch = async (headers) => {
      const r = await fetch(url, { credentials: 'include', headers });
      if (!r.ok) return { status: r.status };
      if (!asBinary) return { status: r.status, text: await r.text() };
      const buf = new Uint8Array(await r.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return { status: r.status, b64: btoa(s), type: r.headers.get('content-type') };
    };
    let res = await tryFetch({});
    if (res.status === 401 && auth) res = await tryFetch({ ApiAuthorization: auth });
    return res;
  }, { url, asBinary, auth: apiAuth });
}

// ---------- 対象時刻の候補 ----------
// 実際の予報間隔は未確認のため、細かい刻みで探索する（存在しないものは 404 で飛ばす）
function candidateHours(model) {
  const max = { MSM: 78, GSM: 264, ECMWF: 240, GFS25: 384 }[model] ?? 240;
  const hs = [];
  for (let h = 0; h <= Math.min(max, 90); h += (model === 'MSM' ? 1 : 3)) hs.push(h);
  for (let h = 96; h <= max; h += 6) hs.push(h);
  return [...new Set(hs)].sort((a, b) => a - b);
}

async function saveImage(model, element, initMs, targetMs, res) {
  const pi = parts(initMs);
  const file = `${model}/${element}/${pi.Y}${pi.M}${pi.D}${pi.h}/target_${stamp(targetMs)}.webp`;
  const buf = Buffer.from(res.b64, 'base64');
  await fs.mkdir(path.join(OUT, path.dirname(file)), { recursive: true });
  await fs.writeFile(path.join(OUT, file), buf);
  manifest.files.push({
    model, element,
    init_utc: fmt(initMs), init_jst: fmt(initMs, 9),
    target_utc: fmt(targetMs), target_jst: fmt(targetMs, 9),
    ft_hours: Math.round((targetMs - initMs) / 3600e3),
    file, bytes: buf.length,
  });
}

async function fetchTarget(page, model, element, initMs, h) {
  const targetMs = initMs + h * 3600e3;
  const res = await pageFetch(page, imageUrl(model, element, initMs, targetMs), true);
  if (res.status === 200 && res.b64) {
    await saveImage(model, element, initMs, targetMs, res);
    return true;
  }
  if (res.status === 401 || res.status === 403) throw new Error(`${model}/${element}: 認証エラー ${res.status}`);
  return false;
}

// ---------- メイン ----------
async function main() {
  if (!ID || !PW) throw new Error('Secrets WNI_ID / WNI_PASSWORD が未設定です');

  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ locale: 'ja-JP', timezoneId: 'Asia/Tokyo', viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();

  page.on('request', (req) => {
    const u = req.url();
    if (!u.startsWith(`${BASE}/api/`)) return;
    const h = req.headers()['apiauthorization'];
    if (h) apiAuth = h;
    const p = new URL(u).pathname;
    if (manifest.observed_api_paths.length < 60 && !manifest.observed_api_paths.includes(p)) manifest.observed_api_paths.push(p);
  });

  try {
    await login(page);
    await page.goto(PROG_URL, { waitUntil: 'networkidle', timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(3000);
    manifest.login.final_url = new URL(page.url()).pathname;
    if (/login/i.test(page.url())) throw new Error('天気図ページでログイン画面に戻されました');

    // 各モデルの latest.json
    for (const model of MODELS) {
      const res = await pageFetch(page, `${BASE}/api/contents/wxdata/pm_draw/${model}/latest.json`, false);
      if (res.status !== 200) { manifest.errors.push(`${model} latest.json: HTTP ${res.status}`); continue; }
      let arr;
      try { arr = JSON.parse(res.text); } catch { manifest.errors.push(`${model} latest.json: JSON 解析失敗`); continue; }
      const secs = (Array.isArray(arr) ? arr : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      manifest.latest[model] = {
        count: secs.length,
        newest_utc: secs.length ? fmt(secs.at(-1) * 1000) : null,
        newest_jst: secs.length ? fmt(secs.at(-1) * 1000, 9) : null,
        all_utc: secs.map((s) => fmt(s * 1000)),
      };
    }

    const avail = MODELS.filter((m) => manifest.latest[m]?.count);
    if (!avail.length) throw new Error('どのモデルの latest.json も取得できませんでした');
    const initOf = (m) => Date.parse(manifest.latest[m].newest_utc.replace(' ', 'T') + ':00Z');

    if (MODE === 'test') {
      // 最新回の SfcPres を1枚（FT の小さい順に、最初に見つかったもの）
      const m = avail[0];
      let ok = false;
      for (const h of [0, 1, 3, 6, 12, 24]) {
        if (await fetchTarget(page, m, 'SfcPres', initOf(m), h)) { ok = true; break; }
      }
      if (!ok) manifest.errors.push(`${m}/SfcPres: 最新回の画像が見つかりませんでした`);
    } else {
      for (const model of avail) {
        const initMs = initOf(model);
        for (const element of ELEMENTS) {
          let hit = 0;
          for (const h of candidateHours(model)) {
            try { if (await fetchTarget(page, model, element, initMs, h)) hit++; }
            catch (e) { manifest.errors.push(String(e.message || e)); break; }
          }
          if (!hit) manifest.errors.push(`${model}/${element}: 画像0枚`);
          console.log(`${model}/${element}: ${hit} files`);
        }
      }
    }
    manifest.status = manifest.files.length ? (manifest.errors.length ? 'partial' : 'ok') : 'failed';
  } catch (e) {
    manifest.status = 'failed';
    manifest.errors.push(String(e.message || e));
    await shot(page, 'error');
  } finally {
    await browser.close().catch(() => {});
    await writeManifest();
  }
  console.log(`status=${manifest.status} files=${manifest.count} bytes=${manifest.total_bytes} sec=${manifest.duration_sec}`);
  if (manifest.status === 'failed') process.exit(1);
}

main().catch(async (e) => {
  manifest.status = 'failed';
  manifest.errors.push(String(e.message || e));
  await writeManifest();
  process.exit(1);
});
