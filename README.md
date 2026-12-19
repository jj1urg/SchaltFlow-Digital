# SchaltFlow Digital

**SchaltFlow Digital** は、Verilog / SystemVerilog のビヘイビア記述とテストベンチをブラウザ上で直接シミュレーションし、波形タイムトラベルと連動する **読み取り専用 3 ビュー可視化（階層ブロック図 / プロセス＆レジスタ図 / FSM 状態遷移図）** で回路の動きを直感的に理解できるデジタル HDL シミュレータです。

- 本番 URL: `https://schaltflow.arrow-xt.com/digital/`
- ホスティング: Cloudflare Workers Static Assets (`schaltflow-digital`)
- クラウド同期: SchaltFlow Hub (`/api/projects`, `app: "digital"`) + Local-First (`localStorage`)

## 主な機能 (`v0.1`)

- **ビヘイビア SystemVerilog / Verilog 離散イベントシミュレータ**:
  - 4 値論理（`0` / `1` / `X` / `Z`）、`initial` / `#delay` / `forever` / `repeat` / `for`、`always_ff` / `always_comb` / `always @(*)`、ブロッキング代入 `=` とノンブロッキング代入 `<=`、`assign`、`if/else`、`case/casez/casex`、`typedef enum`、`typedef struct`、`package` / `import`、`` `define `` / `` `include ``、`$display` / `$finish` / `$time`、階層モジュールインスタンス化に対応
- **波形タイムトラベル × 3 ビュー同期ビジュアライザ（読み取り専用）**:
  1. **階層ブロック図 (Hierarchy)**: モジュール階層とポート接続、現在時刻の 4 値ポート値をリアルタイム表示
  2. **プロセス＆レジスタ図 (Process & Register)**: `always_ff` / `always_comb` / `initial` / `assign` ブロックとレジスタ・信号のデータフローを表示し、現在時刻に発火したブロック・変化した信号をハイライト
  3. **FSM 状態遷移図 (FSM)**: `typedef enum` や `case (state)` から状態遷移を自動抽出し、現在時刻のアクティブ状態と直近に通過した遷移エッジを強調表示
- **タイムトラベル波形ビューア & VCD エクスポート**:
  - スクラブ・再生/一時停止・イベント単位のステップ送り・基数切替（`hex` / `bin` / `dec` / `signed`）・`$display` コンソール・標準 `.vcd` ダウンロード
- **マウス・トラックパッド・タッチデバイス対応**:
  - `SchaltFlow-Logic` / `SchaltFlow-Analog` と共通の `自動 / トラックパッド / マウス` 入力モード切替、2本指パン＆ピンチズーム、モバイル・タブレット向けタッチ UI

## 開発コマンド

```bash
npm install
npm run dev      # http://localhost:5176/digital/
npm run test     # Vitest (via Vite+)
npm run check    # lint + typecheck
npm run build    # Production build
```
