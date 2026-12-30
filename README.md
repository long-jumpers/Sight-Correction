# SiCo（キャリブレーション・ホモグラフィ統合アプリ）

**SiCo（サイコ / Sight-Correction）** は、カメラキャリブレーションからホモグラフィ行列の作成、変換後画像を用いた実寸距離の計測・精度確認までをひとつのウィンドウで行うデスクトップアプリです。  
UI は **PyWebView + React / TypeScript**（ライト・グラスモーフィズム）で構成されており、ローカル並列解析に加えて **Google Colab ハイブリッド実行（SSH直結 / ノートブック）** の連携機能を備えています（※現在 Colab 実行は準備中のためローカルモードのみ実行可能です）。既存のキャリブレーションデータを読み込めば、解析を省略してホモグラフィ作成へ進めます。

---

## インストール（一般ユーザー向け / Windows インストーラー版）

**[Releases（最新版のダウンロード）](https://github.com/Shiro-to215/Sight-Correction/releases/latest)** から **`SiCo-Setup.exe`** をダウンロードすると、Python やライブラリの導入なしで通常のデスクトップアプリと同じように使えます（過去バージョンは [リリース一覧](https://github.com/Shiro-to215/Sight-Correction/releases) にあります）。

1. 上記リンクから **`SiCo-Setup.exe`** をダウンロードして開きます。
2. 画面の案内に従って「次へ」→「インストール」を押します（既定ではユーザー領域にインストールされるため、管理者権限は不要です）。
   - 必要に応じて「デスクトップ上にアイコンを作成する」にチェックを入れてください。
3. 完了したら、デスクトップまたはスタートメニューの **SiCo** から起動します。

### 補足
- ダウンロード時に **「一般的にダウンロードされていません」** と警告が出る場合があります（未署名かつ公開直後の `.exe` に出るブラウザの標準警告です）。Edge の場合は **「…」→「保存」→ 確認画面の「∨」→「保持する」** で保存できます。
- 初回起動時に **「Windows によって PC が保護されました」** と表示される場合も、**「詳細情報」→「実行」** を選ぶと起動できます。
- 画面表示に **Microsoft Edge WebView2 ランタイム** を使用します（Windows 11 / 最近の Windows 10 には標準搭載されています）。
- 設定ファイルは `%APPDATA%\sico\settings.json` に保存されるため、アプリを更新しても設定は保持されます（旧バージョンの `%APPDATA%\carry-graphy\settings.json` がある場合は自動で読み込みます）。
- 削除する場合は Windows の **「設定」→「アプリ」** から **SiCo** をアンインストールしてください。

---

## セットアップ（ソースコードから実行する場合）

Python 3.10 以降が必要です。ビルド済みのフロントエンド（`frontend/dist/`）を同梱しているため、**通常の実行に Node.js は不要**です。  
OS ごとに仮想環境を作成し、依存パッケージをインストールしてください（別 OS で作成した `.venv` は使い回さないでください）。

### Windows（PowerShell / コマンドプロンプト）

Python インストール時に **「Add python.exe to PATH」** を有効にしてください（Windows 10 / 11 標準の WebView2 ランタイムを使用します）。  
`start_gui.vbs` をダブルクリックすると、仮想環境 `.venv` の作成・依存パッケージ導入から GUI 起動まで自動で行います。

手動でセットアップする場合は、プロジェクトフォルダーで以下を実行します。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

`python` が見つからず `py` が使える場合は、最初のコマンドを `py -3 -m venv .venv` に置き換えてください。

### macOS / Linux

```bash
python3 -m venv .venv
./.venv/bin/python -m pip install -r requirements.txt
```

### 起動（ソースコード版）

- **Windows（簡単起動）**: `start_gui.vbs` をダブルクリック（コンソールを表示せず GUI のみ起動）
- **Windows（デスクトップショートカット作成）**: `デスクトップにショートカット作成.vbs` をダブルクリックすると、アプリアイコン付きのショートカット（`SiCo`）をデスクトップに作成できます
- **Windows（コマンド実行・エラー確認用）**:
  ```powershell
  .\.venv\Scripts\python.exe integrated_app.py
  ```
- **macOS / Linux**:
  ```bash
  ./.venv/bin/python integrated_app.py
  ```

どちらの手順も仮想環境の Python を直接指定するため、仮想環境の有効化（activate）は不要です。

---

## 操作の流れ

上部フェーズバーで **4 つのメイン工程** の進行状況を確認・移動できます。数値パラメータや Colab 設定、ボード保存先、ファイルダイアログのフォルダ履歴は自動保存されます（動画・画像・解析出力先・読込元などの作業パスは起動ごとに初期化されます）。  
ヘッダー右側には、いつでも開けるサブ機能ボタンがあります。
- **「実寸計測・確認」**: 既存の統合ファイル（`homography_bundle.npz` / `.npy`）を読み込んで画像変換と実寸計測を行う専用ページへ切り替えます（メイン工程の入力・進行状況は保持されます）。
- **「ボード作成」**: ChArUco ボード生成モーダルを開きます。

### 1. カメラキャリブレーション
- **動画の読み込み**: 左上のエリアへ動画をドラッグ＆ドロップ（またはクリック選択）すると、先頭フレームのプレビューと解像度・FPS・フレーム数が表示されます。
- **詳細設定**: ArUco 辞書を選ぶと実際のマーカー見本（ID=0）が表示されます。歪み係数 `k3` モード（自動 / 固定 `0`）や、`間引き`・`採用フレーム上限`・`ブレ閾値`・`最小コーナー数`・`低カバレッジ閾値`・`最大スキャンフレーム数`（`0` で全編）をスライダーまたは数値入力で調整できます。
- **実行方式の切替（ローカル / Colab）**:
  - **ローカル**: 単一シーケンシャル動画デコード + スレッド並列（`ThreadPoolExecutor`）+ 粗検出 ROI クロップで高速に解析します。
  - **Colab（準備中）**: **「Colab設定」** から **SSH直結（CLI）** または **ノートブック（`colab/launch_colab_server.ipynb`）** の設定を確認できます（※現在は準備中のため、Colab モード選択時は解析開始ボタンが無効化されます）。
- **解析実行・中断・ログ**: 出力フォルダを指定して **「解析開始」** で実行します（出力先に既存ファイルがある場合は「上書き / 連番で保存 / キャンセル」の確認モーダルが表示されます）。実行中は **「解析を中断」** で即座に停止でき、左下の **ログ** は「クリア」を押すまで保持されます。
- **既存データの読み込み**: 右下の「既存データ」から保存済み `.npz` / `.npy` を読み込んでフェーズ 2 へ進めます（参照ダイアログでの選択・ドロップ・Enter キーで即読み込み＆スキップが可能）。キャリブレーション完了・読込時に、ホモグラフィの出力フォルダは自動で同じフォルダに設定されます。

### 2. ホモグラフィ設定
- **基準画像・動画と実寸設定（左カラム）**: 左上に基準画像または動画をドラッグ＆ドロップ（またはクリック選択）してプレビューを表示します。動画の場合は **「フレーム選択」** モーダル（音声付き再生・スクラブ・`1F` / `10F` コマ送り）から任意のフレームを基準画像として採用できます。左下に基準平面の実寸（幅・高さ m）を入力します（入力比に応じた長方形プレビューも表示）。
- **適用中のキャリブレーション評価（右カラム）**: 解像度・理論水平画角（HFOV）、再投影誤差（RMSE）、焦点距離・縦横ズレ、主点・中心ズレ、放射歪みの単調性、接線歪み 端シフト量、歪み係数（`k1, k2, p1, p2, k3`）の診断結果を確認できます。
- **採用フレームを確認**: 適用中キャリブレーションのフッターにある **「採用フレームを確認」** から、キャリブレーションで採用されたフレームを ChArUco コーナー検出オーバーレイ付きで一覧確認できます（クリックで拡大ライトボックス表示・`←`/`→` 切替）。**「フォルダに一括保存」** では `JPEG` / `PNG` を選び、`<選択フォルダ>/<元動画名>_frames` を自動作成してバックグラウンド（低優先度）で一括保存できます（同名フォルダがある場合は上書き / 連番の確認モーダルが表示されます）。
- **歪み補正画像の保存**: 基準画像を選択した状態で、適用中キャリブレーションのフッターにある **「歪み補正画像を保存」** から `<元画像名>_undistorted.png` を保存できます（初期フォルダはキャリブレーション行列と同じ階層）。
- **解像度合わせ**: 基準画像とキャリブレーションの解像度が異なる場合は、確認モーダルで「センサー中央クロップ（アスペクト比維持）」（アスペクト比が異なる場合）やどちらの解像度に合わせるかを選択できます。

### 3. 四隅の選択
- 四隅を **「左下 → 右下 → 右上 → 左上」** の順に左クリックして指定します。
- **左または右クリック＋ドラッグ** で拡大画像を移動できます（頂点ドラッグ移動や、選択中頂点の矢印キー `1px` / `Shift+矢印 0.1px` 微調整にも対応）。
- ホイールまたは上部ボタンで **最大 30 倍** までズームでき、高倍率時はピクセル境界が鮮明に表示されます。
- **拡大ルーペ** はメインキャンバスの倍率に連動してさらに細かく拡大表示され、カーソルが右上に近づくと自動で左上へ退避します。
- 選択完了後、**「行列を算出して保存」** でフェーズ 4 へ進みます（出力フォルダに既存ファイルがある場合は確認モーダルが表示されます）。

### 4. 行列出力（完了）
- **ホモグラフィ変換プレビュー**: 選択した四隅の実寸・行列スケールに基づいて画像全体を正面視点へ変換したプレビューを表示します。別の確認用画像をドラッグ＆ドロップ／選択して同じ行列を適用することもでき、右上の **「画像を保存」** から PNG / JPEG で保存できます。
- **2点間の距離を計測**: **「2点間の距離を計測」** から計測モーダルを開き、変換後画像上で 2 点をクリックして実寸距離（`m`、`ΔX` / `ΔY`）を複数本計測できます（自動保存・番号順一覧・頂点ドラッグ／矢印微調整・ズーム／ルーペ・一覧コピー対応）。
- **ホモグラフィ変換の評価（6 指標）**: 変換後画像スケール（`mm/px`）・変換後の視野サイズ・遠近比 / スケール比・カメラの斜め度・基準平面の画面占有率・変換の健全性を確認できます。
- **変換行列 H（3 × 3）・出力ファイル**: 行列をワンクリックでコピーでき、**「保存フォルダを開く」** から出力先をエクスプローラーで開けます。

### 実寸計測・確認（専用ページ）
- ヘッダー右上の **「実寸計測・確認」** からいつでも開けます（左上の **「戻る」** で元の工程に戻ります）。
- 統合ファイル（`homography_bundle.npz` / `.npy`）と確認用画像を読み込み／ドラッグ＆ドロップで連続差し替えしながら、複数線分の距離計測、変換後画像の保存、**キャリブ診断**・**ホモグラフィ診断**モーダルの確認を行えます。

---

## 出力ファイル仕様

- **ChArUco ボード（サブツール）**
  - `統合結果/charuco_board.png`（既定 300 dpi・保存先変更可。パッケージ版では既定の保存先が `ドキュメント\SiCo\統合結果` になります。印刷時は「用紙サイズに合わせる」をオフにして 100% で印刷してください）
- **キャリブレーション途中出力**（任意の出力フォルダ内）
  - `calibration.npz`: `camera_matrix`, `distortion_coefficients`, `image_size`, `rmse`, `metadata_json`（採用フレーム番号・検出コーナー座標・元動画パス・ボード設定など。連番時は `calibration_2.npz` など）
  - `calibration_summary.txt`: 解像度・RMSE・診断指標・カメラ行列・歪み係数の確認用テキスト
- **ホモグラフィ完了時の最終出力（2 ファイル統合）**
  - ホモグラフィ算出が完了すると、同一フォルダにあった単体の `calibration*.npz` / `calibration_summary*.txt` は自動で整理削除され、最終的に以下の **2 ファイルのみ** が残ります。
  - `homography_bundle.npz`: 外部連携用の統合 NPZ アーカイブ（`homography_matrix`, `homography_matrix_inv`, `homography_matrix_normalized`, `image_points_undistorted_px`, `plane_points_m`, `plane_size_m`, `image_size`, `camera_matrix`, `undistort_camera_matrix`, `calibration_camera_matrix`, `distortion_coefficients`, `calibration_image_size`, `metadata_json`, 任意で `rmse`）
  - `homography_bundle.txt`: 行列・ホモグラフィ診断・キャリブレーション診断・変換条件・座標対応・カメラ情報・Python サンプルコードの統合テキスト

```python
# 外部スクリプトでの読み込み・座標変換例（OpenCV ピクセル中心原点 (0.0, 0.0) 規約）
import cv2, numpy as np

bundle = np.load("homography_bundle.npz", allow_pickle=False)
H = bundle["homography_matrix"]           # (3, 3) float64
K = bundle["camera_matrix"]               # (3, 3) float64
P = bundle["undistort_camera_matrix"]     # (3, 3) float64
dist = bundle["distortion_coefficients"]  # (N,) float64

pts_raw = np.array([[[u, v]]], dtype=np.float64)  # 元画像(歪みあり)の座標
pts_undist = cv2.undistortPoints(pts_raw, K, dist, P=P)
pts_meter = cv2.perspectiveTransform(pts_undist, H)
```

---

## ファイル構成

- `Sight-Correction.spec`: PyInstaller 用ビルド設定（Windows フォルダー形式パッケージ）
- `installer.iss`: Inno Setup 用インストーラー設定（`SiCo-Setup.exe` 生成）
- `scripts/build_windows.ps1`: フロントエンドビルド・PyInstaller ビルド・Inno Setup コンパイルの一括スクリプト
- `start_gui.vbs`: Windows 用ワンクリック起動スクリプト（コンソール非表示で起動・初回は `.venv` 作成と依存導入を自動実行）
- `デスクトップにショートカット作成.vbs`: アプリアイコン付きのデスクトップショートカット（`SiCo.lnk`）を作成する Windows スクリプト
- `assets/`: アプリアイコン（`sight-correction.ico` / `sight-correction.png`）
- `integrated_app.py`: エントリーポイント（PyWebView GUI 起動および `--calibration-worker` サブプロセス実行）
- `requirements.txt`: ローカル実行用の依存パッケージ（`numpy`, `opencv-contrib-python`, `pywebview`, `requests`, `static-ffmpeg`, `av`）
- `carry_graphy/paths.py`: 共通パス定義（通常 Python 起動と PyInstaller 実行時の切り替え）
- `carry_graphy/core/`: UI 非依存の計算・入出力コア
  - `calibration.py`: ChArUco 動画キャリブレーションエンジン（並列スキャン・2段階粗検出対応）
  - `calibration_io.py`: キャリブレーション `.npz`/`.npy`/`.json` の読込・検証・診断評価（RMSE・HFOV・歪み等）・TXT 出力
  - `board.py`: ChArUco ボード画像の生成・保存
  - `homography.py`: 解像度合わせ・ホモグラフィ計算・6項目診断・実寸スケールワープ・`homography_bundle.npz`/`.txt` 出力
  - `settings.py`: 設定値・ダイアログフォルダ履歴の自動保存（`settings.json`）
- `carry_graphy/web_ui/`: PyWebView ホスト & API ブリッジ
  - `app.py`: 最大化ウィンドウ管理・ネイティブ D&D ハンドリング
  - `api_bridge.py`: JS ↔ Python RPC ブリッジ
  - `image_server.py`: 歪み補正画像・プレビュー配信用ローカル HTTP サーバー
  - `video_frame_cache.py` / `video_media_server.py`: 動画フレームキャッシュ・ローカルメディア配信
  - `ffmpeg_locator.py`: `ffmpeg` / `ffprobe` 探索（`static-ffmpeg` 同梱バイナリ対応）
  - `colab_client.py` / `colab_cli_launcher.py`: Google Colab REST/SSE クライアントおよび SSH ポートフォワード管理
- `frontend/`: React 18 + TypeScript + Vite + Tailwind CSS フロントエンド（`dist/` にビルド済みアセットを同梱）
- `colab_server/`: Google Colab 上で動作する FastAPI キャリブレーションワーカー
- `colab/launch_colab_server.ipynb`: Google Colab 手動接続用ノートブック
- `tests/`: コア計算・I/O の回帰テスト（`test_core_regression.py`）およびパフォーマンス最適化テスト（`test_performance_optimizations.py`）

---

## 開発者向け（Windows パッケージ・インストーラーのビルド）

### 前提ツール
- `.venv` に `pyinstaller` がインストールされていること
  ```powershell
  .\.venv\Scripts\python.exe -m pip install pyinstaller
  ```
- `SiCo-Setup.exe` まで作成する場合は [Inno Setup](https://jrsoftware.org/isinfo.php)（6 / 7）がインストールされていること（`ISCC.exe`）

### 一括ビルド

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build_windows.ps1
```

- ステップ1（PyInstaller）の出力先: `dist\SiCo\`
- ステップ2（Inno Setup）の出力先: `installer_dist\SiCo-Setup.exe`

作成した `SiCo-Setup.exe` は 100 MB を超えるため Git にはコミットせず、[GitHub Releases](https://github.com/Shiro-to215/Sight-Correction/releases) に添付して配布します（ユーザーは上の「インストール」セクションのリンクから最新版のダウンロードへ進めます）。

個別オプション:
- `-SkipFrontend`: 既存の `frontend/dist/` をそのまま使う
- `-SkipInstaller`: PyInstaller のフォルダー形式ビルドのみ実行する

### 個別コマンド

```powershell
# ステップ1: PyInstaller でフォルダー形式パッケージを作成
.\.venv\Scripts\python.exe -m PyInstaller --noconfirm --clean Sight-Correction.spec

# ステップ2: Inno Setup で Setup.exe を作成（環境に合わせてパスを変更してください）
& "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe" .\installer.iss
```

---

## 開発者向け（フロントエンドの再ビルド）

UI（`frontend/src/`）を編集した場合のみ、Node.js 環境で以下を実行して `frontend/dist/` を更新します。

```powershell
cd frontend
npm install
npm run build
```

開発サーバー（Vite HMR）と連携して起動する場合は、`npm run dev` を立ち上げた状態で以下を実行します。

```powershell
.\.venv\Scripts\python.exe integrated_app.py --dev
```
