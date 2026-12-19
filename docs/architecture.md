# Architecture — SchaltFlow Digital

## 1. ディレクトリ構成とレイヤー分離

```text
src/
├── core/                 # DOM/React 完全非依存（Web Worker & Node/Vitest 共通）
│   ├── types.ts          # プロジェクト・AST・Elaboration・SimTrace・UI型定義
│   ├── logic4.ts         # 4値論理ビットベクタ演算 (0/1/X/Z)
│   ├── parser.ts         # プリプロセッサ & ビヘイビア SV/Verilog パーサ
│   ├── elaborator.ts     # 階層展開 + Process/Register グラフ + FSM 自動抽出
│   ├── simulator.ts      # IEEE 1364 層別離散イベントキュー + タイムトラベル Trace + VCD 出力
│   ├── simWorker.ts      # Web Worker エントリポイント
│   ├── simClient.ts      # Engine 実行クライアント（将来 WASM 差し替え境界）
│   ├── samples.ts        # 組み込みマルチファイルサンプル 3 種
│   ├── cloudSync.ts      # SchaltFlow Hub クラウド同期クライアント (app: 'digital')
│   ├── feedback.ts       # GitHub Issue フィードバック URL 生成
│   └── version.ts        # package.json → vX.Y-rZ.W フォーマッタ
├── canvas/               # 読み取り専用 3 ビュー自動レイアウト & HiDPI Canvas2D 描画
│   ├── layout.ts         # Hierarchy / Process & Register / FSM 自動配置アルゴリズム
│   └── renderer.ts       # タイムトラベル時刻 t のライブ値・発火ハイライト描画
├── store/
│   └── useCloudSync.ts   # CloudSync React フック
└── components/
    ├── TopBar.tsx        # ヘッダバー・実行・サンプル・入力モード・ファイル・クラウド同期
    ├── CodePanel.tsx     # マルチファイルエディタ・Topモジュール選択
    ├── VisualizerCanvas.tsx # 3 ビュータブ + マウス/トラックパッド/タッチ操作対応 Canvas
    ├── WaveformDock.tsx  # ResizeObserver 1:1 SVG 波形ビューア + $display コンソール
    └── CloudSyncUi.tsx   # Hub 戻るボタン・ポータル型アカウントメニュー・競合解決モーダル
```

## 2. 離散イベントシミュレーションと WASM 差し替え境界

- シミュレータは IEEE 1364 の層別イベントキュー（**Active → Inactive (`#0`) → NBA (`<=`) → Next Time**）を実装します。
- 実行結果はすべてイミュータブルな `SimTrace`（全信号の時刻別変化列・プロセス発火履歴・FSM 遷移履歴・`$display` ログ）として返却されます。
- UI 側のタイムトラベルは `sampleAtTime(trace, t)` の二分探索のみで完結し、カーソル移動のたびに再シミュレーションを行わないため 60fps で滑らかに同期します。
- UI は直接 `simulator.ts` を呼ばず、`SimEngineClient`（`src/core/simClient.ts` → Web Worker `simWorker.ts`）経由で実行します。これにより将来 Rust/WASM 実装へ差し替える場合も `simWorker.ts` の内部実装を交換するだけで UI を変更せずに移行できます。

## 3. 同一オリジン分離とマルチデバイス UX

- `vite.config.ts` の `base: '/digital/'`、`wrangler.jsonc` の `base_path: '/digital'` により `https://schaltflow.arrow-xt.com/digital/` で独立配信されます。
- `localStorage` キーはすべて `schaltflow-digital:*` に統一します。
- キャンバス操作は `SchaltFlow-Logic` / `SchaltFlow-Analog` と同一の `inputMode: 'auto' | 'trackpad' | 'mouse'` モデルを採用し、トラックパッドの2本指パン＆ピンチズーム、マウスのホイールズーム＆ドラッグパン、タッチ端末の1本指パン＆2本指ピンチズームおよび `.touch-ui` レイアウトに対応します。
