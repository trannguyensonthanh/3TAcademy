"""Sinh Tập Kiểm chuẩn Mở rộng 90 Hồ sơ Người học Phân tầng × 24 Khóa học CNTT (`scripts/build_recommender_eval_90.py`).

Thiết kế:
- **Chỉ phục vụ Đánh giá (`Evaluation-Only`):** Xuất ra `evals/recommendation/datasets/recommendation_expanded_90_vi.jsonl`,
  giữ nguyên tập 30 hồ sơ gốc `recommendation_golden_vi.jsonl` và không đụng tới 4 khóa học Production trong PostgreSQL.
- Bảo toàn toàn bộ 30 hồ sơ gốc ở đầu file và bổ sung 60 hồ sơ người học thực tế mới trải đều trên 24 khóa học CNTT
  (từ `Level 1` Nền tảng -> `Level 2` Kỹ nghệ Cốt lõi -> `Level 3` Kiến trúc Chuyên sâu & Kịch bản `Cold-Start Behavioral`).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

SERVICE_ROOT = Path(__file__).resolve().parents[1]
DATASETS_DIR = SERVICE_ROOT / "evals" / "recommendation" / "datasets"
BASE_30_PATH = DATASETS_DIR / "recommendation_golden_vi.jsonl"
OUT_90_PATH = DATASETS_DIR / "recommendation_expanded_90_vi.jsonl"

# Hằng số slug của 24 khóa học chuẩn hóa
S_PY_SQL = "lap-trinh-python-sql-thuc-chien-cho-ky-su-du-lieu-ai"
S_AI_RAG = "ky-su-ai-thuc-chien-rag-agents-llmops"
S_BE_DIST = "kien-truc-backend-chuyen-sau-typescript-postgresql-distributed-systems"
S_DE_LAKE = "ky-su-du-lieu-hien-dai-streaming-kafka-pyspark-lakehouse"

S_L1_WEB = "nhap-mon-javascript-typescript-git-nen-tang-web"
S_L1_BI = "nhap-mon-phan-tich-du-lieu-kinh-doanh-sql-powerbi-dashboard"
S_L1_LINUX = "nen-tang-linux-mang-may-tinh-bash-shell-cho-ky-su"

S_L2_FE = "phat-trien-frontend-hien-dai-react-nextjs-tailwind"
S_L2_ML = "hoc-may-du-lieu-bang-lightgbm-xgboost-treeshap"
S_L2_CV = "thi-giac-may-tinh-thuc-chien-opencv-yolo11-arcface-onnx"
S_L2_QA = "kiem-thu-tu-dong-playwright-api-contract-k6"
S_L2_DEVOPS = "ky-su-devops-docker-cicd-github-actions-cloud"
S_L2_GO = "lap-trinh-he-thong-golang-goroutines-grpc-protobuf"
S_L2_SEC = "bao-mat-ung-dung-web-owasp-oauth2-oidc-zero-trust"
S_L2_AE = "analytics-engineering-cohort-dax-nang-cao-bi-governance"

S_L3_K8S = "kien-truc-cloud-native-kubernetes-terraform-argocd-observability"
S_L3_MLOPS = "mlops-production-feature-store-onnx-serving-drift-monitoring"
S_L3_DEVSEC = "chuyen-gia-devsecops-pentest-waf-soc-security-automation"
S_L3_FE_ARCH = "kien-truc-frontend-quy-mo-lon-design-system-core-web-vitals"
S_L3_AGENT = "kien-truc-multi-agent-langgraph-tool-routing-ai-guardrails"
S_L3_CV_MOT = "computer-vision-nang-cao-multi-object-tracking-video-analytics"
S_L3_FIN_SAGA = "kien-truc-microservices-tai-chinh-saga-outbox-redlock"
S_L3_GO_KAFKA = "he-thong-phan-tan-golang-kafka-high-throughput-microservices"
S_L3_QA_CHAOS = "kien-truc-qa-platform-chaos-engineering-distributed-k6"


def build_extra_60_cases() -> List[Dict[str, Any]]:
    cases: List[Dict[str, Any]] = []

    # =========================================================================
    # NHÓM 1: BEGINNER_CAREER_SWITCH (+10 ca -> tổng 18 ca người mới / trái ngành)
    # Kiểm tra khắt khe khả năng KHÔNG gợi ý vượt cấp (Prerequisite Violation = 0%)
    # =========================================================================
    beginners = [
        (
            "REC-BEG-09",
            "Đặng Thu Hà",
            "Em học Thiết kế Đồ họa trái ngành chưa biết lập trình Web, muốn học bài bản JavaScript, TypeScript và Git để sau này làm giao diện React",
            "Người mới bắt đầu từ con số 0 chưa từng viết code",
            S_L1_WEB,
            {S_L1_WEB: 3, S_L2_FE: 1},
        ),
        (
            "REC-BEG-10",
            "Nguyễn Minh Khang",
            "Sinh viên năm nhất chưa có nền tảng code, rất mê nhận diện khuôn mặt ArcFace và YOLO11 Computer Vision nhưng cần học gốc Python trước",
            "Mới bắt đầu tìm hiểu lập trình",
            S_PY_SQL,
            {S_PY_SQL: 3, S_L2_CV: 1},
        ),
        (
            "REC-BEG-11",
            "Lê Phương Linh",
            "Mình làm Nhân sự chuyển ngành BA/BI chưa biết lập trình, muốn học truy vấn SQL báo cáo cơ bản và vẽ biểu đồ Power BI Dashboard",
            "Trái ngành hoàn toàn mới bắt đầu",
            S_L1_BI,
            {S_L1_BI: 3, S_L2_AE: 1},
        ),
        (
            "REC-BEG-12",
            "Phan Quốc Bảo",
            "Em trái ngành Điện tử chưa từng lập trình hệ thống, muốn học quản trị dòng lệnh Linux, mạng TCP/IP DNS và viết Bash Shell từ đầu",
            "Người mới nhập môn hạ tầng máy chủ",
            S_L1_LINUX,
            {S_L1_LINUX: 3, S_L2_DEVOPS: 1},
        ),
        (
            "REC-BEG-13",
            "Trần Gia Huy",
            "Chưa biết code nhưng thấy nghề Học máy dự báo dữ liệu bảng LightGBM và TreeSHAP rất hay, cần khóa nền tảng Python và SQL đầu tiên",
            "Sinh viên Ngoại thương trái ngành mới bắt đầu",
            S_PY_SQL,
            {S_PY_SQL: 3, S_L2_ML: 1},
        ),
        (
            "REC-BEG-14",
            "Vũ Ngọc Ánh",
            "Mình mất gốc lập trình muốn bắt đầu học JavaScript ES2024, kiểu tĩnh TypeScript và quản lý nhánh Git Pull Request cho người mới",
            "Chưa có nền tảng lập trình Web",
            S_L1_WEB,
            {S_L1_WEB: 3, S_L2_QA: 1},
        ),
        (
            "REC-BEG-15",
            "Hoàng Đức Mạnh",
            "Người mới chưa biết lập trình muốn theo hướng Kỹ sư Cloud Kubernetes sau này, hiện cần học nền tảng hệ điều hành Linux CLI và giao thức mạng HTTP/SSH",
            "Mới bắt đầu từ con số 0",
            S_L1_LINUX,
            {S_L1_LINUX: 3, S_L3_K8S: 1},
        ),
        (
            "REC-BEG-16",
            "Bùi Thanh Tâm",
            "Nhân viên vận hành sàn TMĐT trái ngành chưa biết code, muốn học làm sạch dữ liệu kinh doanh KPI, SQL JOIN GROUP BY và Power BI Dashboard",
            "Người mới nhập môn phân tích kinh doanh",
            S_L1_BI,
            {S_L1_BI: 3},
        ),
        (
            "REC-BEG-17",
            "Đỗ Tuấn Anh",
            "Em là sinh viên năm nhất chưa biết lập trình, muốn học Python 3.12 OOP, pytest và thiết kế cơ sở dữ liệu PostgreSQL chuẩn hóa",
            "Mới bắt đầu học CNTT",
            S_PY_SQL,
            {S_PY_SQL: 3},
        ),
        (
            "REC-BEG-18",
            "Ngô Khánh Linh",
            "Trái ngành Ngôn ngữ Anh chưa biết lập trình Web, muốn học nền tảng JavaScript bất đồng bộ Promise, TypeScript cơ bản và Git để chuyển sang QA Automation",
            "Người mới bắt đầu hoàn toàn",
            S_L1_WEB,
            {S_L1_WEB: 3, S_L2_QA: 1},
        ),
    ]
    for cid, name, goal, bio, prim, grades in beginners:
        cases.append(
            {
                "caseId": cid,
                "personaGroup": "BEGINNER_CAREER_SWITCH",
                "isBeginnerCase": True,
                "learner": {
                    "fullName": name,
                    "careerGoal": goal,
                    "bio": bio,
                    "cvSkills": [],
                    "completedCourseIds": [],
                    "interactions": [],
                },
                "primarySlug": prim,
                "gradedRelevance": grades,
            }
        )

    # =========================================================================
    # NHÓM 2: AI_ENGINEERING_ADVANCE (+12 ca: Tabular ML, CV YOLO/ONNX, MLOps, Multi-Agent)
    # =========================================================================
    ai_ml_cv = [
        ("REC-AI-07", "Phạm Quang Minh", "Huấn luyện mô hình dự báo rủi ro rời bỏ trên dữ liệu bảng bằng LightGBM, XGBoost, chống rò rỉ thời gian và giải thích Exact TreeSHAP", "Data Scientist Junior đã vững Python và SQL", ["Python", "PostgreSQL", "Pandas"], [4], {}, S_L2_ML, {S_L2_ML: 3, S_L3_MLOPS: 1}),
        ("REC-AI-08", "Trần Hải Đăng", "Xây dựng hệ thống Thị giác Máy tính phát hiện vật thể YOLO11, đối sánh khuôn mặt ArcFace 512 chiều và lượng tử hóa INT8 trên ONNX Runtime", "Lập trình viên Python 1.5 năm kinh nghiệm", ["Python 3", "NumPy", "FastAPI"], [4], {"PYTHON": 86}, S_L2_CV, {S_L2_CV: 3, S_L3_CV_MOT: 1}),
        ("REC-AI-09", "Lê Hoàng Yến", "Đưa mô hình Học máy lên Production với MLflow Registry, đồng bộ Online/Offline Feature Store và giám sát cảnh báo Data Drift", "ML Engineer đã nắm chắc LightGBM và XGBoost", ["Python", "LightGBM", "Scikit-learn", "FastAPI"], [4, 105], {"PYTHON": 88, "ML_TABULAR": 84}, S_L3_MLOPS, {S_L3_MLOPS: 3}),
        ("REC-AI-10", "Nguyễn Đức Thịnh", "Thiết kế kiến trúc Multi-Agent tự chủ điều phối bằng đồ thị trạng thái LangGraph, kiểm soát bảo mật gọi công cụ và chống Indirect Prompt Injection", "AI Engineer đã hoàn thành khóa Hybrid RAG & pgvector", ["Python", "asyncio", "pgvector", "Hybrid RAG"], [4, 1], {"PYTHON": 90, "RAG": 88}, S_L3_AGENT, {S_L3_AGENT: 3}),
        ("REC-AI-11", "Võ Minh Triết", "Phát triển pipeline phân tích luồng video đa luồng: theo vết đa đối tượng ByteTrack, chống giả mạo khuôn mặt Face Anti-Spoofing và phân đoạn cảnh", "Kỹ sư Computer Vision đã làm chủ OpenCV, YOLO11 và ONNX", ["Python", "OpenCV", "YOLO11", "ONNX"], [4, 106], {"PYTHON": 85, "COMPUTER_VISION": 86}, S_L3_CV_MOT, {S_L3_CV_MOT: 3}),
        ("REC-AI-12", "Đinh Thảo Nguyên", "Làm chủ Feature Engineering trên dữ liệu bảng lớn, tối ưu siêu tham số Optuna cho LightGBM/XGBoost và hiệu chuẩn xác suất Brier Score", "Chuyên viên phân tích dữ liệu biết Python và SQL nâng cao", ["Python", "SQL", "PostgreSQL"], [4], {"PYTHON": 80, "SQL": 85}, S_L2_ML, {S_L2_ML: 3}),
        ("REC-AI-13", "Bùi Quốc Huy", "Triển khai nhận diện khuôn mặt ArcFace, ước lượng góc nhìn 3D MediaPipe và xử lý ảnh OpenCV độ trễ thấp trên ONNX", "Backend Python muốn chuyển sang Computer Vision thực chiến", ["Python", "Docker", "SQL"], [4], {"PYTHON": 82}, S_L2_CV, {S_L2_CV: 3}),
        ("REC-AI-14", "Hoàng Thanh Trúc", "Vận hành hệ thống MLOps chịu tải cao: Canary Rollout cho dịch vụ suy luận ONNX, chống lệch đặc trưng Training-Serving và tự động huấn luyện lại", "Data Scientist 2 năm kinh nghiệm mô hình hóa Tabular ML", ["Python", "XGBoost", "LightGBM", "SQL"], [4, 105], {"PYTHON": 87, "ML_TABULAR": 82}, S_L3_MLOPS, {S_L3_MLOPS: 3}),
        ("REC-AI-15", "Lý Gia Kiệt", "Phối hợp đa tác tử Supervisor-Worker trên LangGraph, kiểm soát ngân sách độ trễ token và xây dựng khung đánh giá thống kê cho AI Agent", "Kỹ sư AI đã triển khai thành thạo Hybrid RAG BM25 RRF", ["Python", "Hybrid RAG", "pgvector", "FastAPI"], [4, 1], {"PYTHON": 89, "RAG": 85}, S_L3_AGENT, {S_L3_AGENT: 3}),
        ("REC-AI-16", "Phan Mỹ Dung", "Xây dựng hệ thống giám sát video RTSP thời gian thực kết hợp Multi-Object Tracking Kalman Filter và chống tấn công Liveness Anti-Spoofing", "CV Engineer đã hoàn thành khóa OpenCV & YOLO11 ONNX", ["Python", "OpenCV", "ONNX", "YOLO"], [4, 106], {"PYTHON": 84, "COMPUTER_VISION": 83}, S_L3_CV_MOT, {S_L3_CV_MOT: 3}),
        ("REC-AI-17", "Trương Minh Nhật", "Ứng dụng Gradient Boosted Decision Trees (LightGBM) và giải thích nhân quả cục bộ TreeSHAP cho bài toán chấm điểm tín dụng và cảnh báo sớm", "Kỹ sư dữ liệu vững Python 3 và truy vấn PostgreSQL", ["Python 3", "PostgreSQL", "pytest"], [4], {"PYTHON": 83, "SQL": 81}, S_L2_ML, {S_L2_ML: 3}),
        ("REC-AI-18", "Đặng Bảo Châu", "Xây dựng cổng LLM Gateway bất đồng bộ, chỉ mục HNSW trên pgvector và tìm kiếm lai BM25 + Reciprocal Rank Fusion cho tài liệu tiếng Việt", "Kỹ sư phần mềm nắm chắc Python asyncio và PostgreSQL", ["Python", "asyncio", "PostgreSQL"], [4], {"PYTHON": 86, "SQL": 82}, S_AI_RAG, {S_AI_RAG: 3, S_L3_AGENT: 1}),
    ]
    for cid, name, goal, bio, skills, comp, mastery, prim, grades in ai_ml_cv:
        cases.append(
            {
                "caseId": cid,
                "personaGroup": "AI_ENGINEERING_ADVANCE",
                "isBeginnerCase": False,
                "learner": {
                    "fullName": name,
                    "careerGoal": goal,
                    "bio": bio,
                    "cvSkills": skills,
                    "skillMasteryByCode": mastery,
                    "completedCourseIds": comp,
                    "interactions": [],
                },
                "primarySlug": prim,
                "gradedRelevance": grades,
            }
        )

    # =========================================================================
    # NHÓM 3: BACKEND_SYSTEMS (+14 ca: Golang gRPC, DevOps CI/CD, K8s Terraform, OWASP Security, DevSecOps, FinTech Saga)
    # =========================================================================
    be_cloud_sec = [
        ("REC-BE-07", "Nguyễn Trọng Nghĩa", "Chuyển sang lập trình dịch vụ độ trễ cực thấp bằng Golang, làm chủ Goroutines, Channels, giao thức nhị phân gRPC Protobuf và pgx Pool", "Backend Developer 1.5 năm kinh nghiệm REST API và PostgreSQL", ["TypeScript", "REST API", "PostgreSQL", "Git"], [4], {"SQL": 84, "WEB_BASICS": 80}, S_L2_GO, {S_L2_GO: 3, S_L3_GO_KAFKA: 1}),
        ("REC-BE-08", "Trần Quốc Tuấn", "Chuẩn hóa quy trình đóng gói Multi-stage Docker, xây dựng đường ống CI/CD GitHub Actions tự động và triển khai Zero-Downtime trên AWS Cloud", "Lập trình viên Web đã quen dòng lệnh Linux và Git", ["Linux", "Git", "JavaScript", "REST API"], [103], {"WEB_BASICS": 80}, S_L2_DEVOPS, {S_L2_DEVOPS: 3, S_L3_K8S: 1}),
        ("REC-BE-09", "Lê Minh Tâm", "Phòng thủ lỗ hổng OWASP Top 10 (XSS, CSRF, SSRF, IDOR), triển khai xác thực OAuth 2.1 / OpenID Connect (OIDC) và mật mã Argon2 AES-GCM", "Fullstack Developer nắm vững HTTP, REST API và SQL", ["TypeScript", "REST API", "PostgreSQL", "Node.js"], [101], {"WEB_BASICS": 82, "SQL": 78}, S_L2_SEC, {S_L2_SEC: 3, S_L3_DEVSEC: 1}),
        ("REC-BE-10", "Phạm Hoàng Long", "Điều phối cụm Kubernetes đa vùng, viết mã hạ tầng Terraform IaC, triển khai GitOps với ArgoCD và giám sát Prometheus Grafana", "DevOps Engineer đã làm chủ Docker Production và CI/CD GitHub Actions", ["Docker", "GitHub Actions", "AWS", "Linux"], [103, 108], {"DEVOPS_CLOUD": 85}, S_L3_K8S, {S_L3_K8S: 3}),
        ("REC-BE-11", "Vũ Thanh Sơn", "Thiết kế hệ thống thanh toán số chịu tải đỉnh: Sổ cái kế toán kép bất biến, điều phối giao dịch phân tán Saga, Transactional Outbox và Redlock", "Senior Backend Engineer đã hoàn thành khóa Kiến trúc Backend Chuyên sâu", ["TypeScript", "PostgreSQL", "Redis", "Clean Architecture"], [2], {"SQL": 90, "BACKEND_ARCH": 86}, S_L3_FIN_SAGA, {S_L3_FIN_SAGA: 3}),
        ("REC-BE-12", "Đỗ Hải Nam", "Xây dựng cụm Microservices Golang xử lý hàng trăm nghìn sự kiện/giây qua Apache Kafka, tối ưu Zero-Allocation, Backpressure và Flamegraph", "Kỹ sư hệ thống đã thành thạo Golang Goroutines và gRPC Protobuf", ["Golang", "gRPC", "PostgreSQL", "Docker"], [109], {"GOLANG_SYS": 87, "SQL": 82}, S_L3_GO_KAFKA, {S_L3_GO_KAFKA: 3}),
        ("REC-BE-13", "Hoàng Bích Phương", "Chuyên sâu DevSecOps: nhúng quét bảo mật SAST/DAST/SBOM vào CI/CD, kiểm thử xâm nhập PenTest hạ tầng Cloud, tinh chỉnh WAF và tự động hóa SOC", "Kỹ sư An toàn thông tin đã nắm vững OWASP OAuth2 và Docker CI/CD", ["OWASP", "OAuth2", "Docker", "GitHub Actions"], [108, 110], {"CYBERSEC": 84, "DEVOPS_CLOUD": 82}, S_L3_DEVSEC, {S_L3_DEVSEC: 3}),
        ("REC-BE-14", "Ngô Gia Huy", "Viết dịch vụ nội bộ hiệu năng cao bằng ngôn ngữ Golang, quản lý Worker Pool với Context, tối ưu bộ nhớ và profiling pprof", "Kỹ sư Backend biết vững SQL và thiết kế RESTful API", ["PostgreSQL", "RESTful API", "Git", "Docker"], [], {"SQL": 80, "WEB_BASICS": 78}, S_L2_GO, {S_L2_GO: 3}),
        ("REC-BE-15", "Mai Tuấn Đạt", "Thiết lập Nginx Reverse Proxy TLS, bảo mật Container Docker đa tầng và tự động hóa kiểm thử/triển khai ứng dụng lên đám mây với GitHub Actions", "SysAdmin đã nắm vững Linux, Bash Shell và mạng TCP/IP", ["Linux", "Git", "Docker"], [103], {"WEB_BASICS": 76}, S_L2_DEVOPS, {S_L2_DEVOPS: 3}),
        ("REC-BE-16", "Lương Khánh Duy", "Thiết kế cơ chế phân quyền RBAC/ABAC chặt chẽ, ký xác thực HMAC-SHA256, Passkeys OIDC và kiến trúc bảo mật Zero Trust cho ứng dụng Web", "Backend Developer 2 năm kinh nghiệm Node.js và PostgreSQL", ["Node.js", "TypeScript", "PostgreSQL"], [101], {"WEB_BASICS": 84, "SQL": 80}, S_L2_SEC, {S_L2_SEC: 3}),
        ("REC-BE-17", "Trịnh Quốc Cường", "Quản trị hạ tầng Cloud-Native chuẩn doanh nghiệp với Helm Charts, HPA Autoscaling trên Kubernetes, Terraform module hóa và quản lý bí mật Vault", "Kỹ sư hạ tầng đã hoàn thành khóa Docker & CI/CD Cloud", ["Docker", "CI/CD", "AWS", "Linux"], [108], {"DEVOPS_CLOUD": 84}, S_L3_K8S, {S_L3_K8S: 3}),
        ("REC-BE-18", "Đinh Minh Hoàng", "Giải quyết bài toán đối soát giao dịch tài chính tự động, chống mất sự kiện bằng Outbox Pattern, Idempotent Consumer và Bulkhead", "Backend Tech Lead đã nắm vững PostgreSQL ACID và Redis Caching", ["PostgreSQL", "Redis", "Clean Architecture", "TypeScript"], [2], {"SQL": 88, "BACKEND_ARCH": 85}, S_L3_FIN_SAGA, {S_L3_FIN_SAGA: 3}),
        ("REC-BE-19", "Kiều Anh Tuấn", "Kiến trúc gRPC Service Mesh trên Golang kết hợp Kafka Consumer Groups, Lock-Free Ring Buffer cho nền tảng dữ liệu thời gian thực", "Golang Engineer 2 năm kinh nghiệm Goroutines và PostgreSQL", ["Golang", "Protobuf", "PostgreSQL"], [109], {"GOLANG_SYS": 86, "SQL": 83}, S_L3_GO_KAFKA, {S_L3_GO_KAFKA: 3}),
        ("REC-BE-20", "Tạ Minh Thư", "Thực hành PenTest API & Container, phòng chống DDoS trên tường lửa WAF và xây dựng kịch bản phản ứng sự cố SIEM/SOC tự động", "Chuyên viên bảo mật ứng dụng đã học xong OWASP & DevOps CI/CD", ["OWASP", "Zero Trust", "Docker", "CI/CD"], [108, 110], {"CYBERSEC": 86, "DEVOPS_CLOUD": 80}, S_L3_DEVSEC, {S_L3_DEVSEC: 3}),
    ]
    for cid, name, goal, bio, skills, comp, mastery, prim, grades in be_cloud_sec:
        cases.append(
            {
                "caseId": cid,
                "personaGroup": "BACKEND_SYSTEMS",
                "isBeginnerCase": False,
                "learner": {
                    "fullName": name,
                    "careerGoal": goal,
                    "bio": bio,
                    "cvSkills": skills,
                    "skillMasteryByCode": mastery,
                    "completedCourseIds": comp,
                    "interactions": [],
                },
                "primarySlug": prim,
                "gradedRelevance": grades,
            }
        )

    # =========================================================================
    # NHÓM 4: DATA_ENGINEERING (+12 ca: Analytics Engineering DAX/Cohort, Frontend React/Arch, QA Playwright/Chaos)
    # =========================================================================
    data_fe_qa = [
        ("REC-DE-06", "Phan Thanh Thảo", "Nâng cấp kỹ năng phân tích giữ chân người dùng Cohort/Funnel, thiết kế kiểm định thống kê A/B Testing và tối ưu công thức DAX phức tạp", "BI Analyst đã làm chủ truy vấn SQL và Power BI cơ bản", ["SQL", "PowerBI", "PostgreSQL"], [102], {"SQL": 84}, S_L2_AE, {S_L2_AE: 3, S_DE_LAKE: 1}),
        ("REC-DE-07", "Nguyễn Hoàng Phúc", "Chuẩn hóa Semantic Metric Layer doanh nghiệp, quản trị Data Governance cho hệ thống BI và tránh sai số p-hacking trong thực nghiệm sản phẩm", "Data Analyst 1.5 năm kinh nghiệm SQL Window Functions", ["SQL", "Window Function", "CTE"], [4], {"SQL": 86}, S_L2_AE, {S_L2_AE: 3}),
        ("REC-FE-01", "Lê Ngọc Hân", "Xây dựng ứng dụng Web hiện đại với React 19 Server Components, Next.js App Router, quản lý state Zustand và hệ thống giao diện Tailwind CSS", "Fresher Web Developer đã nắm vững JavaScript ES2024, TypeScript và Git", ["JavaScript", "TypeScript", "Git"], [101], {"WEB_BASICS": 84}, S_L2_FE, {S_L2_FE: 3, S_L3_FE_ARCH: 1}),
        ("REC-FE-02", "Trần Minh Khôi", "Làm chủ SSR/ISR Streaming UI trên Next.js, Server Actions và tiêu chuẩn Web Accessibility ARIA cho sản phẩm SaaS", "Lập trình viên Web có nền tảng TypeScript và REST API vững", ["TypeScript", "JavaScript", "REST API"], [101], {"WEB_BASICS": 82}, S_L2_FE, {S_L2_FE: 3}),
        ("REC-FE-03", "Vũ Quốc Bảo", "Thiết kế kiến trúc Frontend Monorepo Turborepo, xây dựng Design System đa dự án, tối ưu sâu Core Web Vitals (LCP, INP) và xử lý luồng WebRTC/SSE", "Senior Frontend Developer đã làm chủ React, Next.js và Tailwind", ["React", "Next.js", "TypeScript", "Tailwind", "Zustand"], [101, 104], {"WEB_BASICS": 90, "FRONTEND_UI": 88}, S_L3_FE_ARCH, {S_L3_FE_ARCH: 3}),
        ("REC-FE-04", "Đặng Mai Chi", "Chẩn đoán rò rỉ bộ nhớ trình duyệt bằng Heap Snapshot, chia nhỏ Bundle Splitting và thiết lập chính sách bảo mật CSP cho ứng dụng React quy mô lớn", "Frontend Engineer 2 năm kinh nghiệm React & Next.js", ["React", "Next.js", "TypeScript"], [104], {"FRONTEND_UI": 85}, S_L3_FE_ARCH, {S_L3_FE_ARCH: 3}),
        ("REC-QA-01", "Hoàng Minh Tâm", "Chuyển từ Manual Tester sang Kỹ sư Kiểm thử Tự động: xây dựng khung Playwright End-to-End bằng TypeScript, kiểm thử hợp đồng API và chịu tải Grafana k6", "QA Tester đã học vững TypeScript, Git và giao thức REST API", ["TypeScript", "REST API", "Git"], [101], {"WEB_BASICS": 80}, S_L2_QA, {S_L2_QA: 3, S_L3_QA_CHAOS: 1}),
        ("REC-QA-02", "Bùi Thảo Vy", "Thiết kế kiến trúc Page Object Model trên Playwright đa trình duyệt và viết kịch bản Stress Test đo ngưỡng chịu tải API bằng k6", "Junior Developer biết JavaScript/TypeScript muốn chuyên sâu QA Automation", ["JavaScript", "TypeScript", "Node.js"], [101], {"WEB_BASICS": 81}, S_L2_QA, {S_L2_QA: 3}),
        ("REC-QA-03", "Ngô Quang Vinh", "Xây dựng nền tảng QA quy mô lớn: chạy phân tán Playwright Sharding trên Cloud, tiêm lỗi Chaos Engineering kiểm chứng khả năng tự phục hồi và k6 Operator", "Lead QA Automation đã triển khai thành thạo Playwright và k6", ["Playwright", "k6", "TypeScript", "Automation Test"], [101, 107], {"WEB_BASICS": 85, "QA_AUTOMATION": 88}, S_L3_QA_CHAOS, {S_L3_QA_CHAOS: 3}),
        ("REC-QA-04", "Lý Thanh Hà", "Thiết lập cổng chất lượng Quality Gates tự động chặn lỗi SLA trên CI, giám sát Synthetic Production và diễn tập Chaos ngắt kết nối CSDL", "Senior Automation QA nắm vững Playwright E2E và kiểm thử hiệu năng k6", ["Playwright", "k6", "REST API"], [107], {"QA_AUTOMATION": 85}, S_L3_QA_CHAOS, {S_L3_QA_CHAOS: 3}),
        ("REC-DE-08", "Phùng Gia Bảo", "Thiết kế kiến trúc Data Lakehouse Medallion, tối ưu phân vùng Apache Parquet trên PySpark và xử lý luồng sự kiện Kafka Structured Streaming", "Data Analyst đã hoàn thành khóa Python & SQL và Analytics Engineering", ["Python", "SQL", "PostgreSQL"], [4, 111], {"PYTHON": 84, "SQL": 90}, S_DE_LAKE, {S_DE_LAKE: 3}),
        ("REC-FE-05", "Trương Bảo Trâm", "Phát triển giao diện Dashboard tương tác mượt với React 19 Hooks, quản lý trạng thái phức tạp bằng Zustand và tối ưu Tailwind CSS", "Web Developer nắm chắc nền tảng JavaScript, TypeScript và Git", ["TypeScript", "JavaScript", "Git"], [101], {"WEB_BASICS": 83}, S_L2_FE, {S_L2_FE: 3}),
    ]
    for cid, name, goal, bio, skills, comp, mastery, prim, grades in data_fe_qa:
        grp = (
            "DATA_ENGINEERING"
            if cid.startswith("REC-DE")
            else ("FRONTEND_AND_QA_ENGINEERING")
        )
        cases.append(
            {
                "caseId": cid,
                "personaGroup": grp,
                "isBeginnerCase": False,
                "learner": {
                    "fullName": name,
                    "careerGoal": goal,
                    "bio": bio,
                    "cvSkills": skills,
                    "skillMasteryByCode": mastery,
                    "completedCourseIds": comp,
                    "interactions": [],
                },
                "primarySlug": prim,
                "gradedRelevance": grades,
            }
        )

    # =========================================================================
    # NHÓM 5: COLD_START_BEHAVIORAL (+12 ca -> tổng 17 ca Cold-Start hành vi tức thời)
    # Hồ sơ careerGoal để trống, kiểm chứng khả năng thích ứng từ Search / Course View / Advisor Inquiry
    # =========================================================================
    cold_starts = [
        (
            "REC-CS-06",
            False,
            "Biết lập trình Python cơ bản",
            ["Python"],
            [],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "YOLO11 OpenCV nhận diện khuôn mặt ArcFace ONNX", "weight": 1.5, "ageHours": 1.5},
                {"interactionType": "COURSE_VIEW", "courseId": 106, "weight": 1.3, "ageHours": 0.5},
            ],
            S_L2_CV,
            {S_L2_CV: 3, S_L3_CV_MOT: 1},
        ),
        (
            "REC-CS-07",
            False,
            "Đã học JavaScript và TypeScript",
            ["JavaScript", "TypeScript"],
            [101],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "React 19 Next.js App Router Tailwind Zustand", "weight": 1.5, "ageHours": 2.0},
                {"interactionType": "COURSE_VIEW", "courseId": 104, "weight": 1.2, "ageHours": 1.0},
            ],
            S_L2_FE,
            {S_L2_FE: 3},
        ),
        (
            "REC-CS-08",
            False,
            "Biết Python và truy vấn SQL",
            ["Python", "SQL"],
            [4],
            [
                {"interactionType": "ADVISOR_INQUIRY", "queryText": "Tư vấn khóa học dự báo dữ liệu bảng LightGBM XGBoost và giải thích mô hình TreeSHAP", "weight": 1.6, "ageHours": 1.0},
            ],
            S_L2_ML,
            {S_L2_ML: 3},
        ),
        (
            "REC-CS-09",
            False,
            "Lập trình viên Web biết Linux và Git",
            ["Linux", "Git", "Docker"],
            [103],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "Docker đa tầng CI/CD GitHub Actions triển khai AWS Cloud", "weight": 1.5, "ageHours": 3.0},
                {"interactionType": "COURSE_VIEW", "courseId": 108, "weight": 1.3, "ageHours": 1.0},
            ],
            S_L2_DEVOPS,
            {S_L2_DEVOPS: 3},
        ),
        (
            "REC-CS-10",
            False,
            "Backend Developer biết SQL và REST API",
            ["PostgreSQL", "REST API", "Git"],
            [],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "lập trình Golang Goroutines gRPC Protobuf hiệu năng cao", "weight": 1.5, "ageHours": 2.0},
                {"interactionType": "COURSE_VIEW", "courseId": 109, "weight": 1.3, "ageHours": 0.5},
            ],
            S_L2_GO,
            {S_L2_GO: 3},
        ),
        (
            "REC-CS-11",
            False,
            "Web Developer biết TypeScript và SQL",
            ["TypeScript", "PostgreSQL"],
            [101],
            [
                {"interactionType": "ADVISOR_INQUIRY", "queryText": "Khóa nào dạy phòng chống lỗ hổng OWASP Top 10, OAuth2 OIDC và bảo mật Zero Trust?", "weight": 1.6, "ageHours": 2.5},
            ],
            S_L2_SEC,
            {S_L2_SEC: 3},
        ),
        (
            "REC-CS-12",
            False,
            "QA biết TypeScript và REST API",
            ["TypeScript", "REST API"],
            [101],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "kiểm thử tự động Playwright End-to-End và chịu tải Grafana k6", "weight": 1.5, "ageHours": 1.0},
                {"interactionType": "COURSE_VIEW", "courseId": 107, "weight": 1.3, "ageHours": 0.5},
            ],
            S_L2_QA,
            {S_L2_QA: 3},
        ),
        (
            "REC-CS-13",
            False,
            "DevOps đã làm Docker và CI/CD",
            ["Docker", "GitHub Actions", "AWS"],
            [108],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "Kubernetes Production Terraform IaC ArgoCD Prometheus Grafana", "weight": 1.6, "ageHours": 1.0},
                {"interactionType": "COURSE_VIEW", "courseId": 112, "weight": 1.3, "ageHours": 0.4},
            ],
            S_L3_K8S,
            {S_L3_K8S: 3},
        ),
        (
            "REC-CS-14",
            True,
            "",
            [],
            [],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "nhập môn phân tích dữ liệu kinh doanh SQL và vẽ Power BI Dashboard cho người mới", "weight": 1.5, "ageHours": 1.0},
                {"interactionType": "COURSE_VIEW", "courseId": 102, "weight": 1.3, "ageHours": 0.5},
            ],
            S_L1_BI,
            {S_L1_BI: 3},
        ),
        (
            "REC-CS-15",
            True,
            "",
            [],
            [],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "học nhập môn JavaScript TypeScript và Git từ đầu cho người mới lập trình web", "weight": 1.5, "ageHours": 1.2},
                {"interactionType": "COURSE_VIEW", "courseId": 101, "weight": 1.3, "ageHours": 0.5},
            ],
            S_L1_WEB,
            {S_L1_WEB: 3},
        ),
        (
            "REC-CS-16",
            True,
            "",
            [],
            [],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "nhập môn dòng lệnh Linux mạng máy tính TCP/IP và Bash Shell cơ bản", "weight": 1.5, "ageHours": 1.0},
                {"interactionType": "COURSE_VIEW", "courseId": 103, "weight": 1.3, "ageHours": 0.4},
            ],
            S_L1_LINUX,
            {S_L1_LINUX: 3},
        ),
        (
            "REC-CS-17",
            False,
            "Chuyên viên BI đã biết SQL và Power BI",
            ["SQL", "PowerBI"],
            [102],
            [
                {"interactionType": "SEARCH_QUERY", "queryText": "phân tích giữ chân Cohort A/B Testing và tối ưu DAX nâng cao", "weight": 1.5, "ageHours": 1.5},
                {"interactionType": "COURSE_VIEW", "courseId": 111, "weight": 1.3, "ageHours": 0.5},
            ],
            S_L2_AE,
            {S_L2_AE: 3},
        ),
    ]
    for idx_cs, (cid, is_beg, bio, skills, comp, inters, prim, grades) in enumerate(cold_starts, start=6):
        cases.append(
            {
                "caseId": cid,
                "personaGroup": "COLD_START_BEHAVIORAL",
                "isBeginnerCase": is_beg,
                "learner": {
                    "fullName": f"Khách mới {idx_cs:02d}",
                    "careerGoal": "",
                    "bio": bio,
                    "cvSkills": skills,
                    "completedCourseIds": comp,
                    "interactions": inters,
                },
                "primarySlug": prim,
                "gradedRelevance": grades,
            }
        )

    assert len(cases) == 60, f"Expected 60 extra cases, got {len(cases)}"
    return cases


def main() -> None:
    base_30 = [
        json.loads(ln)
        for ln in BASE_30_PATH.read_text(encoding="utf-8").splitlines()
        if ln.strip()
    ]
    assert len(base_30) == 30, f"Expected 30 base cases, found {len(base_30)}"

    extra_60 = build_extra_60_cases()
    all_90 = base_30 + extra_60
    assert len(all_90) == 90, f"Expected 90 total cases, found {len(all_90)}"

    OUT_90_PATH.write_text(
        "\n".join(json.dumps(row, ensure_ascii=False) for row in all_90) + "\n",
        encoding="utf-8",
    )
    print(f"[OK] Đã tạo tập kiểm chuẩn mở rộng: {len(all_90)} hồ sơ người học -> {OUT_90_PATH}")


if __name__ == "__main__":
    main()
