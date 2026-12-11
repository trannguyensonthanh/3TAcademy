"""Huấn luyện & Kiểm chuẩn Mô hình Dự báo Sớm Bỏ học `LightGBM + TreeSHAP` (`V2`) trên Tập Công khai `OULAD`.

Nguồn dữ liệu học thuật chuẩn quốc tế:
- **Open University Learning Analytics Dataset (OULAD)** — Kuzilek et al., *Scientific Data* 4, 170171 (2017),
  UCI Machine Learning Repository ID 349 (`32,593` lượt sinh viên đăng ký học phần, `~10.6 triệu` bản ghi tương tác VLE).

Quy trình chống Rò rỉ Dữ liệu Tương lai (Strict Temporal Anti-Leakage Protocol):
1. Loại bỏ các trường hợp hủy đăng ký trước ngày khai giảng (`date_unregistration < 0`).
2. Tại mỗi mốc quan sát cảnh báo sớm `T = alpha * L` (`alpha in {0.25, 0.50, 0.75}` thời lượng môn học `L`),
   CHỈ giữ lại những sinh viên vẫn đang theo học hợp lệ tại ngày `T` (`date_unregistration is NaN` hoặc `> T`)
   và chỉ sử dụng dữ liệu tương tác `studentVle.date <= T` cùng các bài kiểm tra có hạn nộp `assessments.date <= T`.
3. Phân tách `80% Train / 20% Held-out Test` theo **`GroupShuffleSplit` trên `id_student`** (đảm bảo 100% một sinh viên
   không bao giờ xuất hiện đồng thời ở cả tập Train và tập Test).
4. Đối chứng trên tập Test độc lập:
   - `V0` (Naive Inactivity Baseline)
   - `V1` (Domain Heuristic Weighted Formula)
   - `Logistic Regression` (Linear ML Baseline)
   - `Random Forest` (Bagging Ensemble Baseline)
   - `V2` (**`LightGBM + Exact TreeSHAP`** — Gradient Boosted Decision Trees có ràng buộc đơn điệu `monotone_constraints`)
5. Xuất file mô hình văn bản gốc `apps/ai-service/models/analytics/dropout_lgbm_v2.txt` + siêu dữ liệu `dropout_lgbm_meta.json`
   và báo cáo benchmark `apps/ai-service/evals/reports/oulad_public_benchmark_v2.json`.
"""

from __future__ import annotations

import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("MKL_NUM_THREADS", "1")

from datetime import datetime, timezone
import json
from pathlib import Path
import zipfile
from typing import Any, Dict, List, Tuple

import httpx
import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    brier_score_loss,
    f1_score,
    precision_score,
    recall_score,
    roc_auc_score,
)
from sklearn.model_selection import GroupShuffleSplit

SERVICE_ROOT = Path(__file__).resolve().parents[1]
OULAD_CACHE_DIR = SERVICE_ROOT / "evals" / "datasets" / ".cache" / "oulad"
ANALYTICS_MODEL_DIR = SERVICE_ROOT / "models" / "analytics"
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"

FEATURE_NAMES: List[str] = [
    "pace_lag",
    "inactivity_norm",
    "quiz_fail_ratio",
    "score_deficit_norm",
    "engagement_dropoff",
    "course_maturity",
]

# Ràng buộc đơn điệu vật lý (Monotonicity Constraints):
# Khi độ trễ bài học, số ngày vắng mặt, tỷ lệ trượt Quiz, độ thiếu hụt điểm hoặc mức bỏ dở tăng lên,
# xác suất rủi ro bỏ học KHÔNG BAO GIỜ được giảm phi lý do nhiễu mẫu (`+1` cho 5 đặc trưng rủi ro, `0` cho giai đoạn môn học).
MONOTONE_CONSTRAINTS: List[int] = [1, 1, 1, 1, 1, 0]

OULAD_URLS = [
    "https://archive.ics.uci.edu/static/public/349/open+university+learning+analytics+dataset.zip",
    "https://analyse.kmi.open.ac.uk/open_dataset/download",
]


def ensure_oulad_downloaded(cache_dir: Path = OULAD_CACHE_DIR) -> Path:
    """Đảm bảo 7 bảng CSV gốc của OULAD đã có trên ổ đĩa."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    required = ["courses.csv", "assessments.csv", "studentInfo.csv", "studentRegistration.csv", "studentAssessment.csv", "studentVle.csv"]
    if all((cache_dir / fn).exists() for fn in required):
        return cache_dir

    zip_path = cache_dir / "oulad.zip"
    if not zip_path.exists() or zip_path.stat().st_size < 10_000_000:
        for url in OULAD_URLS:
            try:
                print(f"[OULAD] Đang tải từ {url} ...")
                with httpx.Client(follow_redirects=True, timeout=240.0) as client:
                    with client.stream("GET", url) as resp:
                        resp.raise_for_status()
                        with open(zip_path, "wb") as f:
                            for chunk in resp.iter_bytes(131072):
                                f.write(chunk)
                if zip_path.stat().st_size >= 10_000_000:
                    break
            except Exception as exc:
                print(f"[WARN] Tải từ {url} thất bại: {exc}")

    with zipfile.ZipFile(zip_path, "r") as zf:
        zf.extractall(cache_dir)
    return cache_dir


def build_temporal_oulad_snapshots(
    cache_dir: Path,
    cutoff_ratios: Tuple[float, ...] = (0.25, 0.50, 0.75),
    pass_mark: float = 40.0,
) -> pd.DataFrame:
    """Trích xuất vector 6 đặc trưng chuẩn hóa `[0, 1]` tại các mốc cảnh báo sớm không rò rỉ tương lai."""
    courses = pd.read_csv(cache_dir / "courses.csv", na_values=["?", ""])
    assessments = pd.read_csv(cache_dir / "assessments.csv", na_values=["?", ""])
    student_info = pd.read_csv(cache_dir / "studentInfo.csv", na_values=["?", ""])
    student_reg = pd.read_csv(cache_dir / "studentRegistration.csv", na_values=["?", ""])
    student_ass = pd.read_csv(cache_dir / "studentAssessment.csv", na_values=["?", ""])

    courses["module_presentation_length"] = pd.to_numeric(courses["module_presentation_length"], errors="coerce")
    assessments["date"] = pd.to_numeric(assessments["date"], errors="coerce")
    student_reg["date_registration"] = pd.to_numeric(student_reg["date_registration"], errors="coerce")
    student_reg["date_unregistration"] = pd.to_numeric(student_reg["date_unregistration"], errors="coerce")

    # Đọc luồng 10.6 triệu dòng clickstream theo từng lô 1 triệu dòng để giữ đỉnh RAM < 180 MB
    vle_parts: List[pd.DataFrame] = []
    for chunk in pd.read_csv(
        cache_dir / "studentVle.csv",
        usecols=["code_module", "code_presentation", "id_student", "date", "sum_click"],
        na_values=["?", ""],
        chunksize=1_000_000,
    ):
        chunk["date"] = pd.to_numeric(chunk["date"], errors="coerce").fillna(0.0)
        chunk["sum_click"] = pd.to_numeric(chunk["sum_click"], errors="coerce").fillna(0.0)
        agg_chunk = chunk.groupby(
            ["code_module", "code_presentation", "id_student", "date"], as_index=False
        )["sum_click"].sum()
        vle_parts.append(agg_chunk)
    vle_daily = (
        pd.concat(vle_parts, ignore_index=True)
        .groupby(["code_module", "code_presentation", "id_student", "date"], as_index=False)["sum_click"]
        .sum()
    )
    del vle_parts

    # Gộp thông tin đăng ký & độ dài học phần
    base = (
        student_info[["code_module", "code_presentation", "id_student", "final_result"]]
        .merge(student_reg, on=["code_module", "code_presentation", "id_student"], how="left")
        .merge(courses, on=["code_module", "code_presentation"], how="left")
    )
    # Loại bỏ sinh viên rút hồ sơ trước ngày bắt đầu môn học (date_unregistration < 0)
    base = base[base["date_unregistration"].isna() | (base["date_unregistration"] >= 0)].copy()
    base["target_dropout"] = base["final_result"].isin(["Withdrawn", "Fail"]).astype(np.int32)

    # Chỉ xét các bài kiểm tra quá trình (TMA / CMA) có lịch hạn nộp rõ ràng (`date` hợp lệ)
    proc_ass = assessments[
        (assessments["assessment_type"].isin(["TMA", "CMA"])) & (assessments["date"].notna())
    ][["code_module", "code_presentation", "id_assessment", "date"]].copy()
    proc_ass["date"] = proc_ass["date"].astype(float)

    stu_ass = student_ass.merge(proc_ass, on="id_assessment", how="inner")
    stu_ass["score"] = pd.to_numeric(stu_ass["score"], errors="coerce").fillna(0.0)
    stu_ass["date_submitted"] = pd.to_numeric(stu_ass["date_submitted"], errors="coerce").fillna(9999.0)

    all_snapshots: List[pd.DataFrame] = []
    key_cols = ["code_module", "code_presentation", "id_student"]

    for ratio in cutoff_ratios:
        snap = base.copy()
        snap["cutoff_ratio"] = ratio
        snap["cutoff_day"] = np.round(snap["module_presentation_length"] * ratio)

        # Chống rò rỉ nhãn: Chỉ dự báo trên sinh viên CHƯA hủy môn tính đến thời điểm `cutoff_day`
        snap = snap[
            snap["date_unregistration"].isna() | (snap["date_unregistration"] > snap["cutoff_day"])
        ].copy()

        # 1. Tính số bài kiểm tra đã đến hạn (`date <= cutoff_day`) của từng đợt mở môn
        mod_cutoffs = snap[["code_module", "code_presentation", "cutoff_day"]].drop_duplicates()
        due_ass = proc_ass.merge(mod_cutoffs, on=["code_module", "code_presentation"], how="inner")
        due_ass = due_ass[due_ass["date"] <= due_ass["cutoff_day"]]
        due_counts = (
            due_ass.groupby(["code_module", "code_presentation"], as_index=False)["id_assessment"]
            .count()
            .rename(columns={"id_assessment": "due_count"})
        )
        snap = snap.merge(due_counts, on=["code_module", "code_presentation"], how="left")
        snap["due_count"] = snap["due_count"].fillna(0).astype(int)

        # 2. Lọc các bài nộp của sinh viên tính đến đúng ngày `cutoff_day` (`date_submitted <= cutoff_day`)
        stu_cut = stu_ass.merge(
            snap[key_cols + ["cutoff_day"]],
            on=key_cols,
            how="inner",
        )
        obs_sub = stu_cut[stu_cut["date_submitted"] <= stu_cut["cutoff_day"]].copy()
        obs_sub["is_passed_due"] = (
            (obs_sub["score"] >= pass_mark) & (obs_sub["date"] <= obs_sub["cutoff_day"])
        ).astype(int)
        obs_sub["is_failed"] = (obs_sub["score"] < pass_mark).astype(int)

        sub_agg = (
            obs_sub.groupby(key_cols, as_index=False)
            .agg(
                total_attempts=("id_assessment", "count"),
                passed_due_count=("is_passed_due", "sum"),
                failed_attempts=("is_failed", "sum"),
                min_score=("score", "min"),
                mean_score=("score", "mean"),
            )
        )
        snap = snap.merge(sub_agg, on=key_cols, how="left")
        snap["total_attempts"] = snap["total_attempts"].fillna(0).astype(int)
        snap["passed_due_count"] = snap["passed_due_count"].fillna(0).astype(int)
        snap["failed_attempts"] = snap["failed_attempts"].fillna(0).astype(int)

        # 3. Tổng hợp hành vi tương tác VLE chỉ trong khoảng `date <= cutoff_day`
        vle_cut = vle_daily.merge(snap[key_cols + ["cutoff_day"]], on=key_cols, how="inner")
        vle_obs = vle_cut[vle_cut["date"] <= vle_cut["cutoff_day"]].copy()
        vle_obs["is_early_half"] = (vle_obs["date"] <= (vle_obs["cutoff_day"] * 0.5)).astype(int)
        vle_obs["early_clicks"] = vle_obs["sum_click"] * vle_obs["is_early_half"]
        vle_obs["recent_clicks"] = vle_obs["sum_click"] * (1 - vle_obs["is_early_half"])

        vle_agg = (
            vle_obs.groupby(key_cols, as_index=False)
            .agg(
                last_vle_day=("date", "max"),
                total_clicks=("sum_click", "sum"),
                early_clicks=("early_clicks", "sum"),
                recent_clicks=("recent_clicks", "sum"),
            )
        )
        snap = snap.merge(vle_agg, on=key_cols, how="left")
        snap["total_clicks"] = snap["total_clicks"].fillna(0.0)
        snap["early_clicks"] = snap["early_clicks"].fillna(0.0)
        snap["recent_clicks"] = snap["recent_clicks"].fillna(0.0)
        # Nếu chưa từng mở VLE lần nào từ ngày nhập học đến ngày T -> coi lần hoạt động cuối là ngày 0 (hoặc ngày đăng ký)
        fallback_start = np.minimum(0.0, snap["date_registration"].fillna(0.0))
        snap["days_inactive"] = np.maximum(
            0.0, snap["cutoff_day"] - snap["last_vle_day"].fillna(fallback_start)
        )

        # --- Chuẩn hóa 6 đặc trưng [0, 1] đồng nhất với `EnrollmentEngagementFeatures` ---
        due_safe = np.maximum(1, snap["due_count"])
        missing_due = np.maximum(0, snap["due_count"] - snap["passed_due_count"])
        snap["pace_lag"] = np.where(
            snap["due_count"] > 0,
            np.clip(missing_due / due_safe, 0.0, 1.0),
            0.0,
        )

        snap["inactivity_norm"] = np.clip(snap["days_inactive"] / 21.0, 0.0, 1.0)

        missed_unattempted = np.maximum(0, snap["due_count"] - snap["total_attempts"])
        effective_den = np.maximum(1, np.maximum(snap["due_count"], snap["total_attempts"]))
        snap["quiz_fail_ratio"] = np.where(
            (snap["due_count"] > 0) | (snap["total_attempts"] > 0),
            np.clip((snap["failed_attempts"] + missed_unattempted) / effective_den, 0.0, 1.0),
            0.0,
        )

        raw_deficit = np.where(
            snap["failed_attempts"] > 0,
            np.clip((pass_mark - snap["min_score"].fillna(0.0)) / pass_mark, 0.0, 1.0),
            np.where(
                (snap["due_count"] >= 1) & (snap["total_attempts"] == 0),
                0.55,
                0.0,
            ),
        )
        snap["score_deficit_norm"] = raw_deficit

        click_ratio = np.where(
            snap["early_clicks"] > 0,
            snap["recent_clicks"] / np.maximum(1.0, snap["early_clicks"]),
            np.where(snap["recent_clicks"] > 0, 1.0, 0.0),
        )
        snap["engagement_dropoff"] = np.where(
            snap["total_clicks"] <= 0,
            0.85,
            np.clip(1.0 - click_ratio, 0.0, 1.0),
        )
        snap["course_maturity"] = np.clip(snap["cutoff_ratio"], 0.0, 1.0)

        all_snapshots.append(
            snap[
                key_cols
                + ["cutoff_ratio", "cutoff_day", "target_dropout"]
                + FEATURE_NAMES
            ]
        )

    return pd.concat(all_snapshots, ignore_index=True)


def _eval_probs(y_true: np.ndarray, y_prob: np.ndarray, threshold: float = 0.50) -> Dict[str, float]:
    y_pred = (y_prob >= threshold).astype(np.int32)
    return {
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 4),
        "precision": round(float(precision_score(y_true, y_pred, zero_division=0)), 4),
        "recall": round(float(recall_score(y_true, y_pred, zero_division=0)), 4),
        "f1Score": round(float(f1_score(y_true, y_pred, zero_division=0)), 4),
        "rocAuc": round(float(roc_auc_score(y_true, y_prob)), 4),
        "prAuc": round(float(average_precision_score(y_true, y_prob)), 4),
        "brierScore": round(float(brier_score_loss(y_true, y_prob)), 4),
    }


def main() -> None:
    cache_dir = ensure_oulad_downloaded()
    print("[OULAD] Đang xây dựng bảng đặc trưng cảnh báo sớm chống rò rỉ dữ liệu...")
    df = build_temporal_oulad_snapshots(cache_dir)
    print(
        f"[OULAD] Tổng số mẫu quan sát hợp lệ: {len(df):,} "
        f"(Số sinh viên duy nhất: {df['id_student'].nunique():,}, Tỷ lệ bỏ học/trượt: {df['target_dropout'].mean():.3f})"
    )

    gss = GroupShuffleSplit(n_splits=1, test_size=0.20, random_state=42)
    train_idx, test_idx = next(gss.split(df, df["target_dropout"], groups=df["id_student"]))
    train_df = df.iloc[train_idx].reset_index(drop=True)
    test_df = df.iloc[test_idx].reset_index(drop=True)

    X_train = train_df[FEATURE_NAMES].to_numpy(dtype=np.float32)
    y_train = train_df["target_dropout"].to_numpy(dtype=np.int32)
    X_test = test_df[FEATURE_NAMES].to_numpy(dtype=np.float32)
    y_test = test_df["target_dropout"].to_numpy(dtype=np.int32)

    # 1. Baseline V0: Naive Inactivity (`days_inactive / 14`)
    v0_prob = np.clip((X_test[:, 1] * 21.0) / 14.0, 0.0, 1.0)

    # 2. Baseline V1: Công thức trọng số chuyên gia 4 đặc trưng hiện tại
    f_pace = X_test[:, 0]
    f_inact = np.clip((X_test[:, 1] * 21.0) / 14.0, 0.0, 1.0)
    f_quiz = np.clip(0.60 * X_test[:, 2] + 0.65 * X_test[:, 3], 0.0, 1.0)
    f_vid = X_test[:, 4]
    syn = np.where(
        ((f_pace >= 0.50) & (f_quiz >= 0.60)) | ((f_quiz >= 0.70) & (f_vid >= 0.50)),
        0.12,
        np.where((f_pace >= 0.65) & (f_inact >= 0.50) & (f_vid >= 0.50), 0.08, 0.0),
    )
    v1_prob = np.clip(0.35 * f_pace + 0.25 * f_inact + 0.25 * f_quiz + 0.15 * f_vid + syn, 0.02, 1.0)

    # 3. Đối chứng Logistic Regression & Random Forest
    lr_clf = LogisticRegression(max_iter=500, random_state=42)
    lr_clf.fit(X_train, y_train)
    lr_prob = lr_clf.predict_proba(X_test)[:, 1]

    rf_clf = RandomForestClassifier(n_estimators=200, max_depth=8, min_samples_leaf=40, random_state=42, n_jobs=2)
    rf_clf.fit(X_train, y_train)
    rf_prob = rf_clf.predict_proba(X_test)[:, 1]

    # 4. Proposed V2: LightGBM với Monotonic Constraints + Exact TreeSHAP
    lgbm_clf = lgb.LGBMClassifier(
        objective="binary",
        n_estimators=320,
        learning_rate=0.035,
        num_leaves=35,
        max_depth=7,
        min_child_samples=45,
        subsample=0.85,
        subsample_freq=1,
        colsample_bytree=0.95,
        reg_alpha=0.5,
        reg_lambda=1.5,
        monotone_constraints=MONOTONE_CONSTRAINTS,
        random_state=42,
        verbose=-1,
    )
    lgbm_clf.fit(X_train, y_train)
    v2_prob = lgbm_clf.predict_proba(X_test)[:, 1]

    # Tính Exact TreeSHAP toàn cục trực tiếp bằng engine C++ gốc của LightGBM (`pred_contrib=True`, Lundberg et al.)
    # Trả về ma trận `(N, d + 1)` trong đó `d` cột đầu là giá trị Shapley chính xác `phi_i` (log-odds) và cột cuối là `base_value`.
    native_contrib_all = lgbm_clf.booster_.predict(X_test, pred_contrib=True)
    shap_arr = np.asarray(native_contrib_all[:, :-1], dtype=np.float64)
    base_val = float(native_contrib_all[0, -1])
    raw_margins = lgbm_clf.booster_.predict(X_test[:32], raw_score=True)
    max_shap_diff = float(np.max(np.abs(np.sum(native_contrib_all[:32], axis=1) - raw_margins)))
    mean_abs_shap = {
        fname: round(float(np.mean(np.abs(shap_arr[:, idx]))), 4)
        for idx, fname in enumerate(FEATURE_NAMES)
    }
    print(f"[TreeSHAP] Kiểm chứng bảo toàn tổng Shapley (Additivity Error): {max_shap_diff:.2e} (base={base_val:.4f})")

    # Phân rã hiệu năng của V2 theo từng mốc thời gian cảnh báo sớm (25%, 50%, 75%)
    by_cutoff: Dict[str, Any] = {}
    for ratio in (0.25, 0.50, 0.75):
        mask = np.isclose(test_df["cutoff_ratio"].to_numpy(), ratio)
        by_cutoff[f"cutoff_{int(ratio * 100)}pct"] = {
            "sampleCount": int(np.sum(mask)),
            "v0": _eval_probs(y_test[mask], v0_prob[mask], threshold=0.35),
            "v1": _eval_probs(y_test[mask], v1_prob[mask], threshold=0.35),
            "v2_lgbm": _eval_probs(y_test[mask], v2_prob[mask], threshold=0.45),
        }

    # Lưu trọng số LightGBM native text + metadata
    ANALYTICS_MODEL_DIR.mkdir(parents=True, exist_ok=True)
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    model_path = ANALYTICS_MODEL_DIR / "dropout_lgbm_v2.txt"
    meta_path = ANALYTICS_MODEL_DIR / "dropout_lgbm_meta.json"
    lgbm_clf.booster_.save_model(str(model_path))

    benchmark_summary = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "dataset": "OULAD (Open University Learning Analytics Dataset — UCI ID 349)",
        "rawEnrollments": 32593,
        "validTemporalSnapshots": int(len(df)),
        "uniqueStudentsTotal": int(df["id_student"].nunique()),
        "trainSnapshots": int(len(train_df)),
        "testSnapshots": int(len(test_df)),
        "uniqueTestStudents": int(test_df["id_student"].nunique()),
        "positiveRate": round(float(df["target_dropout"].mean()), 4),
        "featureNames": FEATURE_NAMES,
        "monotoneConstraints": MONOTONE_CONSTRAINTS,
        "thresholds": {"mediumRisk": 0.38, "highRisk": 0.65},
        "overallTestMetrics": {
            "v0_naive_inactivity": _eval_probs(y_test, v0_prob, threshold=0.35),
            "v1_domain_heuristic": _eval_probs(y_test, v1_prob, threshold=0.35),
            "logistic_regression": _eval_probs(y_test, lr_prob, threshold=0.45),
            "random_forest": _eval_probs(y_test, rf_prob, threshold=0.45),
            "v2_lightgbm_treeshap": _eval_probs(y_test, v2_prob, threshold=0.45),
        },
        "temporalCutoffBreakdown": by_cutoff,
        "globalTreeShapImportance": dict(
            sorted(mean_abs_shap.items(), key=lambda kv: kv[1], reverse=True)
        ),
        "nativeTreeShapMaxDiff": max_shap_diff,
    }
    meta_path.write_text(json.dumps(benchmark_summary, indent=2, ensure_ascii=False), encoding="utf-8")
    (REPORTS_DIR / "oulad_public_benchmark_v2.json").write_text(
        json.dumps(benchmark_summary, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    print("=== KẾT QUẢ KIỂM CHUẨN TRÊN TẬP TEST ĐỘC LẬP OULAD ===")
    for name, m in benchmark_summary["overallTestMetrics"].items():
        print(f"  {name:24s} -> ROC-AUC={m['rocAuc']:.4f} | F1={m['f1Score']:.4f} | Brier={m['brierScore']:.4f}")
    print("  TreeSHAP Global |phi|:", benchmark_summary["globalTreeShapImportance"])
    print(f"[OK] Đã lưu model tại: {model_path} ({model_path.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
