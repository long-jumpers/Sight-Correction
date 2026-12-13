# Carry-Graphy（キャリブレーション・ホモグラフィ統合アプリ）

カメラキャリブレーションからホモグラフィ行列の作成までをひとつのウィンドウで行うデスクトップアプリです。  
UI は **PyWebView + React / TypeScript**（ライト・グラスモーフィズム）で構成されており、ローカル並列解析に加えて **Google Colab ハイブリッド実行（SSH直結 / ノートブック）** にも対応しています。既存のキャリブレーションデータを読み込めば、解析を省略してホモグラフィ作成へ進めます。

---

## セットアップ

Python 3.10 以降が必要です。ビルド済みのフロントエンド（`frontend/dist/`）を同梱しているため、**通常の実行に Node.js は不要**です。  
OS ごとに仮想環境を作成し、依存パッケージをインストールしてください（別 OS で作成した `.venv` は使い回さないでください）。

### Windows（PowerShell / コマンドプロンプト）

Python インストール時に **「Add python.exe to PATH」** を有効にしてください（Windows 10 / 11 標準の WebView2 ランタイムを使用します）。  
`start_gui.bat` をダブルクリックすると、仮想環境 `.venv` の作成・依存パッケージ導入から GUI 起動まで自動で行います。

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

---

## 起動

- **Windows（簡単起動）**: `start_gui.bat` をダブルクリック（コンソールを表示せず GUI のみ起動）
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

上部フェーズバーで **4 つのメイン工程** の進行状況を確認・移動できます。入力値や直前のパスは自動で記憶され、次回起動時に復元されます。  
ChArUco ボードを作成したい場合は、ヘッダー右端の **「ボード作成」** ボタンからいつでもサブモーダルを開けます。

### 1. カメラキャリブレーション
- **動画の読み込み**: 左上のエリアへ動画をドラッグ＆ドロップ（またはクリック選択）すると、先頭フレームのプレビューと解像度・FPS・フレーム数が表示されます。
- **詳細設定**: ArUco 辞書を選ぶと実際のマーカー見本（ID=0）が表示されます。`stride`・`top_n`・`blur_threshold`・`min_corners`・`low_coverage` はスライダーまたは数値入力で調整できます。
- **実行方式の切替（ローカル / Colab）**:
  - **ローカル**: 単一シーケンシャル動画デコード + スレッド並列（`ThreadPoolExecutor`）+ 粗検出 ROI クロップで高速に解析します。
  - **Colab**: **「Colab設定」** から **SSH直結（CLI）** または **ノートブック（`colab/launch_colab_server.ipynb`）** を設定し、クラウド環境で解析できます（※OpenCV の ArUco / `calibrateCamera` は CPU で動作するため、GPU より High-RAM / 多 vCPU ランタイムの方が高速になります）。
- **解析実行・中断・ログ**: **「解析開始」** で実行し、実行中は **「解析を中断」** ボタンで即座に停止できます。左下の **ログ** は明示的に「クリア」を押すまで保持されます。
- **既存データの読み込み**: 右下の「既存データ」から保存済み `.npz` / `.npy` を読み込んで次へ進めます。キャリブレーション完了・読込時に、ホモグラフィ出力先は自動でキャリブレーションと同じフォルダに設定されます（後から変更可能）。

### 2. ホモグラフィ設定
- 適用中のキャリブレーション情報（解像度・再投影誤差 RMSE 評価：良好 `< 0.05%` / 標準 `<= 0.10%` / 注意 `> 0.10%`［画像幅比］・焦点距離・主点）を確認できます。
- 左エリアへ基準画像をドラッグ＆ドロップ（またはクリック選択）するとサムネイルが表示されます。
- 基準画像とキャリブレーションの解像度が異なる場合は、どちらの解像度に合わせるかインラインで選択できます。
- 平面の実寸（幅・高さ m）と出力先 `.npy` を指定して次へ進むか、既存のホモグラフィ `.npy` / `.npz` を読み込んで完了画面へ進めます。

### 3. 四隅の選択
- 四隅を **「左下 → 右下 → 右上 → 左上」** の順に左クリックして指定します。
- **右クリック＋ドラッグ** で拡大画像を移動できます（頂点ドラッグ移動や、選択中頂点の矢印キー `1px` / `Shift+矢印 0.1px` 微調整にも対応）。
- ホイールまたは上部ボタンで **最大 30 倍** までズームでき、高倍率時はピクセル境界が鮮明に表示されます。
- **拡大ルーペ** はメインキャンバスの倍率に連動してさらに細かく拡大表示され、カーソルが右上に近づくと自動で左上へ退避します。

### 4. 行列出力（完了）
- **ホモグラフィ変換プレビュー**: 選択した四隅の実寸比率に基づいて画像全体を正面視点へ変換したプレビューを表示します。**「変換後画像を保存」** から PNG / JPEG として保存できます。
- **変換行列 H（3 × 3）**: ワンクリックでコピーできます。
- **出力ファイル**: 保存フォルダをエクスプローラーで開けます。

---

## 出力ファイル仕様

既定ではプロジェクト直下の `統合結果/` フォルダーに保存されます（画面から変更可能）。

- **ChArUco ボード（サブツール）**
  - `charuco_board.png`（既定 300 dpi。印刷時は「用紙サイズに合わせる」をオフにして 100% で印刷してください）
- **キャリブレーション結果**
  - `calibration/calibration.npz`: `camera_matrix`, `distortion_coefficients`, `image_size`, `rmse`
  - `calibration/calibration_summary.txt`: 解像度・RMSE・カメラ行列・歪み定数の確認用テキスト
- **ホモグラフィ結果**（既定ではキャリブレーションと同じ出力フォルダに保存）
  - `homography_matrix.npy`: ホモグラフィ行列（3×3 `float64` 配列）
  - `homography_matrix.txt`: 行列・変換条件・座標対応・カメラ情報・Python サンプルコードの確認用テキスト
  - `homography_bundle.npz`: 他アプリ連携用の統合 NPZ アーカイブ（`homography_matrix`, `homography_matrix_inv`, `homography_matrix_normalized`, `image_points_undistorted_px`, `plane_points_m`, `plane_size_m`, `image_size`, `camera_matrix`, `undistort_camera_matrix`, `calibration_camera_matrix`, `distortion_coefficients`, `calibration_image_size`, `metadata_json`）

```python
# 外部スクリプトでの読み込み・座標変換例（OpenCV ピクセル中心原点 (0.0, 0.0) 規約）
import cv2, numpy as np

H = np.load("homography_matrix.npy", allow_pickle=False)  # (3, 3) float64
bundle = np.load("homography_bundle.npz", allow_pickle=False)
K = bundle["camera_matrix"]
P = bundle["undistort_camera_matrix"]
dist = bundle["distortion_coefficients"]

pts_raw = np.array([[[u, v]]], dtype=np.float64)
pts_undist = cv2.undistortPoints(pts_raw, K, dist, P=P)
pts_meter = cv2.perspectiveTransform(pts_undist, H)
```

---

## ファイル構成

- `start_gui.bat`: Windows 用ワンクリック起動スクリプト（初回は `.venv` 作成と依存導入を自動実行）
- `integrated_app.py`: エントリーポイント（PyWebView GUI 起動および `--calibration-worker` サブプロセス実行）
- `requirements.txt`: ローカル実行用の依存パッケージ（`numpy`, `opencv-contrib-python`, `pywebview`, `requests`）
- `carry_graphy/core/`: UI 非依存の計算・入出力コア
  - `calibration.py`: ChArUco 動画キャリブレーションエンジン（並列スキャン・2段階粗検出対応）
  - `calibration_io.py`: キャリブレーション `.npz`/`.npy`/`.json` の読込・検証・RMSE 評価・TXT 出力
  - `board.py`: ChArUco ボード画像の生成・保存
  - `homography.py`: 解像度合わせ・ホモグラフィ計算・変換プレビュー・`.npy`/`.txt`/`homography_bundle.npz` 出力
  - `settings.py`: 設定値・パス履歴の自動保存（`settings.json`）
- `carry_graphy/web_ui/`: PyWebView ホスト & API ブリッジ
  - `app.py`: ウィンドウ管理・ネイティブ D&D ハンドリング
  - `api_bridge.py`: JS ↔ Python RPC ブリッジ
  - `image_server.py`: 歪み補正画像・プレビュー配信用ローカル HTTP サーバー
  - `colab_client.py` / `colab_cli_launcher.py`: Google Colab REST/SSE クライアントおよび SSH ポートフォワード管理
- `frontend/`: React 18 + TypeScript + Vite + Tailwind CSS フロントエンド（`dist/` にビルド済みアセットを同梱）
- `colab_server/`: Google Colab 上で動作する FastAPI キャリブレーションワーカー
- `colab/launch_colab_server.ipynb`: Google Colab 手動接続用ノートブック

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
