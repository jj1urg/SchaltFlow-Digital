# Scope — SchaltFlow Digital

## プロダクトの位置づけ

`SchaltFlow Digital` は、SchaltFlow Suite における **コード起点のビヘイビア HDL 離散イベントシミュレータ＆ライブ可視化ツール** です。

- `SchaltFlow Logic`: ゲート・回路図起点のリアルタイムデジタルシミュレータ（合成可能サブセットの HDL 双方向変換あり）
- `SchaltFlow Analog`: 電気・電子回路図エディタ＆SPICE/混在/制御シミュレータ
- **`SchaltFlow Digital`**: テストベンチを含むビヘイビア Verilog / SystemVerilog の離散イベント実行と、波形タイムトラベルに同期した構造・データフロー・FSM の読み取り専用ライブ可視化

## コア機能スコープ

1. **ビヘイビア HDL シミュレーション**:
   - 4 値論理 (`0`, `1`, `X`, `Z`)
   - テストベンチ構文 (`initial`, `#delay`, `forever`, `repeat`, `for`, `$display`, `$finish`, `$time`)
   - RTL 構文 (`always_ff`, `always_comb`, `always @(*)`, `assign`, `<=` / `=`, `if/else`, `case/casez/casex`, `typedef enum`, `typedef struct`, `package`, `` `define ``, `` `include ``, 階層モジュールインスタンス化)
   - 無限ゼロ遅延ループ防止（イベント上限・時刻上限ガード）
2. **読み取り専用 3 ビュー同期ビジュアライズ**:
   - **階層ブロック図 (Hierarchy)**: モジュール親子関係・ポート接続・現在時刻のポート値
   - **プロセス＆レジスタ図 (Process & Register)**: `always_*`/`initial`/`assign` ブロックとレジスタ・信号の依存関係、現在時刻の発火ハイライト
   - **FSM 状態遷移図 (FSM)**: `state` レジスタと `case` 文から自動抽出した状態ノード＆遷移エッジ、現在時刻のアクティブ状態・直近遷移のハイライト
3. **波形タイムトラベル & VCD 出力**:
   - 時刻カーソル操作（ドラッグ・再生/一時停止・イベントステップ）・基数切替・`$display` コンソール・`.vcd` エクスポート
4. **スイート共通基盤**:
   - `localStorage` (`schaltflow-digital:*`) + Hub クラウド同期 (`app: 'digital'`) + PWA (`/digital/`) + マルチデバイス入力（マウス・トラックパッド・タッチ）

## 非対象（Non-Goals）

- ビジュアライズ図からの回路図編集・HDL 逆生成（常に読み取り専用プレビュー）
- ベンダー固有 IP（Xilinx/Altera プリミティブ）
- FPGA 配置配線・静的タイミング解析（`.xdc` / `.sdf`）
- SPICE アナログシミュレーション（`SchaltFlow Analog` の責務）
