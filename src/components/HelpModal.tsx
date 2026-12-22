import React, { useEffect, useRef } from 'react';
import { HelpCircle, X } from 'lucide-react';

interface HelpModalProps {
  onClose: () => void;
}

export const HelpModal: React.FC<HelpModalProps> = ({ onClose }) => {
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const tocItems = [
    { id: 'basic', label: '1. 基本操作・HDL編集' },
    { id: 'visualizer', label: '2. 3ビューライブ可視化' },
    { id: 'waveform', label: '3. 波形・固定小数点・コンソール' },
    { id: 'touch', label: '4. スマホ・タッチ操作' },
    { id: 'syntax', label: '5. 対応 SV / Verilog 構文' },
    { id: 'project', label: '6. プロジェクト・同期' },
  ];

  const scrollToSection = (id: string) => {
    sectionRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card help-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="digital-help-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title" id="digital-help-title">
            <HelpCircle size={17} className="accent-blue" />
            <span>SchaltFlow Digital 使い方ガイド・ショートカット</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body help-modal-body">
          <nav className="help-toc" aria-label="目次">
            {tocItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className="help-toc-chip"
                onClick={() => scrollToSection(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <section
            className="help-section"
            ref={(el) => {
              sectionRefs.current.basic = el;
            }}
          >
            <h3>1. 基本操作・HDL 編集</h3>
            <dl className="help-dl">
              <dt>シミュレーション実行</dt>
              <dd>
                ツールバーの <strong>実行</strong> ボタン、またはエディタ内で <kbd>Cmd/Ctrl</kbd> +{' '}
                <kbd>Enter</kbd> でブラウザ内（Web
                Worker）の離散イベントシミュレーションを実行します。
              </dd>
              <dt>シミュレーション時間上限</dt>
              <dd>
                上部バーの時間ドロップダウンから <code>2µs</code>〜<code>1ms</code>{' '}
                またはカスタム値を指定できます（長いテストベンチでも自動でイベント上限を拡張します）。
              </dd>
              <dt>エディタショートカット（VS Code 互換）</dt>
              <dd>
                <kbd>Cmd/Ctrl</kbd>+<kbd>/</kbd> コメント切替、<kbd>Alt</kbd>+<kbd>↑/↓</kbd>{' '}
                行移動、<kbd>Shift</kbd>+<kbd>Alt</kbd>+<kbd>↑/↓</kbd> 行複製、<kbd>Cmd/Ctrl</kbd>+
                <kbd>Shift</kbd>+<kbd>K</kbd> 行削除、<kbd>Tab</kbd>/<kbd>Shift+Tab</kbd>{' '}
                インデント増減、<kbd>Enter</kbd> 自動インデント、<kbd>Cmd/Ctrl</kbd>+<kbd>Z/Y</kbd>{' '}
                元に戻す／やり直しに対応しています。
              </dd>
              <dt>マルチファイル &amp; モジュール階層ツリー</dt>
              <dd>
                タブ直後の <strong>新規HDL</strong> や右端の <strong>読込</strong> から{' '}
                <code>.sv</code> / <code>.v</code> / <code>.svh</code> / <code>.hex</code> /{' '}
                <code>.mem</code> を追加できます。タブはドラッグで並べ替え可能で、タブの{' '}
                <code>×</code> はタブのみを閉じます（左ツリーに残ります）。シミュレーションの{' '}
                <code>$fopen</code> / <code>$dumpfile</code>{' '}
                出力はツリーの「出力ファイル」欄からプレビュー・保存できます。
              </dd>
              <dt>トップモジュール切替</dt>
              <dd>
                エディタ右上の <strong>Top</strong>{' '}
                セレクタ（またはツリーの「TOP化」）でシミュレーション対象トップを切り替えられます。
              </dd>
            </dl>
          </section>

          <section
            className="help-section"
            ref={(el) => {
              sectionRefs.current.visualizer = el;
            }}
          >
            <h3>2. 3 ビューライブ可視化（読み取り専用プレビュー）</h3>
            <dl className="help-dl">
              <dt>階層ブロック図</dt>
              <dd>
                テストベンチを含むモジュール階層とポート接続をライブ 4
                値カラー＆現在値で表示します。出力ポートの戻り配線はモジュール外側を角丸直交ルートで結ばれます。
              </dd>
              <dt>プロセス &amp; レジスタ図</dt>
              <dd>
                選択スコープ内の <code>always_ff</code> / <code>always_comb</code> /{' '}
                <code>initial</code> / <code>assign</code>{' '}
                と信号・メモリ配列のデータフローを表示し、現在時刻に発火・変化した要素をハイライトします。
              </dd>
              <dt>FSM 状態遷移図</dt>
              <dd>
                状態レジスタと <code>case (state)</code>{' '}
                から状態遷移グラフを自動抽出し、現在ステートと直前の遷移矢印を強調表示します。
              </dd>
              <dt>キャンバス操作</dt>
              <dd>
                ドラッグでパン、ホイール／ピンチでズーム（右下の入力モードで自動・トラックパッド・マウスを切替可）、ノードクリックで詳細値確認およびウォッチ登録ができます。
              </dd>
            </dl>
          </section>

          <section
            className="help-section"
            ref={(el) => {
              sectionRefs.current.waveform = el;
            }}
          >
            <h3>3. 波形タイムトラベル・固定小数点・コンソール</h3>
            <dl className="help-dl">
              <dt>タイムトラベルシーク</dt>
              <dd>
                波形エリアのクリック／ドラッグ、またはイベント送りボタン・再生ボタンで任意の時刻{' '}
                <code>t</code> へ移動すると、3 ビューすべてがその瞬間の状態へ即座に同期します。
              </dd>
              <dt>マルチビット アナログ波形</dt>
              <dd>
                多ビット信号横の <strong>BUS / STEP / LINE</strong>{' '}
                ボタン（またはヘッダの波形アイコン）で、ステップ波形／線形補間アナログ波形へ切り替えられます。
              </dd>
              <dt>一括＆個別の基数・固定小数点（Q 形式）</dt>
              <dd>
                ヘッダの <strong>基数</strong>（HEX / BIN / DEC / SIGNED）と{' '}
                <strong>小数bit</strong>（例: Q0.13 なら <code>13</code>
                ）で全体設定でき、左列の信号名を <strong>右クリック（タッチ長押し）</strong>{' '}
                すると信号ごとに個別の基数・小数部ビット数・表示形式を指定できます。
              </dd>
              <dt>コンソール ＆ VCD 出力</dt>
              <dd>
                <strong>コンソール</strong> タブでは <code>$display</code>{' '}
                出力のテキスト選択コピー・全文コピー・<code>.txt</code> 保存（時刻付与 ON/OFF
                可）ができ、時刻 <code>t=...</code>{' '}
                クリックで該当時刻へジャンプします。ヘッダのダウンロードボタンから標準{' '}
                <code>.vcd</code> 出力も可能です。
              </dd>
            </dl>
          </section>

          <section
            className="help-section"
            ref={(el) => {
              sectionRefs.current.touch = el;
            }}
          >
            <h3>4. スマホ・タブレット タッチ操作</h3>
            <dl className="help-dl">
              <dt>ビジュアライズキャンバス</dt>
              <dd>1 本指ドラッグでパン、2 本指ピンチでズームできます。</dd>
              <dt>波形ビューのカーソル移動と拡大パン</dt>
              <dd>
                <strong>1 本指タップ／横ドラッグ</strong> でカーソル移動、
                <strong>2 本指ドラッグ／ピンチ</strong> で拡大波形の左右移動と時間軸ズーム、
                <strong>1 本指長押し（約 0.3 秒）→ ドラッグ</strong>{' '}
                でも片手で左右スクロールできます。
              </dd>
              <dt>信号名の長押し</dt>
              <dd>
                左列の信号名を長押しすると、個別基数・固定小数点・アナログ表示メニューが開きます。
              </dd>
            </dl>
          </section>

          <section
            className="help-section"
            ref={(el) => {
              sectionRefs.current.syntax = el;
            }}
          >
            <h3>5. 対応 Verilog / SystemVerilog 構文（主な対象）</h3>
            <p className="help-note">
              <code>`define</code>（オブジェクト／関数型マクロ）・<code>`ifdef</code> /{' '}
              <code>`include</code>・<code>package</code> / <code>import</code>・
              <code>typedef enum / struct packed</code>・<code>interface</code> /{' '}
              <code>modport</code>・<code>generate for/if/case</code>・多次元配列・
              <code>+:/-:</code> パートセレクト・<code>inside</code>・<code>always_ff</code> /{' '}
              <code>always_comb</code> / <code>initial</code> / <code>final</code>・
              <code>fork / join / join_any / join_none / wait fork / disable fork</code>・
              <code>event</code> / <code>wait()</code>・<code>task</code> / <code>function</code>・
              <code>$display</code> / <code>$readmemh</code> / <code>$readmemb</code> /{' '}
              <code>$clog2</code> / <code>$bits</code> / <code>$finish</code>
            </p>
          </section>

          <section
            className="help-section"
            ref={(el) => {
              sectionRefs.current.project = el;
            }}
          >
            <h3>6. プロジェクト管理・クラウド同期</h3>
            <dl className="help-dl">
              <dt>新規プロジェクト ＆ サンプル読込</dt>
              <dd>
                作業中のタブがある状態で新規作成またはサンプル読込を行うと、クラウド保存・ローカル保存（
                <code>.sdproj.json</code>）・破棄・キャンセルの 4 択確認が表示されます。
              </dd>
              <dt>クラウド同期（任意）</dt>
              <dd>
                トップの <strong>SchaltFlow Hub (/)</strong>{' '}
                からサインインすると、PC・スマホ・タブレット間でプロジェクトを同期できます（未ログインでもローカル完結で動作します）。
              </dd>
              <dt>ショートカット</dt>
              <dd>
                <kbd>Cmd/Ctrl</kbd> + <kbd>Enter</kbd>: 実行 ／ <kbd>?</kbd>: このガイドを開く ／{' '}
                <kbd>Esc</kbd>: モーダル・メニューを閉じる
              </dd>
            </dl>
          </section>
        </div>

        <div className="modal-footer">
          <button type="button" className="pill-btn active-blue" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
};
