"""Danh mục 24 Khóa học CNTT Phân tầng phục vụ Đánh giá Thực nghiệm Mở rộng (`evals/recommendation/catalog_24_vi.py`).

Lưu ý Kiến trúc:
- **Chỉ phục vụ Đánh giá (`Evaluation-Only`)**: Không can thiệp `seed.ts` hay 4 khóa học Production trong PostgreSQL.
- Bao gồm nguyên vẹn **4 khóa học chuẩn** (`id = 1..4`) và bổ sung **20 học phần CNTT mô-đun** (`id = 101..120`)
  trải đều trên 3 bậc độ khó (`Level 1` Nền tảng -> `Level 2` Kỹ nghệ Cốt lõi -> `Level 3` Kiến trúc Chuyên sâu)
  với đồ thị kỹ năng tiên quyết (`PREREQUISITE`) và đầu ra (`LEARNING_OUTCOME`) chặt chẽ, giúp loại bỏ hiện tượng
  bão hòa xếp hạng trên tập danh mục nhỏ (xác suất đoán ngẫu nhiên `Top-1` giảm từ `25.0%` xuống `4.17%`).
"""

from __future__ import annotations

from typing import List

from src.rag.embedder import embed_texts_neural_1024
from src.recommendation.engine import CourseCandidate, CourseSkillSpec


def build_raw_20_modular_courses() -> List[CourseCandidate]:
    return [
        # === LEVEL 1: FOUNDATIONAL COURSES (Không yêu cầu PREREQUISITE) ===
        CourseCandidate(
            id=101,
            slug="nhap-mon-javascript-typescript-git-nen-tang-web",
            title="Nhập môn JavaScript, TypeScript & Git cho Lập trình Web Thực chiến",
            categoryName="Lập trình Nền tảng",
            shortDescription="Xây gốc lập trình Web từ con số 0 với JavaScript ES2024, kiểu tĩnh TypeScript, quản lý mã nguồn Git/GitHub và gọi REST API bất đồng bộ.",
            difficultyLevel=1,
            syllabusTopics=[
                "Cú pháp JavaScript ES2024, Biến, Hàm & Cấu trúc Dữ liệu",
                "Lập trình Bất đồng bộ Promise, Event Loop & Fetch REST API",
                "Hệ thống Kiểu tĩnh TypeScript, Interface & Generic Cơ bản",
                "Quản lý Phiên bản Mã nguồn với Git, Branching & Pull Request",
            ],
            skills=[
                CourseSkillSpec(code="WEB_BASICS", name="JavaScript, TypeScript & Git Nền tảng", role="LEARNING_OUTCOME", weight=1.1),
            ],
            enrolledStudentsCount=118,
            ratingAvg=4.8,
            reviewCount=41,
        ),
        CourseCandidate(
            id=102,
            slug="nhap-mon-phan-tich-du-lieu-kinh-doanh-sql-powerbi-dashboard",
            title="Nhập môn Phân tích Dữ liệu Kinh doanh với SQL & Power BI Dashboard",
            categoryName="Phân tích Dữ liệu Nền tảng",
            shortDescription="Khóa khởi đầu cho người mới chuyển ngành BA/DA: làm sạch bảng dữ liệu, viết SQL truy vấn báo cáo, DAX cơ bản và trực quan hóa Power BI Dashboard.",
            difficultyLevel=1,
            syllabusTopics=[
                "Tư duy Phân tích Chỉ số Kinh doanh KPI & Làm sạch Dữ liệu",
                "Truy vấn SQL Nền tảng: SELECT, JOIN, GROUP BY & Tập hợp",
                "Mô hình Dữ liệu Bảng & Công thức DAX Cơ bản trên Power BI",
                "Thiết kế Interactive Dashboard & Kể chuyện bằng Dữ liệu",
            ],
            skills=[
                CourseSkillSpec(code="SQL", name="Truy vấn SQL Báo cáo Cơ bản", role="LEARNING_OUTCOME", weight=0.9),
                CourseSkillSpec(code="BI_ANALYTICS", name="Power BI Dashboard & Phân tích Kinh doanh", role="LEARNING_OUTCOME", weight=1.1),
            ],
            enrolledStudentsCount=134,
            ratingAvg=4.9,
            reviewCount=52,
        ),
        CourseCandidate(
            id=103,
            slug="nen-tang-linux-mang-may-tinh-bash-shell-cho-ky-su",
            title="Nhập môn Hệ điều hành Linux, Mạng Máy tính & Bash Shell Thực hành",
            categoryName="Hạ tầng Nền tảng",
            shortDescription="Trang bị kiến thức nền tảng bắt buộc về dòng lệnh Linux, phân quyền hệ thống, giao thức TCP/IP, DNS, HTTP/TLS và viết kịch bản tự động Bash Shell.",
            difficultyLevel=1,
            syllabusTopics=[
                "Kiến trúc Linux, Quản lý Tiến trình, File System & Quyền hạn",
                "Mạng Máy tính Cốt lõi: TCP/IP, Subnet, DNS, HTTP/HTTPS & SSH",
                "Lập trình Kịch bản Bash Shell & Tự động hóa Tác vụ Cron",
                "Chẩn đoán Sự cố Mạng & Giám sát Tài nguyên Máy chủ",
            ],
            skills=[
                CourseSkillSpec(code="LINUX_NET", name="Linux CLI, TCP/IP DNS & Bash Shell", role="LEARNING_OUTCOME", weight=1.1),
                CourseSkillSpec(code="WEB_BASICS", name="HTTP/TLS & Git SSH", role="LEARNING_OUTCOME", weight=0.8),
            ],
            enrolledStudentsCount=76,
            ratingAvg=4.7,
            reviewCount=23,
        ),
        # === LEVEL 2: CORE ENGINEERING TRACKS (Yêu cầu PREREQUISITE rõ ràng) ===
        CourseCandidate(
            id=104,
            slug="phat-trien-frontend-hien-dai-react-nextjs-tailwind",
            title="Phát triển Ứng dụng Frontend Hiện đại với React 19, Next.js & Tailwind CSS",
            categoryName="Lập trình Frontend",
            shortDescription="Xây dựng giao diện Web tốc độ cao với React Server Components, Next.js App Router, quản lý trạng thái Zustand, Tailwind CSS và chuẩn Accessibility.",
            difficultyLevel=2,
            syllabusTopics=[
                "Kiến trúc Component React 19, Hooks & Quản lý State với Zustand",
                "Next.js App Router, Server Actions, SSR/ISR & Streaming UI",
                "Thiết kế Hệ thống Giao diện Đáp ứng với Tailwind CSS",
                "Tối ưu Web Accessibility (ARIA) & Trải nghiệm Người dùng",
            ],
            skills=[
                CourseSkillSpec(code="WEB_BASICS", name="JavaScript & TypeScript nền tảng", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="FRONTEND_UI", name="React, Next.js, Tailwind & State Zustand", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=95,
            ratingAvg=4.9,
            reviewCount=34,
        ),
        CourseCandidate(
            id=105,
            slug="hoc-may-du-lieu-bang-lightgbm-xgboost-treeshap",
            title="Học máy Ứng dụng trên Dữ liệu Bảng: LightGBM, XGBoost & Giải thích TreeSHAP",
            categoryName="Khoa học Dữ liệu & Học máy",
            shortDescription="Huấn luyện mô hình dự báo rủi ro/rời bỏ trên dữ liệu bảng với Feature Engineering chống rò rỉ thời gian, LightGBM, XGBoost, hiệu chuẩn xác suất và XAI TreeSHAP.",
            difficultyLevel=2,
            syllabusTopics=[
                "Feature Engineering Chống Rò rỉ Thời gian & Kiểm định Chéo Phân nhóm",
                "Gradient Boosted Decision Trees: LightGBM, XGBoost & Tối ưu Optuna",
                "Đánh giá ROC-AUC, PR-AUC, Brier Score & Hiệu chuẩn Xác suất",
                "Giải thích Mô hình Hộp đen Cấp độ Cá nhân bằng Exact TreeSHAP",
            ],
            skills=[
                CourseSkillSpec(code="PYTHON", name="Python xử lý dữ liệu", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="SQL", name="Truy vấn dữ liệu SQL", role="PREREQUISITE", weight=0.8),
                CourseSkillSpec(code="ML_TABULAR", name="LightGBM, XGBoost, Feature Engineering & TreeSHAP", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=64,
            ratingAvg=4.9,
            reviewCount=27,
        ),
        CourseCandidate(
            id=106,
            slug="thi-giac-may-tinh-thuc-chien-opencv-yolo11-arcface-onnx",
            title="Thị giác Máy tính Thực chiến: OpenCV, YOLO11, ArcFace & Tối ưu ONNX Runtime",
            categoryName="Trí tuệ nhân tạo & Computer Vision",
            shortDescription="Phát triển pipeline nhận diện vật thể YOLO11, sinh trắc khuôn mặt ArcFace 512d, ước lượng tư thế đầu MediaPipe 3D và lượng tử hóa INT8 chạy thời gian thực trên ONNX.",
            difficultyLevel=2,
            syllabusTopics=[
                "Xử lý Ảnh Số & Biến đổi Hình học Camera với OpenCV",
                "Phát hiện Đối tượng Thời gian thực với Họ Mô hình YOLOv8 / YOLO11",
                "Đối sánh Sinh trắc Khuôn mặt ArcFace & Ước lượng Góc nhìn 3D MediaPipe",
                "Xuất Mô hình sang ONNX Runtime & Lượng tử hóa INT8 Giảm Độ trễ",
            ],
            skills=[
                CourseSkillSpec(code="PYTHON", name="Lập trình Python 3 & NumPy", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="COMPUTER_VISION", name="OpenCV, YOLO11, ArcFace & ONNX Runtime", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=72,
            ratingAvg=4.9,
            reviewCount=29,
        ),
        CourseCandidate(
            id=107,
            slug="kiem-thu-tu-dong-playwright-api-contract-k6",
            title="Kỹ sư Kiểm thử Tự động: Playwright End-to-End, API Contract & Chịu tải k6",
            categoryName="Đảm bảo Chất lượng Phần mềm (QA)",
            shortDescription="Thiết kế bộ kiểm thử tự động đa trình duyệt với Playwright TypeScript, kiểm thử hợp đồng REST API và đo hiệu năng chịu tải hệ thống bằng Grafana k6.",
            difficultyLevel=2,
            syllabusTopics=[
                "Kiến trúc Page Object Model & Kiểm thử Giao diện với Playwright",
                "Kiểm thử Tự động REST API, Schema Validation & Mocking Dịch vụ",
                "Viết Kịch bản Kiểm thử Chịu tải (Load / Stress Test) với Grafana k6",
                "Tích hợp Báo cáo Kiểm thử Tự động vào Quy trình Pull Request",
            ],
            skills=[
                CourseSkillSpec(code="WEB_BASICS", name="TypeScript, HTTP & REST API", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="QA_AUTOMATION", name="Playwright E2E, Automation Test & k6 Load Testing", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=53,
            ratingAvg=4.8,
            reviewCount=19,
        ),
        CourseCandidate(
            id=108,
            slug="ky-su-devops-docker-cicd-github-actions-cloud",
            title="Kỹ sư DevOps Thực chiến: Docker Đa tầng, CI/CD GitHub Actions & Hạ tầng Cloud",
            categoryName="DevOps & Điện toán Đám mây",
            shortDescription="Đóng gói dịch vụ Microservices bằng Multi-stage Docker, thiết lập đường ống CI/CD tự động trên GitHub Actions, Nginx Reverse Proxy và triển khai AWS Cloud.",
            difficultyLevel=2,
            syllabusTopics=[
                "Tối ưu Multi-stage Dockerfile, Docker Compose & Bảo mật Container",
                "Xây dựng Pipeline CI/CD Tự động Kiểm thử & Triển khai với GitHub Actions",
                "Cấu hình Nginx Reverse Proxy, TLS/SSL & Zero-Downtime Deployment",
                "Quản trị Hạ tầng Cloud Thực tế: VPC, IAM, Object Storage & Giám sát Log",
            ],
            skills=[
                CourseSkillSpec(code="WEB_BASICS", name="Linux, Git & Docker cơ bản", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="DEVOPS_CLOUD", name="Docker Production, CI/CD GitHub Actions & AWS Cloud", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=88,
            ratingAvg=4.8,
            reviewCount=31,
        ),
        CourseCandidate(
            id=109,
            slug="lap-trinh-he-thong-golang-goroutines-grpc-protobuf",
            title="Lập trình Dịch vụ Hiệu năng cao với Golang, Goroutines & gRPC Protobuf",
            categoryName="Lập trình Hệ thống",
            shortDescription="Xây dựng dịch vụ độ trễ cực thấp bằng ngôn ngữ Golang: làm chủ mô hình đồng thời Goroutines/Channels, giao thức nhị phân gRPC Protobuf và quản lý bộ nhớ.",
            difficultyLevel=2,
            syllabusTopics=[
                "Đặc tả Ngôn ngữ Golang, Interface, Error Handling & Quản lý Bộ nhớ",
                "Lập trình Đồng thời với Goroutines, Channels, Context & Worker Pool",
                "Thiết kế Giao tiếp Nội bộ Tốc độ cao bằng gRPC & Protocol Buffers",
                "Tối ưu Truy vấn PostgreSQL trong Go với pgx Pool & Profiling pprof",
            ],
            skills=[
                CourseSkillSpec(code="SQL", name="SQL & Giao dịch CSDL", role="PREREQUISITE", weight=0.9),
                CourseSkillSpec(code="WEB_BASICS", name="REST API & Git", role="PREREQUISITE", weight=0.9),
                CourseSkillSpec(code="GOLANG_SYS", name="Golang Concurrency, Goroutines & gRPC Protobuf", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=47,
            ratingAvg=4.9,
            reviewCount=16,
        ),
        CourseCandidate(
            id=110,
            slug="bao-mat-ung-dung-web-owasp-oauth2-oidc-zero-trust",
            title="Bảo mật Ứng dụng Web Thực chiến: OWASP Top 10, OAuth2/OIDC & Zero Trust",
            categoryName="An toàn Thông tin",
            shortDescription="Phòng thủ chủ động trước các lỗ hổng OWASP Top 10 (XSS, CSRF, SQLi, SSRF, IDOR), triển khai chuẩn xác thực OAuth2/OIDC, quản lý khóa mật mã và kiến trúc Zero Trust.",
            difficultyLevel=2,
            syllabusTopics=[
                "Phân tích & Vá Lỗ hổng OWASP Top 10 trên Ứng dụng Web Hiện đại",
                "Chuẩn Liên kết Định danh OAuth 2.1, OpenID Connect (OIDC) & Passkeys",
                "Mật mã học Ứng dụng: Hashing Argon2, HMAC-SHA256, AES-GCM & KMS",
                "Thiết kế Phân quyền Hạt mịn (RBAC/ABAC) & Kiểm toán Nhật ký Bảo mật",
            ],
            skills=[
                CourseSkillSpec(code="WEB_BASICS", name="HTTP, REST API & Web Architecture", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="SQL", name="Cơ sở dữ liệu SQL", role="PREREQUISITE", weight=0.8),
                CourseSkillSpec(code="CYBERSEC", name="Bảo mật OWASP, OAuth2/OIDC & Mật mã Ứng dụng", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=59,
            ratingAvg=4.8,
            reviewCount=21,
        ),
        CourseCandidate(
            id=111,
            slug="analytics-engineering-cohort-dax-nang-cao-bi-governance",
            title="Analytics Engineering Chuyên sâu: Phân tích Cohort, DAX Nâng cao & Quản trị BI",
            categoryName="Kỹ thuật Phân tích Dữ liệu",
            shortDescription="Nâng tầm Data Analyst với kỹ thuật phân tích giữ chân người dùng Cohort/Funnel, tối ưu mô hình Tabular DAX phức tạp, kiểm định A/B Testing và chuẩn hóa Metric Layer.",
            difficultyLevel=2,
            syllabusTopics=[
                "Phân tích Giữ chân Cohort, Phễu Chuyển đổi Funnel & Giá trị Vòng đời LTV",
                "Thiết kế Kiểm định Thống kê A/B Testing, Bootstrap CI & Tránh Sai số p-hacking",
                "Tối ưu Hiệu năng Mô hình Dữ liệu Tabular & Công thức DAX Phức tạp",
                "Quản trị Danh mục Chỉ số Doanh nghiệp (Semantic Metric Layer & Data Governance)",
            ],
            skills=[
                CourseSkillSpec(code="SQL", name="SQL Phân tích & Window Functions", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="BI_ANALYTICS", name="Cohort Analytics, A/B Testing & DAX Nâng cao", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=44,
            ratingAvg=4.8,
            reviewCount=17,
        ),
        # === LEVEL 3: SPECIALIZED & ARCHITECTURAL TRACKS (Yêu cầu nền tảng Level 2) ===
        CourseCandidate(
            id=112,
            slug="kien-truc-cloud-native-kubernetes-terraform-argocd-observability",
            title="Kiến trúc Cloud-Native: Kubernetes Production, Terraform IaC, ArgoCD & Prometheus",
            categoryName="DevOps & Điện toán Đám mây",
            shortDescription="Làm chủ điều phối cụm Kubernetes đa vùng, cấp phát hạ tầng bằng mã Terraform, triển khai GitOps tự động với ArgoCD và giám sát toàn diện Prometheus/Grafana/OpenTelemetry.",
            difficultyLevel=3,
            syllabusTopics=[
                "Kiến trúc Cụm Kubernetes, Helm Charts, HPA Autoscaling & Network Policies",
                "Infrastructure as Code (IaC) Tái sử dụng Đa môi trường với Terraform",
                "Vận hành GitOps Chuẩn Doanh nghiệp với ArgoCD & Quản lý Bí mật Vault",
                "Observability Ba Trụ cột: Metrics Prometheus, Dashboards Grafana & Tracing",
            ],
            skills=[
                CourseSkillSpec(code="DEVOPS_CLOUD", name="Docker & CI/CD nền tảng", role="PREREQUISITE", weight=1.1),
                CourseSkillSpec(code="DEVOPS_CLOUD", name="Kubernetes, Terraform IaC, ArgoCD & Prometheus", role="LEARNING_OUTCOME", weight=1.3),
            ],
            enrolledStudentsCount=68,
            ratingAvg=5.0,
            reviewCount=26,
        ),
        CourseCandidate(
            id=113,
            slug="mlops-production-feature-store-onnx-serving-drift-monitoring",
            title="MLOps Production: Feature Store, Triển khai Mô hình Độ trễ thấp & Giám sát Drift",
            categoryName="Khoa học Dữ liệu & MLOps",
            shortDescription="Đưa mô hình Học máy từ Notebook lên Production chịu tải thực: quản lý phiên bản MLflow, đồng bộ Online/Offline Feature Store, phục vụ ONNX/FastAPI và cảnh báo Data Drift.",
            difficultyLevel=3,
            syllabusTopics=[
                "Quản trị Vòng đời Thực nghiệm, Model Registry & Tái lập Dữ liệu với MLflow",
                "Kiến trúc Online/Offline Feature Store Chống Lệch Đặc trưng Training-Serving",
                "Đóng gói Dịch vụ Suy luận ONNX/FastAPI Chịu tải Cao & Canary Rollout",
                "Giám sát Suy giảm Chất lượng Mô hình, Data/Concept Drift & Tự động Huấn luyện lại",
            ],
            skills=[
                CourseSkillSpec(code="PYTHON", name="Python & FastAPI", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="ML_TABULAR", name="Huấn luyện mô hình Machine Learning", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="ML_TABULAR", name="MLOps, Feature Store & Drift Monitoring", role="LEARNING_OUTCOME", weight=1.2),
                CourseSkillSpec(code="DEVOPS_CLOUD", name="Docker & CI/CD cho ML", role="LEARNING_OUTCOME", weight=0.9),
            ],
            enrolledStudentsCount=39,
            ratingAvg=4.9,
            reviewCount=15,
        ),
        CourseCandidate(
            id=114,
            slug="chuyen-gia-devsecops-pentest-waf-soc-security-automation",
            title="Chuyên gia DevSecOps: Kiểm thử Xâm nhập PenTest, Tường lửa WAF & Tự động hóa SOC",
            categoryName="An toàn Thông tin",
            shortDescription="Tích hợp quét bảo mật SAST/DAST/SBOM vào đường ống CI/CD, thực hành kiểm thử xâm nhập hệ thống Web/Cloud, tinh chỉnh luật WAF và tự động hóa phản ứng sự cố SOC.",
            difficultyLevel=3,
            syllabusTopics=[
                "Kiểm thử Xâm nhập (PenTest) API, Container & Hạ tầng Đám mây",
                "Nhúng Quét Lỗ hổng SAST, DAST, Container Image & Chuỗi cung ứng SBOM vào CI/CD",
                "Thiết lập Tường lửa Ứng dụng Web (WAF), Chống DDoS & Bảo vệ Bot",
                "Thu thập SIEM, Cảnh báo Xâm nhập Thời gian thực & Kịch bản Ứng cứu SOC",
            ],
            skills=[
                CourseSkillSpec(code="CYBERSEC", name="Bảo mật Web OWASP & OAuth2", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="DEVOPS_CLOUD", name="Docker & CI/CD Pipeline", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="CYBERSEC", name="DevSecOps, PenTest, WAF & SOC Automation", role="LEARNING_OUTCOME", weight=1.3),
            ],
            enrolledStudentsCount=33,
            ratingAvg=4.9,
            reviewCount=12,
        ),
        CourseCandidate(
            id=115,
            slug="kien-truc-frontend-quy-mo-lon-design-system-core-web-vitals",
            title="Kiến trúc Frontend Quy mô lớn: Design System, Monorepo & Tối ưu Core Web Vitals",
            categoryName="Lập trình Frontend",
            shortDescription="Thiết kế nền tảng Frontend cho đội ngũ lớn: xây dựng thư viện Design System đa dự án trên Turborepo, tối ưu sâu LCP/INP/CLS, phòng chống rò rỉ bộ nhớ và WebRTC/SSE thời gian thực.",
            difficultyLevel=3,
            syllabusTopics=[
                "Kiến trúc Monorepo Turborepo & Xây dựng Design System Chuẩn A11y",
                "Chẩn đoán & Tối ưu Chuyên sâu Core Web Vitals (LCP, INP, CLS) & Bundle Splitting",
                "Xử lý Dữ liệu Thời gian thực: WebSockets, Server-Sent Events (SSE) & WebRTC",
                "Phát hiện Rò rỉ Bộ nhớ Heap Snapshot & Bảo mật CSP trên Trình duyệt",
            ],
            skills=[
                CourseSkillSpec(code="FRONTEND_UI", name="React, Next.js & TypeScript", role="PREREQUISITE", weight=1.1),
                CourseSkillSpec(code="FRONTEND_UI", name="Frontend Architecture, Design System & Core Web Vitals", role="LEARNING_OUTCOME", weight=1.3),
            ],
            enrolledStudentsCount=41,
            ratingAvg=4.9,
            reviewCount=16,
        ),
        CourseCandidate(
            id=116,
            slug="kien-truc-multi-agent-langgraph-tool-routing-ai-guardrails",
            title="Kiến trúc Multi-Agent Tự chủ: LangGraph StateGraph, Tool Security & AI Evaluation",
            categoryName="Trí tuệ nhân tạo & AI",
            shortDescription="Thiết kế hệ thống đa tác tử phức tạp điều phối bằng đồ thị trạng thái LangGraph, kiểm soát quyền gọi công cụ an toàn, chống Prompt Injection đa vòng và đánh giá tự động quy mô lớn.",
            difficultyLevel=3,
            syllabusTopics=[
                "Thiết kế Đồ thị Trạng thái Có Chu trình, Bộ nhớ Ngắn/Dài hạn với LangGraph",
                "Phối hợp Đa Tác tử (Supervisor / Worker) & Kiểm soát Ngân sách Token/Độ trễ",
                "Bảo mật Sandbox khi Gọi Công cụ (Function Calling) & Chống Indirect Prompt Injection",
                "Xây dựng Khung Đánh giá Thực nghiệm Định lượng & Kiểm định Thống kê cho Agent",
            ],
            skills=[
                CourseSkillSpec(code="PYTHON", name="Python Asyncio", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="RAG_VECTOR", name="Hybrid RAG & Vector Search", role="PREREQUISITE", weight=1.1),
                CourseSkillSpec(code="AI_AGENTS", name="Multi-Agent LangGraph, Tool Guardrails & Agent Eval", role="LEARNING_OUTCOME", weight=1.3),
            ],
            enrolledStudentsCount=46,
            ratingAvg=5.0,
            reviewCount=19,
        ),
        CourseCandidate(
            id=117,
            slug="computer-vision-nang-cao-multi-object-tracking-video-analytics",
            title="Computer Vision Chuyên sâu: Multi-Object Tracking, Chống Giả mạo & Phân tích Video",
            categoryName="Trí tuệ nhân tạo & Computer Vision",
            shortDescription="Xây dựng hệ thống phân tích luồng video đa luồng: theo vết đa đối tượng ByteTrack, chống giả mạo khuôn mặt (Face Anti-Spoofing), phân đoạn cảnh và suy luận thời gian thực trên thiết bị biên.",
            difficultyLevel=3,
            syllabusTopics=[
                "Thuật toán Theo vết Đa đối tượng Thời gian thực (ByteTrack / BoT-SORT & Kalman Filter)",
                "Phát hiện Tấn công Giả mạo Sinh trắc (Face Anti-Spoofing / Liveness Detection)",
                "Phân đoạn Chuyển cảnh Video, Trích xuất Keyframe & OCR Văn bản Khung hình",
                "Tối ưu Pipeline Đa luồng Bất đồng bộ Giảm Jitter cho Luồng Webcam/RTSP",
            ],
            skills=[
                CourseSkillSpec(code="PYTHON", name="Python 3", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="COMPUTER_VISION", name="OpenCV, YOLO & ONNX cơ bản", role="PREREQUISITE", weight=1.1),
                CourseSkillSpec(code="COMPUTER_VISION", name="Multi-Object Tracking, Anti-Spoofing & Video Pipeline", role="LEARNING_OUTCOME", weight=1.3),
            ],
            enrolledStudentsCount=37,
            ratingAvg=4.9,
            reviewCount=14,
        ),
        CourseCandidate(
            id=118,
            slug="kien-truc-microservices-tai-chinh-saga-outbox-redlock",
            title="Kiến trúc Hệ thống Tài chính Phân tán: Saga, Transactional Outbox & Sổ cái Bất biến",
            categoryName="Lập trình Backend & Hệ thống",
            shortDescription="Giải quyết các bài toán nhất quán dữ liệu hóc búa nhất trong thanh toán số: thiết kế Sổ cái Kép (Double-Entry Ledger), giao dịch phân tán Saga, Outbox Pattern và khóa phân tán Redlock.",
            difficultyLevel=3,
            syllabusTopics=[
                "Thiết kế Sổ cái Kế toán Kép Bất biến & Đối soát Giao dịch Tự động",
                "Điều phối Giao dịch Phân tán Liên dịch vụ với Saga (Choreography vs Orchestration)",
                "Đảm bảo At-Least-Once Delivery bằng Transactional Outbox & Idempotent Consumer",
                "Xử lý Tranh chấp Tải Đỉnh với Khóa Phân tán, Circuit Breaker & Bulkhead",
            ],
            skills=[
                CourseSkillSpec(code="SQL", name="PostgreSQL ACID & Khóa dòng", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="BACKEND_ARCH", name="Clean Architecture & Redis", role="PREREQUISITE", weight=1.1),
                CourseSkillSpec(code="BACKEND_ARCH", name="Distributed Saga, Outbox Ledger & High-Concurrency", role="LEARNING_OUTCOME", weight=1.3),
            ],
            enrolledStudentsCount=34,
            ratingAvg=5.0,
            reviewCount=15,
        ),
        CourseCandidate(
            id=119,
            slug="he-thong-phan-tan-golang-kafka-high-throughput-microservices",
            title="Hệ thống Phân tán Siêu tải với Golang, Kafka Event-Driven & gRPC Mesh",
            categoryName="Lập trình Hệ thống",
            shortDescription="Kiến trúc cụm Microservices Golang xử lý hàng trăm nghìn sự kiện/giây qua Apache Kafka, tối ưu Zero-Allocation, Backpressure, Distributed Tracing và chịu lỗi đa vùng.",
            difficultyLevel=3,
            syllabusTopics=[
                "Kiến trúc Event-Driven Golang với Kafka Consumer Groups & Partitioning",
                "Kỹ thuật Tối ưu Zero-Allocation, Lock-Free Ring Buffer & Kiểm soát Backpressure",
                "gRPC Service Mesh, Load Balancing Phía Client & Health Checking",
                "Đo kiểm Hiệu năng Thực tế & Chẩn đoán Nút thắt CPU/Heap bằng Flamegraph",
            ],
            skills=[
                CourseSkillSpec(code="GOLANG_SYS", name="Golang & Goroutines", role="PREREQUISITE", weight=1.1),
                CourseSkillSpec(code="SQL", name="PostgreSQL", role="PREREQUISITE", weight=0.9),
                CourseSkillSpec(code="GOLANG_SYS", name="High-Throughput Golang Kafka & Distributed Mesh", role="LEARNING_OUTCOME", weight=1.3),
            ],
            enrolledStudentsCount=29,
            ratingAvg=4.9,
            reviewCount=11,
        ),
        CourseCandidate(
            id=120,
            slug="kien-truc-qa-platform-chaos-engineering-distributed-k6",
            title="Kiến trúc Nền tảng Đảm bảo Chất lượng: Chaos Engineering & Phân tán Playwright/k6",
            categoryName="Đảm bảo Chất lượng Phần mềm (QA)",
            shortDescription="Xây dựng hạ tầng kiểm thử quy mô doanh nghiệp: chạy song song hàng nghìn ca kiểm thử Playwright trên đám mây, tiêm lỗi Chaos Engineering kiểm chứng khả năng tự phục hồi và k6 phân tán.",
            difficultyLevel=3,
            syllabusTopics=[
                "Điều phối Kiểm thử Playwright Phân tán Đa luồng (Sharding) Giảm Thời gian CI",
                "Thực hành Chaos Engineering: Tiêm Độ trễ Mạng, Ngắt Kết nối DB & Kiểm chứng Fallback",
                "Kiểm thử Chịu tải Phân tán Quy mô Lớn với k6 Operator & Phân tích Điểm Gãy SLA",
                "Xây dựng Cổng Chất lượng Tự động (Quality Gates) & Giám sát Synthetic Production",
            ],
            skills=[
                CourseSkillSpec(code="QA_AUTOMATION", name="Playwright & k6 cơ bản", role="PREREQUISITE", weight=1.1),
                CourseSkillSpec(code="QA_AUTOMATION", name="Chaos Engineering, Distributed Test Grid & SLA Gates", role="LEARNING_OUTCOME", weight=1.3),
            ],
            enrolledStudentsCount=25,
            ratingAvg=4.8,
            reviewCount=10,
        ),
    ]


def build_expanded_eval_catalog_24(base_4_courses: List[CourseCandidate]) -> List[CourseCandidate]:
    """Ghép 4 khóa chuẩn của 3T Academy + 20 khóa CNTT mô-đun (= đúng 24 khóa) và mã hóa batch `vector(1024)`."""
    extra_20 = build_raw_20_modular_courses()
    texts: List[str] = []
    for course in extra_20:
        outcomes = ", ".join(s.name for s in course.skills if s.role == "LEARNING_OUTCOME")
        prereqs = ", ".join(s.name for s in course.skills if s.role == "PREREQUISITE")
        texts.append(
            f"{course.title}. Lĩnh vực: {course.categoryName}. "
            f"Mô tả: {course.shortDescription}. Kỹ năng đầu ra: {outcomes}. "
            f"Kỹ năng nền tảng: {prereqs}. Nội dung chính: {', '.join(course.syllabusTopics)}."
        )
    vecs = embed_texts_neural_1024(texts, is_query=False)
    for course, vec in zip(extra_20, vecs):
        course.embedding1024 = vec
    all_24 = list(base_4_courses) + extra_20
    assert len(all_24) == 24, f"Expected 24 courses, got {len(all_24)}"
    return all_24
