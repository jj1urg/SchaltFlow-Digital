# SchaltFlow-Digital — AI Agent 開発ガイド

本リポジトリは、SchaltFlow Suite のブラウザ完結型ビヘイビア Verilog / SystemVerilog 離散イベントシミュレータ＆ライブ可視化ツール **`SchaltFlow Digital`**（`https://schaltflow.arrow-xt.com/digital/`）です。

## 必須ルール

1. **OKF ドキュメント参照**: 仕様・設計・バージョニングは [`docs/index.md`](./docs/index.md) を入口として参照してください。
2. **TDD（テスト駆動開発）の徹底**: 機能追加・仕様変更・バグ修正は必ず **Red（失敗テスト作成） → Green（最小実装で合格） → Refactor & Verify** の順で進めてください。
3. **人間専用ファイルの保護**: `docs/main.md` および `docs/memo.md` はプロジェクトオーナー専用です。明示的な指示なしに作成・編集・フォーマットしないでください。
4. **読み取り専用ビジュアライズ原則**: 階層ブロック図 / プロセス＆レジスタ図 / FSM 状態遷移図は **読み取り専用のライブプレビュー** です。図から HDL への逆編集機能は実装しません。
5. **DOM 非依存コア（WASM 差し替え可能境界）**: `src/core/` 配下は DOM / React に一切依存させず、Web Worker（および Node/Vitest）でそのまま動作する Pure TypeScript として実装します。将来の Rust → WASM エンジン差し替えに備え、Worker プロトコル（`src/core/simClient.ts`）越しに実行します。
6. **同一オリジン配下の状態分離**:
   - `localStorage` キーは必ず `schaltflow-digital:*` を使用します。
   - PWA スコープは `/digital/` に厳密限定し、`/api/*`・`/`・`/logic/`・`/analog/` を横取りしません。
7. **操作性・マルチデバイス UX**:
   - `SchaltFlow-Logic` / `SchaltFlow-Analog` と同様に、マウス / トラックパッド（`auto` / `trackpad` / `mouse`）およびタッチ操作（1本指パン・2本指ピンチズーム・44px タップ領域・`.touch-ui`）を一貫してサポートします。
   - SVG 波形グラフは `ResizeObserver` による 1:1 ピクセル `viewBox` を使用し、`preserveAspectRatio="none"` は使いません。
8. **検証コマンド**: コミット前に必ず以下をすべて通過させてください:
   - `npx vp fmt`
   - `npx vp check`
   - `npx vp test run`
   - `npx vp build`
