export interface CalibrationForm {
  video: string;
  output: string;
  squares_x: string;
  squares_y: string;
  square_length: string;
  marker_length: string;
  dictionary: string;
  top_n: string;
  stride: string;
  blur_threshold: string;
  min_corners: string;
  max_frames: string;
  low_coverage: string;
  k3_mode: "auto" | "fixed";
  cpu_mode: "eco" | "standard" | "max";
}

export interface BoardForm {
  dpi: string;
  output: string;
}

export interface HomographyForm {
  image: string;
  frame_index: number;
  width: string;
  height: string;
  output: string;
}

export interface ColabForm {
  mode: "local" | "colab_ssh" | "colab_notebook";
  runtime: string;
  high_mem: boolean;
  notebook_url: string;
  notebook_token: string;
}

export interface ColabStatus {
  connected: boolean;
  server_url: string;
  api_token: string;
  runtime: string;
  last_health?: {
    status?: string;
    cpu_count?: number;
    gpu?: string;
    latency_ms?: number;
  } | null;
  last_error?: string;
  prereqs?: {
    has_colab_cli: boolean;
    has_ssh: boolean;
    has_ssh_key: boolean;
  };
}

export type DiagnosticStatus = "good" | "warn" | "danger" | "neutral";

export interface CalibrationDiagnostics {
  width?: number;
  height?: number;
  fx?: number;
  fy?: number;
  cx?: number;
  cy?: number;
  hfov_deg: number;
  rmse: {
    px: number | null;
    width_ratio_pct: number | null;
    status: DiagnosticStatus;
    label: string;
  };
  focal_aspect: {
    ratio: number;
    diff_pct: number;
    status: DiagnosticStatus;
    label: string;
  };
  principal_point: {
    dx_px: number;
    dy_px: number;
    dx_pct: number;
    dy_pct: number;
    max_abs_pct: number;
    status: DiagnosticStatus;
    label: string;
  };
  radial_monotonicity: {
    is_monotonic: boolean;
    min_derivative: number;
    max_radius: number;
    status: DiagnosticStatus;
    label: string;
  };
  tangential_shift: {
    max_shift_px: number;
    width_ratio_pct: number;
    status: DiagnosticStatus;
    label: string;
  };
  tangential_coeffs: {
    p1: number;
    p2: number;
    p1_status: DiagnosticStatus;
    p2_status: DiagnosticStatus;
  };
  distortion_named: {
    k1: number;
    k2: number;
    p1: number;
    p2: number;
    k3: number;
  };
}

export interface CalibrationCornerEntry {
  corners: [number, number][];
  ids: number[];
}

export interface CalFramesStreamEvent {
  stream_id: number;
  items: Array<{ frame_index: number; url: string }>;
  corners?: Record<string, CalibrationCornerEntry>;
  done: boolean;
}

export interface CalExportEvent {
  type: "progress" | "done" | "error";
  saved?: number;
  saved_count?: number;
  total?: number;
  output_dir?: string;
  error?: string;
}

export interface AppUpdateInfo {
  ok: boolean;
  available: boolean;
  current_version: string;
  latest_version?: string;
  tag?: string;
  release_url?: string;
  download_url?: string;
  asset_size?: number;
  notes?: string;
  can_auto_install?: boolean;
}

export interface AppUpdateEvent {
  type: "available" | "progress" | "launching" | "cancelled" | "error";
  info?: AppUpdateInfo;
  downloaded?: number;
  total?: number;
  error?: string;
}

export interface CalibrationResult {
  width: number;
  height: number;
  rmse: number | null;
  rmse_quality_label: string;
  rmse_quality_tone: "success" | "info" | "warning" | "danger";
  camera_matrix: number[][];
  distortion: number[];
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  source_path: string;
  diagnostics: CalibrationDiagnostics;
  selected_frame_indices?: number[];
  selected_frame_corners?: Record<string, CalibrationCornerEntry>;
  selected_count?: number;
  candidate_count?: number | null;
  union_coverage?: number | null;
  video_file?: string;
  video_path?: string;
  video_exists?: boolean;
  board?: {
    squares_x: number;
    squares_y: number;
    square_length: number;
    marker_length: number;
    dictionary: string;
  } | null;
}

export interface HomographyDiagnostics {
  resolution: {
    center_mm_per_px: number | null;
    min_mm_per_px: number | null;
    max_mm_per_px: number | null;
  };
  warped_scale?: {
    mm_per_px: number;
    width_px: number;
    height_px: number;
    clamped: boolean;
  } | null;
  fov: {
    width_m: number | null;
    height_m: number | null;
    plane_width_m: number | null;
    plane_height_m: number | null;
  };
  scale_ratio: {
    ratio: number | null;
    status: DiagnosticStatus;
    label: string;
  };
  camera_tilt: {
    tilt_deg: number | null;
    pan_deg: number | null;
    pitch_deg: number | null;
    status: DiagnosticStatus;
    label: string;
  };
  occupancy: {
    pct: number | null;
    status: DiagnosticStatus;
    label: string;
  };
  sanity: {
    ok: boolean;
    same_sign_w: boolean | null;
    det_negative: boolean | null;
    convex_quad: boolean | null;
    issues: string[];
    status: DiagnosticStatus;
    label: string;
  };
}

export interface HomographyCompletion {
  loaded: boolean;
  has_embedded_metadata: boolean;
  matrix: number[][];
  matrix_text: string;
  output_path: string;
  txt_path: string;
  txt_exists: boolean;
  bundle_path: string;
  bundle_exists: boolean;
  warped_preview_url: string;
  warped_thumb_url?: string;
  diagnostics?: HomographyDiagnostics;
}

export interface VerifyHomographyData {
  output_path: string;
  has_embedded_metadata: boolean;
  matrix: number[][];
  matrix_text: string;
  diagnostics?: HomographyDiagnostics;
  calibration_diagnostics?: CalibrationDiagnostics | null;
}

export interface InitialStateResponse {
  ok: boolean;
  error?: string;
  calibration: CalibrationForm;
  board: BoardForm;
  homography: HomographyForm;
  default_homography_output?: string;
  colab: ColabForm;
  colab_runtimes: string[];
  calibration_import: string;
  homography_import: string;
  resolution_choice: string;
  loupe_enabled: boolean;
  advanced_calibration_open: boolean;
  dictionaries: string[];
  directories: Record<string, string>;
}

export interface OutputConflictCheckResponse {
  ok: boolean;
  error?: string;
  output_dir?: string;
  has_conflict: boolean;
  existing_files: string[];
  default_files?: string[];
  next_suffix: string;
  next_files: string[];
}

export interface VideoPickerSession {
  file_path: string;
  file_name: string;
  width: number;
  height: number;
  fps: number;
  fps_str: string;
  duration_sec: number;
  frame_count: number;
  codec_name: string;
  has_audio?: boolean;
  token: string;
  scrub_step: number;
  video_url: string;
  audio_url?: string;
  stream_url: string;
  ws_url?: string;
  frame_url_template: string;
  prefetch_url_template: string;
  fine_url_template: string;
  batch_url_template?: string;
  stride_url_template?: string;
  drag_map_url: string;
  stats_url_template?: string;
}

export interface CacheStats {
  scrubCount: number;
  scrubTotal: number;
  scrubStep: number;
  fineCount: number;
  dragCount: number;
  totalFrames: number;
  ramBytes: number;
  hwAccel: string;
  lastError?: string;
  cachedRanges: Array<[number, number]>;
}

export interface CalibrationEvent {
  type: "progress" | "log" | "done" | "cancelled" | "error";
  progress?: {
    stage?: string;
    overall?: number | null;
    phase?: number | null;
    detail?: string;
    indeterminate?: boolean;
  };
  line?: string;
  calibration?: CalibrationResult;
  summary_path?: string;
  suggested_homography_output?: string;
  error?: string;
}

type PyWebViewApi = {
  get_initial_state: () => Promise<InitialStateResponse>;
  wait_warmup: () => Promise<{ ok: boolean }>;
  notify_frontend_ready?: () => Promise<{ ok: boolean }>;
  release_warm_calibration_worker?: () => Promise<{ ok: boolean }>;
  pause_video_picker?: () => Promise<{ ok: boolean }>;
  save_settings: (payload: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  pick_file: (
    kind: string,
    initial_dir?: string,
    default_name?: string
  ) => Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }>;
  open_folder: (path_str: string) => Promise<{ ok: boolean; error?: string }>;
  generate_board: (values: Record<string, string>) => Promise<{
    ok: boolean;
    error?: string;
    output_path?: string;
    width_px?: number;
    height_px?: number;
    preview_url?: string;
  }>;
  get_aruco_sample: (dictionary_name: string) => Promise<{
    ok: boolean;
    error?: string;
    data_url?: string;
    grid?: string;
    count?: string;
  }>;
  preview_reference_image: (
    image_path_str: string,
    frame_index?: number
  ) => Promise<{
    ok: boolean;
    error?: string;
    width?: number;
    height?: number;
    is_video?: boolean;
    frame_index?: number;
    frame_count?: number;
    fps?: number;
    duration_sec?: number;
    preview_url?: string;
  }>;
  prepare_video_picker: (
    video_path_str: string
  ) => Promise<{ ok: boolean; error?: string } & Partial<VideoPickerSession>>;
  preview_video_frame: (
    video_path_str: string,
    frame_index?: number
  ) => Promise<{
    ok: boolean;
    error?: string;
    width?: number;
    height?: number;
    is_video?: boolean;
    frame_index?: number;
    frame_count?: number;
    fps?: number;
    duration_sec?: number;
    preview_url?: string;
  }>;
  preview_video: (video_path_str: string) => Promise<{
    ok: boolean;
    error?: string;
    width?: number;
    height?: number;
    fps?: number;
    frame_count?: number;
    duration_sec?: number;
    preview_url?: string;
  }>;
  check_calibration_output_conflict: (
    output_dir_str: string
  ) => Promise<OutputConflictCheckResponse>;
  check_homography_output_conflict: (
    output_dir_str: string
  ) => Promise<OutputConflictCheckResponse>;
  start_calibration: (values: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
  cancel_calibration: () => Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
  colab_get_status: () => Promise<{ ok: boolean; error?: string } & Partial<ColabStatus>>;
  colab_test_connection: (
    server_url: string,
    api_token: string
  ) => Promise<{ ok: boolean; error?: string; health?: ColabStatus["last_health"] }>;
  colab_start_ssh: (
    runtime: string,
    high_mem: boolean
  ) => Promise<{ ok: boolean; error?: string } & Partial<ColabStatus>>;
  colab_stop_ssh: () => Promise<{ ok: boolean; error?: string } & Partial<ColabStatus>>;
  colab_export_notebook: (
    target_path?: string
  ) => Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }>;
  import_calibration: (path_str: string) => Promise<{
    ok: boolean;
    error?: string;
    calibration?: CalibrationResult;
    suggested_homography_output?: string;
  }>;
  prepare_homography_image: (
    image_path_str: string,
    resolution_mode?: string | null,
    frame_index?: number
  ) => Promise<{
    ok: boolean;
    error?: string;
    needs_resolution_choice?: boolean;
    aspect_ratio_mismatch?: boolean;
    image_size?: [number, number];
    calibration_size?: [number, number];
    width?: number;
    height?: number;
    image_url?: string;
    alignment?: Record<string, unknown>;
  }>;
  import_homography: (path_str: string) => Promise<{ ok: boolean; error?: string } & Partial<HomographyCompletion>>;
  compute_and_save_homography: (
    points: [number, number][],
    width_text: string,
    height_text: string,
    output_dir_str: string,
    conflict_mode?: "overwrite" | "rename"
  ) => Promise<{ ok: boolean; error?: string } & Partial<HomographyCompletion>>;
  save_warped_image: (
    target_path_str?: string
  ) => Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }>;
  save_undistorted_image: (
    image_path_str: string,
    resolution_mode?: string,
    target_path_str?: string,
    frame_index?: number
  ) => Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }>;
  apply_homography_to_image: (image_path_str: string) => Promise<{
    ok: boolean;
    error?: string;
    warped_preview_url?: string;
    warped_thumb_url?: string;
    warped_scale?: {
      mm_per_px: number;
      width_px: number;
      height_px: number;
      clamped: boolean;
    };
  }>;
  verify_load_homography: (
    path_str: string
  ) => Promise<{ ok: boolean; error?: string } & Partial<VerifyHomographyData>>;
  verify_apply_image: (
    image_path_str: string,
    frame_index?: number
  ) => Promise<{
    ok: boolean;
    error?: string;
    warped_preview_url?: string;
    warped_scale?: {
      mm_per_px: number;
      width_px: number;
      height_px: number;
      clamped: boolean;
    };
    is_video?: boolean;
    frame_index?: number;
    frame_count?: number;
    fps?: number;
    duration_sec?: number;
  }>;
  verify_save_warped_image: (
    target_path_str?: string
  ) => Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }>;
  get_update_info: () => Promise<AppUpdateInfo>;
  start_app_update: () => Promise<{
    ok: boolean;
    started?: boolean;
    opened_browser?: boolean;
    error?: string;
  }>;
  cancel_app_update: () => Promise<{ ok: boolean }>;
  open_external_url: (url: string) => Promise<{ ok: boolean; error?: string }>;
  get_calibration_frame_preview: (
    video_path_str: string,
    frame_index: number,
    with_overlay?: boolean,
    max_dim?: number
  ) => Promise<{
    ok: boolean;
    video_missing?: boolean;
    error?: string;
    frame_index?: number;
    url?: string;
    width?: number;
    height?: number;
    corner_count?: number;
    corner_data?: CalibrationCornerEntry | null;
  }>;
  start_calibration_frames_stream: (
    video_path_str: string,
    frame_indices: number[],
    max_dim?: number
  ) => Promise<{
    ok: boolean;
    video_missing?: boolean;
    error?: string;
    stream_id?: number;
    cached?: Array<{ frame_index: number; url: string }>;
    pending_count?: number;
    done?: boolean;
  }>;
  stop_calibration_frames_stream: () => Promise<{ ok: boolean }>;
  get_calibration_export_status: () => Promise<{
    ok: boolean;
    active: boolean;
    saved: number;
    total: number;
  }>;
  check_calibration_frames_export_conflict: (
    video_path_str: string,
    output_dir_str: string
  ) => Promise<OutputConflictCheckResponse>;
  export_calibration_frames: (
    video_path_str: string,
    frame_indices: number[],
    fmt?: "jpg" | "png",
    with_overlay?: boolean,
    output_dir_str?: string,
    conflict_mode?: "overwrite" | "rename"
  ) => Promise<{
    ok: boolean;
    started?: boolean;
    video_missing?: boolean;
    cancelled?: boolean;
    error?: string;
    saved_count?: number;
    total?: number;
    output_dir?: string;
    files?: string[];
  }>;
};

declare global {
  interface Window {
    pywebview?: {
      api?: PyWebViewApi;
    };
  }
}

function hasReadyApi(): PyWebViewApi | null {
  const api = window.pywebview?.api;
  if (api && typeof api.get_initial_state === "function") {
    return api;
  }
  return null;
}

export async function waitForApi(): Promise<PyWebViewApi> {
  const readyApi = hasReadyApi();
  if (readyApi) {
    return readyApi;
  }
  return new Promise<PyWebViewApi>((resolve, reject) => {
    const onReady = () => {
      const api = hasReadyApi();
      if (api) {
        window.clearTimeout(timeout);
        window.removeEventListener("pywebviewready", onReady);
        resolve(api);
      }
    };

    const timeout = window.setTimeout(() => {
      window.removeEventListener("pywebviewready", onReady);
      const api = hasReadyApi();
      if (api) {
        resolve(api);
      } else {
        reject(new Error("PyWebView API ブリッジに接続できませんでした。"));
      }
    }, 5000);

    window.addEventListener("pywebviewready", onReady);
  });
}

export function subscribeCalibrationEvents(handler: (ev: CalibrationEvent) => void): () => void {
  const listener = (e: Event) => {
    const custom = e as CustomEvent<CalibrationEvent>;
    if (custom.detail) {
      handler(custom.detail);
    }
  };
  window.addEventListener("pywebview:calibration", listener);
  return () => window.removeEventListener("pywebview:calibration", listener);
}

export function subscribeCalFramesEvents(handler: (ev: CalFramesStreamEvent) => void): () => void {
  const listener = (e: Event) => {
    const custom = e as CustomEvent<CalFramesStreamEvent>;
    if (custom.detail) {
      handler(custom.detail);
    }
  };
  window.addEventListener("pywebview:cal-frames", listener);
  return () => window.removeEventListener("pywebview:cal-frames", listener);
}

export function subscribeCalExportEvents(handler: (ev: CalExportEvent) => void): () => void {
  const listener = (e: Event) => {
    const custom = e as CustomEvent<CalExportEvent>;
    if (custom.detail) {
      handler(custom.detail);
    }
  };
  window.addEventListener("pywebview:cal-export", listener);
  return () => window.removeEventListener("pywebview:cal-export", listener);
}

export function subscribeUpdateEvents(handler: (ev: AppUpdateEvent) => void): () => void {
  const listener = (e: Event) => {
    const custom = e as CustomEvent<AppUpdateEvent>;
    if (custom.detail) {
      handler(custom.detail);
    }
  };
  window.addEventListener("pywebview:update", listener);
  return () => window.removeEventListener("pywebview:update", listener);
}

export function subscribeFileDrops(handler: (paths: string[]) => void): () => void {
  const listener = (e: Event) => {
    const custom = e as CustomEvent<{ paths?: string[] }>;
    if (custom.detail?.paths?.length) {
      handler(custom.detail.paths);
    }
  };
  window.addEventListener("pywebview:files-dropped", listener);
  return () => window.removeEventListener("pywebview:files-dropped", listener);
}
