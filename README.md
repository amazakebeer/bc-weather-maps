# bc-weather-maps

バックカントリー気象アプリのデータ取得（GitHub Actions）。どちらもアプリの更新から起動する。

- `fetch-maps`：ウェザーニュースProの天気図
- `fetch-open-meteo`：Open-Meteo の予報。アプリから渡された要求の一覧をそのまま取る（2026-12-27 追加。アプリの更新を動かす環境では、Open-Meteo の1日の上限に他の利用者の分で達してしまうため）
