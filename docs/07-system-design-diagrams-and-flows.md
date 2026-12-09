# Tài liệu phân tích và thiết kế hệ thống — 3T EduTech

Tài liệu này mô tả tổng thể kiến trúc kỹ thuật, cấu trúc dữ liệu và các luồng vận hành thực tế của nền tảng đào tạo trực tuyến **3T EduTech**. Thay vì hoạt động như một chợ bán video bài giảng tự do, hệ thống được tổ chức theo mô hình học viện quản lý theo đợt khai giảng (**Khóa học gốc** → **Đợt mở lớp** → **Buổi học trực tuyến & Bản ghi bài giảng**), kết hợp trợ lý học tập thông minh đồng hành cùng người học từ bước tìm hiểu lộ trình cho tới khi hoàn thành kỳ thi cuối khóa.

Nội dung dưới đây đi lần lượt từ bức tranh kiến trúc tổng thể, phân quyền tác nhân, tổ chức lớp dịch vụ, lược đồ cơ sở dữ liệu 33 bảng, cơ chế hoạt động của kho tri thức RAG và cá nhân hóa học tập, cho đến sơ đồ chi tiết của từng luồng nghiệp vụ đang chạy trong hệ thống.

---

## 1. Kiến trúc tổng thể hệ thống

Hệ thống được chia thành ba tầng dịch vụ độc lập nhằm tách biệt rõ trách nhiệm giữa giao diện hiển thị, xử lý giao dịch nghiệp vụ và suy luận mô hình AI:

1. **Tầng giao diện người dùng (`apps/web` — React 18 & Vite):** Cung cấp bốn không gian màn hình tách biệt theo ngữ cảnh sử dụng gồm trang thông tin công khai, góc học tập của học viên, phòng học/phòng thi tập trung toàn màn hình, cùng hai cổng làm việc độc lập dành riêng cho giảng viên (`/teach`) và quản trị viên (`/admin`).
2. **Tầng nghiệp vụ lõi (`apps/api` — Node.js 22, Express 5 & Drizzle ORM):** Đóng vai trò là cổng giao tiếp duy nhất với trình duyệt. Tầng này đảm nhận xác thực tài khoản (`JWT` kết hợp `HttpOnly Refresh Cookie`), kiểm soát quyền truy cập dữ liệu khóa học, quản lý quy chế học vụ động, xử lý giao dịch thanh toán ngân hàng và điều phối toàn bộ lời gọi sang dịch vụ AI.
3. **Tầng dịch vụ trí tuệ nhân tạo (`apps/ai-service` — Python 3.12 & FastAPI):** Vận hành trong mạng nội bộ, chỉ chấp nhận yêu cầu từ Backend thông qua khóa xác thực `X-Internal-Key` (kiểm tra bằng `hmac.compare_digest`). Tại đây tập trung các mô hình nhúng ngôn ngữ và xếp hạng lại trên `ONNX Runtime`, bộ điều phối đa nhà cung cấp LLM (`Gemini` và `Groq`), mô hình nhận dạng giọng nói `Faster-Whisper`, thị giác máy tính giám sát thi (`MediaPipe` + `YOLO`), cùng các mô hình gợi ý khóa học và đánh giá tiến độ người học.

Đối với các tác vụ thời gian thực, thay vì gom toàn bộ lưu lượng qua một thư viện bọc trung gian như `Socket.IO`, hệ thống sử dụng ba giao thức chuyên biệt đúng với bản chất từng luồng dữ liệu:
- **Server-Sent Events (`SSE`):** Đẩy thông báo trạng thái lớp học, tin nhắn thảo luận, giơ tay phát biểu và biểu cảm trong phòng học trực tuyến một chiều qua kết nối HTTP chuẩn, gọn nhẹ và tự động kết nối lại khi mạng chập chờn.
- **Raw WebSocket (`ws`):** Duy trì đường truyền hai chiều độ trễ thấp tại `/ws/proctoring` để chuyển luồng ảnh chụp webcam giám sát thi (tốc độ 4 khung hình/giây) từ trình duyệt qua cầu nối Backend sang dịch vụ thị giác máy tính mà không phát sinh chi phí đóng gói dư thừa.
- **LiveKit WebRTC SFU:** Đảm nhận truyền tải luồng âm thanh, hình ảnh giảng dạy trực tuyến và xuất tệp ghi hình buổi học lên kho lưu trữ đám mây.

```mermaid
flowchart TB
    subgraph ClientTier["Tầng giao diện Web (apps/web - React 18 + Vite :3000)"]
        PubUI["Không gian công khai\n(/, /courses, /advisor, /checkout, /verify)"]
        StuUI["Góc học tập của học viên\n(/app, /app/progress, /app/profile-cv, /app/mock-interview)"]
        LiveUI["Phòng học trực tuyến & Xem lại bài giảng\n(/live/:id, /app/cohorts/:cId/sessions/:sId)"]
        ExamUI["Phòng kiểm tra & Thi cuối khóa có giám sát\n(/app/assessments/:id, /app/exams/:id/proctored)"]
        TeachUI["Cổng làm việc của giảng viên\n(/teach, /teach/cohorts, /teach/profile, /teach/analytics)"]
        AdminUI["Cổng quản trị học viện\n(/admin, /admin/courses, /admin/cohorts, /admin/policy)"]
    end

    subgraph ApiTier["Tầng nghiệp vụ lõi (apps/api - Express 5 + Drizzle ORM :4000)"]
        AuthMW["Xác thực & Phân quyền RBAC\n(JWT 15 phút + HttpOnly Cookie + Argon2id)"]
        PolicyCfg["Bộ quản lý quy chế & cấu hình động\n(academicPolicy.ts)"]
        RestModules["8 phân hệ nghiệp vụ REST\n(auth, catalog, order, learning, assessment, profile, teach, admin)"]
        AnalyticsSvc["Nhóm dịch vụ cá nhân hóa & thống kê\n(Khuyến nghị khóa học, Phân tích tiến độ, Nhắc học, Báo cáo học viện)"]
        SseHub["Bộ phát sự kiện phòng học SSE\n(liveRoom.helpers.ts)"]
        WsBridge["Cầu nối WebSocket giám sát thi & Chuyển mạch dự phòng\n(proctoringWsBridge.ts / aiService.client.ts)"]
    end

    subgraph AiTier["Tầng dịch vụ AI nội bộ (apps/ai-service - FastAPI Python 3.12 :8000)"]
        IntAuth["Kiểm tra khóa nội bộ\n(X-Internal-Key + X-Request-ID)"]
        LlmGw["Bộ điều phối LLM đa nguồn\n(Tách biệt nhóm khóa API + Xoay vòng Gemini/Groq + Bộ nhớ đệm)"]
        RagEng["Truy xuất học liệu & Hỏi đáp RAG\n(MiniLM ONNX + Full-Text Search + RRF + Cross-Encoder)"]
        RecEng["Bộ gợi ý khóa học cá nhân hóa\n(Độ khớp mục tiêu + Kỹ năng còn thiếu + Tiên quyết + Hành vi)"]
        DrpEng["Mô hình đánh giá nguy cơ bỏ học\n(Nhịp độ lớp + Ngày gián đoạn + Kết quả Quiz + Mức xem video)"]
        CareerEng["Phân tích CV & Phỏng vấn giọng nói\n(PyMuPDF 2 cột + edge-tts + Chấm điểm nội dung trả lời)"]
        ProcEng["Thị giác máy tính giám sát thi\n(MediaPipe 478 điểm mốc + YOLO ONNX + Theo vết đối tượng)"]
        AsrWorker["Xử lý âm thanh & Băm học liệu nền\n(Faster-Whisper + Từ điển thuật ngữ + Chia đoạn 48 giây)"]
    end

    subgraph DataAndExt["Tầng lưu trữ dữ liệu & Dịch vụ tích hợp"]
        PG[("PostgreSQL 16 + pgvector\n(33 bảng dữ liệu + Chỉ mục vector HNSW + GIN FTS)")]
        Redis[("Redis 7\n(Quản lý phiên đăng nhập + Hàng đợi tác vụ ARQ)")]
        R2["Cloudflare R2\n(Lưu trữ video MP4, slide PDF, ảnh bằng chứng ca thi)"]
        LiveKit["LiveKit Cloud SFU\n(Truyền tải WebRTC Audio/Video & Ghi hình buổi học)"]
        SePay["VietQR & SePay\n(Nhận thông báo biến động chuyển khoản học phí)"]
        Gmail["Gmail SMTP\n(Gửi email nhắc nhở học tập cá nhân hóa)"]
    end

    ClientTier -->|"HTTPS REST /api/v1/* (Bearer JWT)"| AuthMW
    LiveUI <-->|"Luồng sự kiện SSE"| SseHub
    LiveUI <-->|"Luồng nghe nhìn WebRTC"| LiveKit
    ExamUI <-->|"WebSocket /ws/proctoring (4 FPS)"| WsBridge

    AuthMW --> RestModules
    PolicyCfg --> RestModules
    RestModules --> AnalyticsSvc
    RestModules --> PG
    AnalyticsSvc --> PG
    RestModules --> Redis
    RestModules <-->|"Presigned URL đọc/ghi tệp"| R2
    RestModules -->|"Cấp JWT vào phòng học"| LiveKit
    LiveKit -->|"Webhook hoàn tất ghi hình MP4"| RestModules
    SePay -->|"Webhook xác nhận chuyển khoản"| RestModules
    AnalyticsSvc -->|"Email HTML nhắc học"| Gmail

    RestModules -->|"HTTP nội bộ (X-Internal-Key)"| IntAuth
    AnalyticsSvc -->|"HTTP nội bộ (X-Internal-Key)"| IntAuth
    WsBridge <-->|"Chuyển tiếp khung hình & Tự động dự phòng"| IntAuth
    IntAuth --> RagEng & RecEng & DrpEng & CareerEng & ProcEng
    RagEng & CareerEng --> LlmGw
    RagEng & AsrWorker --> PG
    Redis --> AsrWorker
```

---

## 2. Phân tích tác nhân và sơ đồ ca sử dụng (Use Case)

Hệ thống phục vụ bốn nhóm người dùng trực tiếp (**Khách vãng lai**, **Học viên**, **Giảng viên**, **Quản trị viên**) cùng hai tác nhân tự động (**Hệ thống thanh toán SePay** và **Bộ lập lịch quét tiến độ định kỳ**):

- **Khách vãng lai:** Xem danh mục chương trình đào tạo, lọc khóa học theo lĩnh vực và trình độ, kiểm tra tính hợp lệ của chứng chỉ số qua mã tra cứu công khai. Để tránh lạm dụng tài nguyên mô hình ngôn ngữ, người dùng cần đăng nhập tài khoản trước khi đặt câu hỏi cho trợ lý AI.
- **Học viên:** Nhận gợi ý khóa học phù hợp với mục tiêu cá nhân, đăng ký đợt khai giảng qua mã VietQR, tham gia lớp học trực tuyến hoặc xem lại video bài giảng, hỏi đáp trực tiếp với trợ giảng AI ngay trong bài học, làm bài kiểm tra mở khóa tiến độ, nhận lộ trình ôn tập các phần kiến thức còn hổng, thi cuối khóa dưới sự giám sát của webcam và luyện phỏng vấn nghề nghiệp.
- **Giảng viên:** Làm việc độc lập tại không gian `/teach`, quản lý thông tin chuyên môn, tạo và cập nhật nội dung khóa học/buổi học, giảng dạy trực tuyến, tạo đường dẫn mời chuyên gia khách mời tham gia chia sẻ mà không cần cấp tài khoản, sử dụng AI hỗ trợ soạn câu hỏi kiểm tra từ lời giảng, theo dõi danh sách học viên cần hỗ trợ sớm và duyệt hậu kiểm các ca thi bị gắn cờ cảnh báo.
- **Quản trị viên:** Điều hành toàn bộ hoạt động đào tạo tại `/admin`, bao gồm mở đợt khai giảng kèm kiểm tra chống trùng lịch giảng viên, quản lý tài khoản người dùng, đối soát giao dịch học phí, cấp/thu hồi chứng chỉ, điều chỉnh các ngưỡng quy chế học vụ động và theo dõi báo cáo thống kê về chất lượng đào tạo cũng như hiệu quả hoạt động của các tính năng AI.

### 2.1. Sơ đồ Use Case tổng thể

```mermaid
flowchart LR
    Guest["Khách vãng lai"]
    Student["Học viên\n(STUDENT)"]
    Instructor["Giảng viên\n(INSTRUCTOR)"]
    Admin["Quản trị viên\n(ADMIN)"]
    SePayActor["Cổng Webhook SePay"]
    CronActor["Bộ quét tiến độ định kỳ"]

    subgraph UC_System["Hệ thống học trực tuyến tích hợp trợ lý học tập thông minh (3T EduTech)"]
        UC_Pub["Tra cứu danh mục khóa học, lịch khai giảng\nvà xác thực chứng chỉ số công khai"]
        UC_Auth["Đăng ký, đăng nhập (Mật khẩu / Google OAuth)\nvà thiết lập mục tiêu học tập, khuôn mặt mẫu"]
        UC_Rec["Xem gợi ý khóa học phù hợp, hỏi trợ lý tư vấn\nvà thanh toán học phí qua mã VietQR"]
        UC_Learn["Học trực tuyến, xem lại bản ghi bài giảng,\nhỏi trợ giảng AI gắn mốc giây và thảo luận lớp học"]
        UC_Assess["Làm bài kiểm tra cuối buổi, thi cuối khóa có giám sát\nvà nhận chứng chỉ số ký xác thực HMAC"]
        UC_Personal["Nhận nhắc nhở học tập, xem danh sách nội dung cần ôn lại,\nquản lý hồ sơ CV và luyện phỏng vấn giọng nói"]
        UC_Teach["Cập nhật hồ sơ giảng viên, biên soạn khóa học & buổi học,\ndạy trực tuyến, tạo đề kiểm tra bằng AI và hậu kiểm ca thi"]
        UC_Track["Theo dõi tiến độ, kết quả học tập và phát hiện sớm\nhọc viên có nguy cơ không hoàn thành khóa học"]
        UC_Admin["Quản lý tài khoản, mở đợt khai giảng chống trùng lịch,\nđối soát học phí, cấp chứng chỉ và cấu hình quy chế động"]
        UC_Report["Theo dõi báo cáo thống kê đào tạo,\nhiệu quả khóa học và mức độ sử dụng trợ lý AI"]
    end

    Guest --> UC_Pub
    Guest --> UC_Auth
    Student --> UC_Pub
    Student --> UC_Rec
    Student --> UC_Learn
    Student --> UC_Assess
    Student --> UC_Personal
    SePayActor --> UC_Rec
    CronActor --> UC_Personal
    CronActor --> UC_Track

    Instructor --> UC_Teach
    Instructor --> UC_Track

    Admin --> UC_Admin
    Admin --> UC_Report
    Admin --> UC_Track
```

### 2.2. Phân rã Use Case theo từng nhóm nghiệp vụ

#### 2.2.1. Phân hệ dành cho người học

```mermaid
flowchart LR
    Stu["Học viên\n(STUDENT)"]

    subgraph ModLearner["Các chức năng phục vụ người học"]
        L1["Quản lý hồ sơ cá nhân, mật khẩu và ảnh khuôn mặt đối chiếu thi"]
        L2["Tìm kiếm, lọc khóa học và hỏi trợ lý tư vấn lộ trình học tập"]
        L3["Xem danh sách khóa học gợi ý kèm lý giải mức độ phù hợp"]
        L4["Đăng ký đợt khai giảng và quét mã VietQR mở khóa lớp tự động"]
        L5["Tham gia phòng học trực tuyến LiveKit và xem lại video bài giảng"]
        L6["Hỏi trợ giảng AI trong buổi học, nhận trích dẫn phút-giây và trang PDF"]
        L7["Làm bài kiểm tra cuối buổi và thi cuối khóa có giám sát webcam"]
        L8["Theo dõi tiến độ hoàn thành, mức độ thành thạo kỹ năng và chứng chỉ"]
        L9["Nhận thông báo và email nhắc nhở học tập khi tiến độ bị chững lại"]
        L10["Xem gợi ý bài cần ôn tập từ câu làm sai và luyện phỏng vấn giọng nói"]
    end

    Stu --> L1 & L2 & L3 & L4 & L5 & L6 & L7 & L8 & L9 & L10
```

#### 2.2.2. Phân hệ dành cho giảng viên và quản lý nội dung khóa học

```mermaid
flowchart LR
    Inst["Giảng viên\n(INSTRUCTOR)"]

    subgraph ModTeacher["Các chức năng giảng dạy và quản lý học liệu"]
        T1["Cập nhật thông tin giới thiệu, đơn vị công tác và chuyên môn giảng dạy"]
        T2["Tạo khóa học mới và biên soạn cấu trúc chương, đề cương bài học"]
        T3["Thêm buổi học mới vào lớp đang phụ trách (tự động kiểm tra trùng giờ)"]
        T4["Đính kèm video bài giảng, tài liệu slide PDF và bản tóm tắt nội dung"]
        T5["Sử dụng AI sinh bộ câu hỏi trắc nghiệm từ bài giảng và duyệt xuất bản"]
        T6["Điều hành phòng dạy trực tuyến, ghi hình buổi học và tạo link mời diễn giả"]
        T7["Theo dõi tiến độ, điểm số, nhóm học viên cần lưu ý và gửi lời nhắc học tập"]
        T8["Giải đáp câu hỏi thảo luận trong bài giảng và hậu kiểm bằng chứng ca thi"]
    end

    Inst --> T1 & T2 & T3 & T4 & T5 & T6 & T7 & T8
```

#### 2.2.3. Phân hệ quản trị học viện và báo cáo thống kê

```mermaid
flowchart LR
    Adm["Quản trị viên\n(ADMIN)"]

    subgraph ModAdmin["Các chức năng điều hành và thống kê toàn học viện"]
        A1["Quản lý danh mục lĩnh vực, từ điển kỹ năng và chương trình đào tạo gốc"]
        A2["Mở đợt khai giảng mới, phân công giảng viên và kiểm soát xung đột lịch dạy"]
        A3["Quản lý tài khoản học viên, giảng viên và ghi danh bổ sung khi cần"]
        A4["Đối soát giao dịch chuyển khoản SePay và cấp hoặc thu hồi chứng chỉ số"]
        A5["Điều chỉnh động ngưỡng điểm đạt, quy tắc giám sát thi, thông tin VietQR và FAQ"]
        A6["Xem thống kê quy mô lớp, phổ điểm, tỷ lệ hoàn thành, bỏ học và tiến độ theo tuần"]
        A7["Xem thống kê lượng câu hỏi gửi tới AI, chủ đề được hỏi nhiều và hiệu quả nhắc học"]
    end

    Adm --> A1 & A2 & A3 & A4 & A5 & A6 & A7
```

---

## 3. Thiết kế lớp dịch vụ liên tầng (Class Diagram)

Ở tầng mã nguồn, Backend không viết dồn toàn bộ xử lý vào các tệp định tuyến HTTP mà tách thành các lớp dịch vụ miền rõ ràng trong `apps/api/src/integrations/` và `apps/api/src/config/`. Các dịch vụ này dùng chung bộ thông số quy chế học vụ động (`AcademicPolicyStore`) và giao tiếp với các lớp mô hình phía Python (`apps/ai-service/src/`) thông qua lớp cầu nối `AiServiceClient` có tích hợp cơ chế tự động chuyển sang địa chỉ dự phòng khi kết nối chính gặp sự cố.

```mermaid
classDiagram
    class AcademicPolicyStore {
        +sessionQuizPassPct int
        +finalExamPassPct int
        +requiredSessionCompletionPct int
        +proctoringFlagRiskThreshold int
        +proctoringRiskWeights Map
        +getAcademicCompletionPolicy() Policy
        +updateAcademicCompletionPolicy(patch) Policy
    }

    class CourseRecommendationService {
        +syncUserProfileGoalEmbedding(accountId) void
        +recordLearnerInteraction(event) Result
        +getPersonalizedCourseRecommendations(accountId, topK) RecommendationList
    }

    class LearningAnalyticsService {
        +evaluateDropoutRiskDeterministic(features) DropoutRiskEvaluation
        +computeBatchEnrollmentRiskSnapshots(params) Map
        +recomputeAndPersistCohortEnrollmentRisk(accountId, cohortId) DropoutRiskEvaluation
        +attributeReminderActedForStudent(params) AttributionResult
        +getPersonalizedStudyPlan(accountId) PersonalizedStudyPlanResponse
    }

    class StudyReminderService {
        +diagnoseEnrollmentStudyState(enrollmentId) EnrollmentStudyDiagnosis
        +dispatchAiStudyReminderForEnrollment(enrollmentId) DispatchResult
        +runAutomatedStudyReminderSweep(options) SweepSummary
    }

    class AcademyAnalyticsService {
        +inferTechnicalTopicVi(rawText, fallback) string
        +buildScoreBuckets(scores) BucketList
        +buildAcademyAnalyticsReport(params) AcademyAnalyticsReportDto
    }

    class AssessmentGradingEngine {
        +computeProgressiveSkillMastery(eloIrtInput) MasteryDelta
        +computeWeightedCohortScorePct(attempts, totalSessions) number
        +gradeAndRecordAssessmentSubmission(params) SubmissionResult
    }

    class AiServiceClient {
        -primaryUrl string
        -fallbackUrl string
        -circuitState string
        +askAdvisor(payload) AdvisorReply
        +askSessionTutor(payload) TutorReply
        +recommendCourses(payload) RecommendationReply
        +scoreEnrollmentsDropoutRisk(batch) RiskPredictionList
        +generateQuizDraft(payload) McqDraftList
        +parseCvPdf(pdfBase64) CvStructuredJson
        +screenCv(cv, jd, level) CvGateResult
    }

    class HybridRagEnginePy {
        +retrieve_hybrid_rrf(query, course_filter, visibility) ChunkList
        +rerank_cross_encoder(query, candidates) RankedChunks
        +route_epistemic_confidence(max_score) ConfidenceZone
        +synthesize_grounded_answer(query, chunks, history) GroundedAnswer
    }

    class CourseRecommenderPy {
        +extract_learner_profile_features(learner) LearnerFeatures
        +compute_hybrid_course_score(learner, course) CourseScore
        +rank_courses(learner, catalog, top_k) RankedCourses
    }

    class DropoutRiskModelPy {
        +classify_risk_level(score) RiskLevel
        +evaluate_dropout_risk(features) RiskOutput
    }

    class CareerAndProctoringPy {
        +extract_two_column_pdf_pymupdf(pdf_bytes) StructuredResume
        +evaluate_interview_turn(turn_text) TurnEvaluation
        +analyze_exam_frame_mediapipe_yolo(jpeg_bytes, track_state) ProctoringVerdict
    }

    CourseRecommendationService --> AiServiceClient : gọi xếp hạng khóa học
    LearningAnalyticsService --> AiServiceClient : gọi chấm mức độ rủi ro bỏ học
    LearningAnalyticsService --> AcademicPolicyStore : đọc ngưỡng quy chế hiện hành
    LearningAnalyticsService --> CourseRecommendationService : ghi nhận tương tác sau nhắc học
    StudyReminderService --> LearningAnalyticsService : cập nhật trạng thái rủi ro của học viên
    AssessmentGradingEngine --> AcademicPolicyStore : đối chiếu điểm chuẩn và điều kiện tốt nghiệp
    AssessmentGradingEngine --> LearningAnalyticsService : cập nhật tiến độ và hiệu quả nhắc học
    AcademyAnalyticsService --> LearningAnalyticsService : tổng hợp chỉ số rủi ro toàn học viện

    AiServiceClient ..> HybridRagEnginePy : HTTP Internal Advisor and Tutor
    AiServiceClient ..> CourseRecommenderPy : HTTP Internal Course Recommendation
    AiServiceClient ..> DropoutRiskModelPy : HTTP Internal Dropout Analytics
    AiServiceClient ..> CareerAndProctoringPy : HTTP and WS Proctoring Bridge
```

---

## 4. Thiết kế cơ sở dữ liệu quan hệ và kho vector (ERD 33 bảng)

Toàn bộ dữ liệu giao dịch, học liệu, lịch sử tương tác và vector nhúng đều được lưu trữ thống nhất trên **PostgreSQL 16** kết hợp tiện ích mở rộng **`pgvector`**. Việc đặt dữ liệu quan hệ (`enrollments`, `courses`, `class_sessions`) nằm cùng một hệ quản trị cơ sở dữ liệu với bảng vector (`knowledge_chunks`) giúp các truy vấn tìm kiếm ngữ nghĩa có thể kết hợp trực tiếp với điều kiện kiểm tra quyền ghi danh bằng phép `JOIN` chuẩn ACID, loại bỏ nguy cơ lệch đồng bộ dữ liệu so với khi tách sang một Vector DB rời bên ngoài.

Lược đồ gồm **33 bảng** được chia thành hai sơ đồ dưới đây để thuận tiện theo dõi:
- **Phần A (22 bảng):** Quản lý tài khoản, hồ sơ người học/giảng viên, cấu trúc khóa học – đợt học – buổi học, đơn hàng VietQR, ghi danh, tiến độ xem bài, bài kiểm tra trắc nghiệm, giám sát thi và chứng chỉ số.
- **Phần B (11 bảng):** Quản lý các đoạn tri thức vector phục vụ RAG, nhật ký hành vi tương tác của người học, trạng thái thành thạo từng kỹ năng, phiên hội thoại với AI, diễn đàn hỏi đáp theo mốc giây video, thông báo nhắc học, phiên phỏng vấn thử và bảng cấu hình hệ thống.

### 4.1. Sơ đồ ERD Phần A — Tài khoản, Đào tạo, Thanh toán, Khảo thí và Chứng chỉ (22 bảng)

```mermaid
erDiagram
    ACCOUNTS ||--o{ ACCOUNT_IDENTITIES : "liên kết OAuth"
    ACCOUNTS ||--o| USER_PROFILES : "hồ sơ cá nhân"
    ACCOUNTS ||--o| INSTRUCTOR_PROFILES : "hồ sơ giảng viên"
    CATEGORIES ||--o{ CATEGORIES : "danh mục cha"
    CATEGORIES ||--o{ SKILLS : "nhóm kỹ năng"
    CATEGORIES ||--o{ COURSES : "phân loại"
    COURSES ||--o{ COURSE_SKILLS : "gắn kỹ năng"
    SKILLS ||--o{ COURSE_SKILLS : "đầu vào / đầu ra"
    COURSES ||--o{ COHORTS : "mở đợt học"
    ACCOUNTS ||--o{ COHORTS : "giảng viên phụ trách"
    COHORTS ||--o{ CLASS_SESSIONS : "gồm các buổi học"
    CLASS_SESSIONS ||--o{ SESSION_ATTACHMENTS : "tài liệu đính kèm"
    CLASS_SESSIONS ||--o{ SESSION_SUBTITLES : "phụ đề bài giảng"
    ACCOUNTS ||--o{ ORDERS : "tạo đơn đăng ký"
    COHORTS ||--o{ ORDERS : "đăng ký vào lớp"
    ORDERS |o--o{ PAYMENT_TRANSACTIONS : "biến động SePay"
    ACCOUNTS ||--o{ ENROLLMENTS : "theo học"
    COHORTS ||--o{ ENROLLMENTS : "danh sách lớp"
    ORDERS |o--o| ENROLLMENTS : "kích hoạt nhập học"
    ENROLLMENTS ||--o| CERTIFICATES : "cấp chứng chỉ"
    CLASS_SESSIONS ||--o{ SESSION_PROGRESS : "tiến độ buổi học"
    ACCOUNTS ||--o{ SESSION_PROGRESS : "theo dõi xem bài"
    COHORTS ||--o{ COURSE_REVIEWS : "đánh giá khóa học"
    COHORTS ||--o{ ASSESSMENTS : "bài kiểm tra & thi"
    CLASS_SESSIONS |o--o| ASSESSMENTS : "bài tập cuối buổi"
    ASSESSMENTS ||--o{ ASSESSMENT_ITEMS : "câu hỏi trắc nghiệm"
    SKILLS ||--o{ ASSESSMENT_ITEMS : "đo lường kỹ năng"
    ASSESSMENTS ||--o{ ASSESSMENT_ATTEMPTS : "lượt làm bài"
    ACCOUNTS ||--o{ ASSESSMENT_ATTEMPTS : "nộp bài"
    ASSESSMENT_ATTEMPTS ||--o{ SUBMISSION_ANSWERS : "chi tiết đáp án chọn"
    ASSESSMENT_ITEMS ||--o{ SUBMISSION_ANSWERS : "chấm theo câu hỏi"
    ASSESSMENT_ATTEMPTS ||--o{ PROCTORING_EVENTS : "cảnh báo giám sát thi"

    ACCOUNTS {
        bigserial id PK
        citext email UK
        text password_hash
        account_role role
        account_status status
        timestamptz last_login_at
    }
    USER_PROFILES {
        bigint account_id PK
        varchar full_name
        text career_goal
        vector_1024 goal_embedding
        vector_512 face_embedding
        jsonb cv_parsed_data
        int interview_credits
    }
    INSTRUCTOR_PROFILES {
        bigint account_id PK
        varchar headline
        varchar organization
        smallint years_of_experience
        text expertise_summary_md
        jsonb social_links
    }
    COURSES {
        bigserial id PK
        int category_id FK
        varchar title
        varchar slug UK
        smallint difficulty_level
        jsonb syllabus_template
        course_status status
        vector_1024 embedding
        tsvector search_tsv
    }
    COHORTS {
        bigserial id PK
        bigint course_id FK
        varchar code UK
        bigint instructor_id FK
        varchar curriculum_version
        bigint tuition_vnd
        int max_seats
        int enrolled_count
        date start_date
        date end_date
        jsonb schedule_slots
        cohort_status status
    }
    CLASS_SESSIONS {
        bigserial id PK
        bigint cohort_id FK
        bigint instructor_id FK
        smallint session_order
        varchar title
        timestamptz scheduled_start
        timestamptz scheduled_end
        session_status status
        text video_r2_key
        int duration_seconds
    }
    ORDERS {
        bigserial id PK
        varchar order_code UK
        bigint account_id FK
        bigint cohort_id FK
        bigint amount_vnd
        order_status status
        timestamptz paid_at
    }
    PAYMENT_TRANSACTIONS {
        bigserial id PK
        bigint order_id FK
        varchar gateway_txn_id UK
        bigint amount_vnd
        varchar match_status
        jsonb raw_payload
    }
    ENROLLMENTS {
        bigserial id PK
        bigint account_id FK
        bigint cohort_id FK
        enrollment_status status
        boolean final_exam_passed
        real dropout_risk_score
        varchar risk_level
        timestamptz last_reminded_at
    }
    SESSION_PROGRESS {
        bigint account_id PK
        bigint session_id PK
        int last_position_sec
        int max_watched_sec
        boolean is_completed
        timestamptz last_activity_at
    }
    ASSESSMENTS {
        bigserial id PK
        bigint cohort_id FK
        bigint session_id FK
        assessment_purpose purpose
        smallint pass_score_pct
        assessment_status status
    }
    ASSESSMENT_ATTEMPTS {
        bigserial id PK
        bigint assessment_id FK
        bigint account_id FK
        numeric score_pct
        boolean is_passed
        jsonb remedial_recommendations
        integrity_verdict integrity_status
    }
    CERTIFICATES {
        bigserial id PK
        bigint enrollment_id FK
        varchar certificate_code UK
        varchar hmac_signature
        timestamptz revoked_at
    }
```

### 4.2. Sơ đồ ERD Phần B — Kho tri thức RAG, Lịch sử tương tác, Kỹ năng, Hỏi đáp AI và Thông báo (11 bảng)

```mermaid
erDiagram
    COURSES |o--o{ KNOWLEDGE_CHUNKS : "học liệu khóa học"
    COHORTS |o--o{ KNOWLEDGE_CHUNKS : "phạm vi đợt học"
    CLASS_SESSIONS |o--o{ KNOWLEDGE_CHUNKS : "phụ đề gắn mốc giây"
    SESSION_ATTACHMENTS |o--o{ KNOWLEDGE_CHUNKS : "tài liệu gắn số trang"

    ACCOUNTS |o--o{ LEARNER_INTERACTIONS : "ghi nhận hoạt động"
    COURSES |o--o{ LEARNER_INTERACTIONS : "mức quan tâm khóa học"
    COHORTS |o--o{ LEARNER_INTERACTIONS : "hoạt động trong lớp"
    CLASS_SESSIONS |o--o{ LEARNER_INTERACTIONS : "xem video / làm bài / hỏi AI"

    ACCOUNTS ||--o{ STUDENT_SKILL_STATES : "năng lực hiện tại"
    SKILLS ||--o{ STUDENT_SKILL_STATES : "điểm thành thạo 0..100"

    ACCOUNTS ||--o{ CHAT_SESSIONS : "phiên hội thoại AI"
    COHORTS |o--o{ CHAT_SESSIONS : "ngữ cảnh lớp học"
    CLASS_SESSIONS |o--o{ CHAT_SESSIONS : "trợ giảng buổi học"
    CHAT_SESSIONS ||--o{ CHAT_MESSAGES : "lịch sử câu hỏi & trích dẫn"

    CLASS_SESSIONS ||--o{ DISCUSSION_THREADS : "thảo luận theo mốc video"
    ACCOUNTS ||--o{ DISCUSSION_THREADS : "đặt câu hỏi"
    DISCUSSION_THREADS ||--o{ DISCUSSION_POSTS : "phản hồi & xác nhận"

    ACCOUNTS ||--o{ NOTIFICATIONS : "nhận thông báo & nhắc học"
    ACCOUNTS ||--o{ MOCK_INTERVIEWS : "luyện phỏng vấn 2 vòng"

    KNOWLEDGE_CHUNKS {
        bigserial id PK
        chunk_visibility visibility
        bigint course_id FK
        bigint cohort_id FK
        bigint session_id FK
        varchar source_type
        text content
        int start_sec
        int end_sec
        int page_number
        vector_1024 embedding
        tsvector search_tsv
    }
    LEARNER_INTERACTIONS {
        bigserial id PK
        bigint account_id FK
        varchar interaction_type
        bigint course_id FK
        bigint cohort_id FK
        bigint session_id FK
        text query_text
        real weight
        jsonb metadata
        timestamptz created_at
    }
    STUDENT_SKILL_STATES {
        bigint account_id PK
        int skill_id PK
        real mastery_score
        int evidence_count
        real trend
        timestamptz updated_at
    }
    CHAT_SESSIONS {
        bigserial id PK
        uuid public_id UK
        bigint account_id FK
        varchar scope
        bigint cohort_id FK
        bigint session_id FK
    }
    CHAT_MESSAGES {
        bigserial id PK
        bigint chat_session_id FK
        varchar role
        text content
        varchar detected_topic
        jsonb citations
        int latency_ms
    }
    NOTIFICATIONS {
        bigserial id PK
        bigint recipient_id FK
        varchar type
        varchar title
        text body
        jsonb metadata
        boolean is_read
        timestamptz read_at
        timestamptz acted_at
    }
    MOCK_INTERVIEWS {
        bigserial id PK
        bigint account_id FK
        varchar target_level
        varchar target_role
        jsonb cv_screening_result
        jsonb transcript_log
        jsonb evaluation_report
        mock_interview_status status
    }
    SYSTEM_SETTINGS {
        varchar setting_key PK
        text setting_value
        boolean is_public
        timestamptz updated_at
    }
```

---

## 5. Kiến trúc dịch vụ AI và quy trình truy xuất tri thức (RAG Pipeline)

### 5.1. Tổ chức bên trong dịch vụ AI (`apps/ai-service`)

Dịch vụ AI được thiết kế sao cho có thể chạy ổn định ngay cả trên máy chủ không có card đồ họa mạnh. Các tác vụ nhúng câu hỏi, xếp hạng lại văn bản, phát hiện khuôn mặt và nhận diện vật thể đều chạy cục bộ qua `ONNX Runtime` (tự động nhận diện GPU nếu có, hoặc hạ xuống CPU đa luồng). Riêng bước tổng hợp câu trả lời tự nhiên được điều phối qua `LLMGateway` với cơ chế tách riêng nhóm khóa API cho từng nghiệp vụ (Tư vấn, Trợ giảng, Sinh câu hỏi, Phỏng vấn, Giám sát thi), tự động xoay vòng khóa khi chạm giới hạn tần suất (`HTTP 429`) và chuyển sang nhà cung cấp dự phòng khi cần.

```mermaid
flowchart TB
    subgraph Routers["Các nhóm cổng giao tiếp nội bộ FastAPI (src/api/routes/*)"]
        R1["rag_chat.py\n(Tư vấn khóa học & Trợ giảng bài học)"]
        R2["recommendation_ai.py\n(Xếp hạng gợi ý khóa học)"]
        R3["analytics_ai.py\n(Đánh giá mức độ rủi ro bỏ học)"]
        R4["grading_ai.py\n(Sinh đề trắc nghiệm nháp từ bài giảng)"]
        R5["career_ai.py\n(Trích xuất CV PDF & Phỏng vấn 2 vòng)"]
        R6["proctoring_ai.py & media_ai.py\n(Phân tích khung hình thi & Nhận dạng lời giảng)"]
    end

    subgraph CoreInfra["Tầng hạ tầng dùng chung (src/core/*)"]
        Sec["security.py\n(Kiểm tra khóa nội bộ X-Internal-Key)"]
        Gateway["llm_gateway.py\n(Tách nhóm khóa API theo miền nghiệp vụ,\nxoay vòng chống nghẽn 429, dự phòng Gemini/Groq & lưu đệm)"]
        Registry["model_registry.py\n(Quản lý vòng đời mô hình ONNX trên GPU/CPU)"]
        PgPool["db.py\n(Hồ kết nối bất đồng bộ asyncpg tới PostgreSQL)"]
    end

    subgraph LocalModels["Các mô hình xử lý cục bộ và thuật toán chấm điểm"]
        M_Emb["Mô hình nhúng đa ngữ MiniLM-L12-v2 ONNX\n(Chuẩn hóa sang vector 1024 chiều)"]
        M_Rerank["Mô hình xếp hạng chéo Cross-Encoder\n(ms-marco-MiniLM-L-6-v2 ONNX)"]
        M_Whisper["Faster-Whisper kết hợp bộ lọc tiếng nói\nvà từ điển thuật ngữ chuyên ngành của khóa học"]
        M_CV["MediaPipe 478 điểm mốc khuôn mặt\n+ YOLO ONNX + Theo vết liên tục qua các khung hình"]
        M_Pdf["Bộ đọc bố cục 2 chiều PyMuPDF\n(Khôi phục thứ tự đọc CV 2 cột)"]
        M_Stat["Các mô hình tính điểm có giải thích\n(Gợi ý khóa học 4 yếu tố & Đánh giá rủi ro bỏ học 4 đặc trưng)"]
    end

    subgraph EvalSuite["Bộ kịch bản đánh giá thực nghiệm độc lập (evals/*)"]
        Evals["Tập dữ liệu kiểm chuẩn cho 6 bài toán:\nTruy xuất RAG · Gợi ý khóa học · Cảnh báo bỏ học\nTrích xuất CV & Phỏng vấn · Nhận dạng lời giảng · Giám sát thi"]
    end

    Sec --> R1 & R2 & R3 & R4 & R5 & R6
    R1 --> M_Emb & M_Rerank & PgPool & Gateway
    R2 --> M_Emb & M_Stat
    R3 --> M_Stat
    R4 --> Gateway & M_Emb
    R5 --> M_Pdf & Gateway & M_Whisper
    R6 --> M_CV & M_Whisper & Gateway
    Registry --> M_Emb & M_Rerank & M_Whisper & M_CV
    Evals -.->|"Đo lường độ chính xác định kỳ"| LocalModels
```

### 5.2. Quy trình chuẩn hóa học liệu và hỏi đáp bám sát nguồn tài liệu (Hybrid RAG)

Để trợ lý học tập trả lời chính xác các thuật ngữ lập trình tiếng Anh xen lẫn câu hỏi tiếng Việt và không bịa đặt thông tin nằm ngoài bài giảng, quy trình RAG được triển khai qua ba giai đoạn rõ ràng:

1. **Thu thập và chuẩn hóa học liệu:** Lời giảng từ video buổi học được chuyển thành văn bản kèm mốc thời gian rồi gom thành từng đoạn trượt khoảng 48 giây (`start_sec`, `end_sec`); tài liệu PDF được bóc tách theo từng trang (`page_number`); đề cương khóa học và câu hỏi thường gặp được gắn nhãn công khai (`PUBLIC`). Mỗi đoạn văn bản đồng thời được tính vector ngữ nghĩa 1024 chiều và cột chỉ mục từ khóa `tsvector`.
2. **Kiểm soát quyền truy cập và tìm kiếm lai hai nhánh:** Khi người học gửi câu hỏi, hệ thống kiểm tra dấu hiệu tấn công câu lệnh (Prompt Injection) và giới hạn phạm vi tìm kiếm ngay tại câu truy vấn SQL: trợ lý tư vấn ngoài trang chủ chỉ được đọc các đoạn `PUBLIC`, trong khi trợ giảng trong lớp chỉ được đọc học liệu của khóa học mà học viên đó đã đăng ký. Hai nhánh tìm kiếm theo ngữ nghĩa vector (`pgvector HNSW`) và theo từ khóa chính xác (`GIN tsvector`) chạy song song, hợp nhất kết quả bằng công thức `Reciprocal Rank Fusion (RRF)`, ưu tiên các đoạn nằm gần thời điểm video học viên đang dừng, sau đó chấm điểm lại bằng mô hình `Cross-Encoder` để lấy ra các đoạn sát nghĩa nhất.
3. **Kiểm định độ tin cậy của bằng chứng trước khi sinh câu trả lời:** Dựa vào điểm tương đồng của đoạn tài liệu tốt nhất sau khi xếp hạng lại, hệ thống chia thành ba cách phản hồi:
   - *Đủ bằng chứng trực tiếp trong bài giảng:* Trả lời thẳng vào trọng tâm dựa hoàn toàn trên tài liệu truy xuất được.
   - *Có khái niệm liên quan nhưng tài liệu bài giảng chỉ đề cập ngắn gọn:* Giải thích dựa trên phần có trong bài và ghi chú rõ phần nào là kiến thức chuyên môn bổ trợ thêm để học viên không nhầm lẫn khi ôn thi.
   - *Không tìm thấy thông tin trong học liệu của khóa:* Thông báo rõ nội dung này chưa xuất hiện trong bài giảng hiện tại thay vì tự suy diễn câu trả lời.

```mermaid
flowchart LR
    subgraph Ingestion["1. Chuẩn hóa và đánh chỉ mục học liệu"]
        SrcVid["Video bài giảng MP4\n(Cloudflare R2)"] --> Whisper["Nhận dạng lời giảng Faster-Whisper\nkèm từ điển thuật ngữ môn học"]
        Whisper --> Win48["Chia đoạn theo cửa sổ 48 giây\n(Lưu start_sec, end_sec)"]
        SrcPdf["Tài liệu Slide PDF"] --> PyMu["Tách văn bản theo bố cục trang\n(Lưu page_number)"]
        SrcFaq["Đề cương khóa học\n& Câu hỏi thường gặp"] --> FaqChunk["Tạo đoạn thông tin công khai\n(visibility = PUBLIC)"]
        Win48 & PyMu & FaqChunk --> Emb1024["Sinh vector 1024 chiều\nvà chỉ mục từ khóa tsvector"]
        Emb1024 --> Store[("Bảng knowledge_chunks\n(Chỉ mục HNSW + GIN)")]
    end

    subgraph Retrieval["2. Phân quyền dữ liệu và truy xuất lai hai giai đoạn"]
        UserQ["Câu hỏi của học viên\n+ Giây video đang dừng\n+ 4 lượt hội thoại gần nhất"] --> Shield["Bộ lọc an toàn câu lệnh\nvà phạm vi chủ đề học tập"]
        Shield -->|"Không hợp lệ"| Refuse0["Từ chối trả lời lịch sự"]
        Shield -->|"Hợp lệ"| Entitle["Lọc cứng phạm vi tài liệu theo quyền:\n- Tư vấn chung: chỉ lấy đoạn PUBLIC\n- Trợ giảng lớp: chỉ lấy khóa đã ghi danh"]
        Entitle --> Dense["Tìm kiếm ngữ nghĩa Vector\n(pgvector HNSW Top-20)"]
        Entitle --> Lexical["Tìm kiếm từ khóa chính xác\n(Full-Text Search GIN)"]
        Store --> Dense & Lexical
        Dense & Lexical --> RRF["Hợp nhất thứ hạng RRF\nvà cộng điểm lân cận mốc video"]
        RRF --> Rerank["Chấm điểm xếp hạng lại\n(Cross-Encoder Top-5)"]
    end

    subgraph Generation["3. Kiểm định bằng chứng và sinh câu trả lời kèm trích dẫn"]
        Rerank --> ZoneRouter{"Đánh giá độ tin cậy\ncủa đoạn tài liệu tốt nhất"}
        ZoneRouter -->|"Độ khớp cao"| Z1["Tổng hợp câu trả lời\nbám sát hoàn toàn học liệu"]
        ZoneRouter -->|"Độ khớp trung bình"| Z2["Giải thích kèm chú thích rõ\nphần kiến thức mở rộng ngoài slide"]
        ZoneRouter -->|"Không đủ căn cứ"| Z3["Thông báo nội dung chưa có\ntrong tài liệu khóa học"]
        Z1 & Z2 --> LlmGen["Gọi LLM kèm mức độ thành thạo\nkỹ năng hiện tại của học viên"]
        LlmGen --> Cite["Trả lời định dạng Markdown\nkèm nút bấm [Phút:Giây] & [Trang PDF]"]
    end
```

---

## 6. Cơ chế thu thập dữ liệu và cá nhân hóa trải nghiệm học tập

Thay vì để các tính năng AI hoạt động rời rạc như những công cụ hỏi đáp độc lập, hệ thống duy trì một hồ sơ trạng thái học tập liên tục được cập nhật sau mỗi thao tác của học viên. Mỗi lượt tìm kiếm khóa học, cập nhật CV, xem bài giảng, nộp bài kiểm tra hay hỏi trợ giảng đều để lại dữ liệu cấu trúc trong cơ sở dữ liệu, từ đó điều chỉnh ngược lại nội dung hiển thị cho chính học viên đó ở các bước tiếp theo:

```mermaid
flowchart TB
    Learner(["Học viên"])

    subgraph Touchpoints["Các hoạt động thường ngày của học viên trên hệ thống"]
        TP1["Tìm kiếm, xem chi tiết khóa học\nvà trao đổi với trợ lý tư vấn"]
        TP2["Cập nhật mục tiêu nghề nghiệp\nvà tải lên hồ sơ CV cá nhân"]
        TP3["Xem video bài giảng và đặt câu hỏi\ncho trợ giảng tại đoạn chưa hiểu"]
        TP4["Làm bài kiểm tra cuối mỗi buổi học\nvà thi tổng kết cuối khóa"]
        TP5["Nhận thông báo / email nhắc học\nvà quay trở lại hoàn thành bài"]
        TP6["Luyện phỏng vấn thử bằng giọng nói\ntheo vị trí công việc mong muốn"]
    end

    subgraph LearnerState["Dữ liệu đặc trưng người học được cập nhật liên tục"]
        FS_Log[("Nhật ký tương tác (learner_interactions)\nLưu hành vi tìm kiếm, xem khóa học,\ntiến độ xem video, làm bài, hỏi AI")]
        FS_Goal[("Hồ sơ & Mục tiêu (user_profiles)\nLưu vector mục tiêu nghề nghiệp 1024 chiều\nvà danh sách kỹ năng trích xuất từ CV")]
        FS_Skill[("Năng lực kỹ năng (student_skill_states)\nLưu điểm thành thạo từ 0 đến 100\ncho từng kỹ năng qua các lần kiểm tra")]
        FS_Risk[("Trạng thái theo học (enrollments)\nLưu tỷ lệ rủi ro bỏ học, mức cảnh báo\nvà nguyên nhân gây chững tiến độ")]
        FS_Notif[("Lịch sử nhắc nhở (notifications)\nTheo dõi thời điểm đã đọc và thời điểm\nhọc viên thực sự quay lại học trong 48 giờ")]
    end

    subgraph PersonalizedOutputs["Các hỗ trợ cá nhân hóa phản hồi lại cho người học và giảng viên"]
        Out1["Danh sách khóa học gợi ý sát trình độ\n(Ưu tiên khóa bù đúng kỹ năng còn thiếu\nvà phù hợp điều kiện tiên quyết)"]
        Out2["Cách giải thích của trợ giảng AI\n(Điều chỉnh độ chi tiết theo mức nắm vững\nkỹ năng hiện tại của người học)"]
        Out3["Kế hoạch học tập & ôn tập hôm nay\n(Chỉ ra đúng câu làm sai, kỹ năng yếu,\nđoạn video cần xem lại và bài học kế tiếp)"]
        Out4["Nhắc nhở học tập đúng thời điểm\n(Gửi thông báo Web & Email khi học viên chững lại;\nbáo nguyên nhân cụ thể cho giảng viên lớp)"]
    end

    Learner --> TP1 & TP2 & TP3 & TP4 & TP5 & TP6

    TP1 --> FS_Log
    TP2 --> FS_Goal & FS_Log
    TP3 --> FS_Log & FS_Risk & FS_Notif
    TP4 --> FS_Skill & FS_Log & FS_Risk & FS_Notif
    TP5 --> FS_Notif & FS_Log
    FS_Goal & FS_Skill --> TP6

    FS_Log & FS_Goal & FS_Skill --> Out1
    FS_Skill --> Out2
    FS_Skill & FS_Risk --> Out3
    FS_Risk & FS_Notif --> Out4

    Out1 & Out2 & Out3 & Out4 -->|"Cập nhật trực tiếp trên giao diện học tập"| Learner
```

---

## 7. Các luồng xử lý nghiệp vụ chính (Sequence & State Diagrams)

### 7.1. Đăng ký đợt học và đối soát thanh toán tự động qua VietQR – SePay

Khi học viên chọn một đợt khai giảng còn chỗ, hệ thống tạo đơn hàng ở trạng thái `PENDING` với mã đơn duy nhất (ví dụ `ET20268891`) và sinh mã **VietQR** chứa sẵn số tài khoản nhận, số tiền chính xác cùng nội dung chuyển khoản bắt buộc là mã đơn. Ngay khi học viên quét mã thanh toán trên ứng dụng ngân hàng, dịch vụ SePay gửi thông báo biến động số dư về cổng Webhook của Backend. Hệ thống khóa dòng đơn hàng trong giao dịch cơ sở dữ liệu (`SELECT ... FOR UPDATE`), kiểm tra khớp số tiền, chuyển đơn sang `PAID`, đồng thời kích hoạt quyền vào lớp học và cộng lượt luyện phỏng vấn đi kèm khóa học. Mọi giao dịch chuyển sai nội dung hoặc lệch số tiền vẫn được ghi nhận đầy đủ vào bảng `payment_transactions` để quản trị viên tra cứu và xử lý đối soát trên cổng quản trị.

```mermaid
sequenceDiagram
    autonumber
    actor Stu as Học viên
    participant Web as Giao diện Web (:3000)
    participant API as Backend API (:4000)
    participant DB as PostgreSQL 16
    participant Bank as Ngân hàng & SePay

    Stu->>Web: Chọn đợt khai giảng và bấm Đăng ký học
    Web->>API: POST /api/v1/orders (cohortId, idempotencyKey)
    API->>DB: Kiểm tra chỉ tiêu lớp và đọc cấu hình tài khoản nhận VietQR
    API->>DB: Tạo bản ghi orders (order_code = ET2026xxxx, status = PENDING)
    API-->>Web: Trả thông tin mã VietQR, số tiền và thời gian giữ đơn
    Web-->>Stu: Hiển thị mã QR thanh toán và tự động kiểm tra trạng thái đơn

    Stu->>Bank: Quét mã VietQR chuyển khoản qua ứng dụng ngân hàng
    Bank->>API: POST /api/v1/webhooks/sepay (Khóa xác thực, nội dung, số tiền)
    API->>DB: Bắt đầu Transaction & Khóa bản ghi đơn hàng (FOR UPDATE)
    alt Khớp mã đơn hàng và đủ số tiền học phí
        API->>DB: Cập nhật orders.status = PAID, paid_at = NOW()
        API->>DB: Ghi payment_transactions (match_status = MATCHED)
        API->>DB: Tạo bản ghi enrollments (status = ACTIVE)
        API->>DB: Tăng sĩ số lớp (cohorts.enrolled_count + 1) & Cộng lượt phỏng vấn
        API->>DB: Xác nhận Transaction (COMMIT)
    else Sai mã đơn hoặc chuyển thiếu tiền
        API->>DB: Ghi payment_transactions (UNMATCHED_ORDER / AMOUNT_MISMATCH)
        API->>DB: Lưu nhật ký giao dịch để quản trị viên đối soát thủ công
    end
    API-->>Bank: Phản hồi HTTP 200 OK
    Web->>API: GET /api/v1/orders/:orderCode/status
    API-->>Web: Trạng thái PAID kèm thông tin biên lai điện tử
    Web-->>Stu: Chuyển sang màn hình nhập học thành công và mở thẳng vào lớp
```

**Vòng đời trạng thái từ đơn đăng ký đến khi cấp chứng chỉ tốt nghiệp:**

```mermaid
stateDiagram-v2
    [*] --> ORDER_PENDING : Học viên tạo đơn đăng ký lớp
    ORDER_PENDING --> ORDER_EXPIRED : Quá hạn giữ chỗ chưa thanh toán
    ORDER_PENDING --> ORDER_CANCELED : Học viên chủ động hủy đơn
    ORDER_PENDING --> ORDER_PAID : Webhook SePay xác nhận đủ học phí
    ORDER_PAID --> ENROLLMENT_ACTIVE : Mở quyền truy cập lớp học tự động
    ENROLLMENT_ACTIVE --> ENROLLMENT_COMPLETED : Hoàn thành đủ số buổi quy định & Đạt kỳ thi cuối khóa hợp lệ
    ENROLLMENT_ACTIVE --> ENROLLMENT_REVOKED : Rút hồ sơ hoặc bảo lưu theo quyết định quản trị
    ENROLLMENT_COMPLETED --> CERTIFICATE_ISSUED : Ký xác thực HMAC-SHA256 & Cấp mã QR tra cứu công khai
```

---

### 7.2. Gợi ý khóa học cá nhân hóa theo mục tiêu và khoảng trống kỹ năng

Khi người học truy cập trang danh mục khóa học hoặc bảng điều khiển cá nhân, hệ thống tổng hợp mục tiêu nghề nghiệp, các kỹ năng đã có (từ kết quả kiểm tra trên học viện và từ hồ sơ CV đã tải lên) cùng lịch sử tìm kiếm, xem khóa học trong 30 ngày gần nhất. Dịch vụ AI chấm điểm từng khóa học chưa đăng ký dựa trên sự kết hợp của bốn yếu tố: mức độ tương đồng ngữ nghĩa với mục tiêu học tập, tỷ lệ kỹ năng đầu ra giúp lấp đầy phần năng lực người học còn thiếu, mức độ đáp ứng kiến thức tiên quyết (tránh gợi ý khóa chuyên sâu vượt cấp cho người mới bắt đầu) và mức độ quan tâm thể hiện qua hành vi gần đây. Kết quả trả về luôn đi kèm lời giải thích cụ thể vì sao khóa học đó phù hợp và đợt khai giảng gần nhất đang mở đăng ký.

```mermaid
sequenceDiagram
    autonumber
    actor Stu as Học viên
    participant Web as Giao diện Web (/courses, /app)
    participant API as Backend API (:4000)
    participant DB as PostgreSQL + pgvector
    participant AI as Dịch vụ AI (:8000)

    Stu->>Web: Mở trang Danh mục khóa học hoặc Góc học tập
    Web->>API: GET /api/v1/me/recommendations/courses?topK=4
    API->>DB: Đọc hồ sơ mục tiêu, CV, điểm kỹ năng hiện có, khóa đã học và lịch sử tương tác 30 ngày
    API->>AI: POST /api/v1/ai/recommendations/courses (Hồ sơ người học & Danh mục khóa học)
    AI->>AI: Tính độ khớp ngữ nghĩa giữa mục tiêu cá nhân và nội dung khóa học (trọng số 0.40)
    AI->>AI: Tính tỷ lệ kỹ năng chuẩn đầu ra mà người học chưa thành thạo (trọng số 0.25)
    AI->>AI: Kiểm tra mức sẵn sàng về kiến thức tiên quyết và độ khó phù hợp (trọng số 0.20)
    AI->>AI: Tính mức độ quan tâm từ lịch sử tìm kiếm, xem chi tiết gần đây (trọng số 0.15)
    AI-->>API: Danh sách khóa học xếp hạng cao nhất kèm phân rã điểm và lời giải thích
    API->>DB: Ghép thông tin đợt khai giảng gần nhất còn chỉ tiêu của từng khóa
    API-->>Web: Trả danh sách khóa học gợi ý hoàn chỉnh
    Web-->>Stu: Hiển thị thẻ khóa học gợi ý cùng lý do phù hợp
    Stu->>Web: Nhấp xem chi tiết một khóa học trong danh sách gợi ý
    Web->>API: POST /api/v1/interactions/track (RECOMMENDATION_CLICK)
    API->>DB: Lưu sự kiện tương tác vào bảng learner_interactions
```

---

### 7.3. Hỏi đáp trợ lý tư vấn khóa học và trợ giảng bài giảng gắn mốc thời gian

Hệ thống cung cấp hai chế độ hỏi đáp tách biệt phạm vi dữ liệu: trợ lý tư vấn ngoài cổng thông tin chỉ truy xuất thông tin đề cương, lịch khai giảng và chính sách học vụ công khai; trong khi trợ giảng bên trong phòng học video nhận kèm mã buổi học và vị trí giây video học viên đang xem (`currentVideoSec`). Khi học viên bấm vào một nút trích dẫn dạng `[09:00]` trong câu trả lời của trợ giảng, trình phát video trên giao diện lập tức tua tới đúng giây thứ 540 của bài giảng để học viên đối chiếu trực tiếp lời giảng gốc của giảng viên. Mỗi câu hỏi gửi tới cả hai trợ lý đều được tự động phân loại chủ đề kỹ thuật nhằm phục vụ thống kê các phần kiến thức học viên hay thắc mắc nhất.

```mermaid
sequenceDiagram
    autonumber
    actor Stu as Học viên
    participant Web as Phòng học Video
    participant API as Backend API (:4000)
    participant AI as Dịch vụ AI (:8000)
    participant DB as PostgreSQL + pgvector
    participant LLM as Mô hình ngôn ngữ (Gemini / Groq)

    Stu->>Web: Tạm dừng bài giảng ở giây 540 và gửi câu hỏi về nội dung đang nghe
    Web->>API: POST /api/v1/ai/tutor/ask (sessionId, question, currentVideoSec = 540)
    API->>DB: Kiểm tra quyền ghi danh hợp lệ vào lớp + Đọc điểm kỹ năng & 4 tin nhắn gần nhất
    alt Tài khoản chưa ghi danh vào đợt học này
        API-->>Web: Từ chối truy cập (HTTP 403)
    else Đã ghi danh hợp lệ
        API->>AI: POST /api/v1/ai/tutor/ask (Câu hỏi, danh sách khóa được phép đọc, hồ sơ năng lực)
        AI->>AI: Kiểm tra an toàn nội dung câu hỏi
        AI->>DB: Truy xuất lai pgvector HNSW Cosine + GIN tsvector FTS trong phạm vi khóa học
        AI->>AI: Hợp nhất RRF + Xếp hạng lại Cross-Encoder + Kiểm định độ tin cậy bằng chứng
        AI->>LLM: Tổng hợp lời giải thích kèm mốc thời gian video và số trang tài liệu
        LLM-->>AI: Câu trả lời Markdown và danh sách trích dẫn nguồn
        AI-->>API: Trả nội dung giải thích và tọa độ trích dẫn (jumpSec, pageNumber)
        API->>DB: Lưu câu hỏi và câu trả lời vào chat_sessions, chat_messages kèm chủ đề kỹ thuật
        API->>DB: Ghi nhận hoạt động hỏi bài vào learner_interactions
        API-->>Web: Hiển thị câu trả lời kèm các nút trích dẫn [09:00] và [Tài liệu trang X]
        Stu->>Web: Bấm vào nút trích dẫn [09:00]
        Web->>Web: Tua trình phát video tới đúng mốc 540 giây
    end
```

---

### 7.4. Vận hành phòng học trực tuyến và tự động số hóa bản ghi bài giảng

Đến giờ lên lớp, khi giảng viên mở kết nối âm thanh hoặc chia sẻ màn hình, phòng học tự động chuyển sang trạng thái đang diễn ra (`LIVE`) và thông báo tức thì tới màn hình của toàn bộ học viên trong lớp qua luồng `SSE`. Nếu buổi học có mời chuyên gia bên ngoài tham gia chia sẻ, giảng viên có thể tạo đường dẫn khách mời tạm thời để chuyên gia vào thẳng phòng học WebRTC mà không cần tạo tài khoản trên hệ thống. Khi buổi dạy kết thúc và bản ghi MP4 được xuất lên Cloudflare R2, tiến trình xử lý nền tự động tải âm thanh về nhận dạng phụ đề tiếng Việt/thuật ngữ chuyên ngành, đồng thời cắt thành các đoạn tri thức gắn mốc giây nạp vào bảng `knowledge_chunks` để trợ giảng AI sẵn sàng phục vụ học viên xem lại bài.

```mermaid
sequenceDiagram
    autonumber
    actor Inst as Giảng viên
    actor Stu as Học viên / Khách mời
    participant Web as Giao diện Phòng học Live
    participant API as Backend API (:4000)
    participant LK as LiveKit Cloud SFU
    participant R2 as Cloudflare R2
    participant Worker as Tiến trình xử lý âm thanh
    participant DB as PostgreSQL + pgvector

    Inst->>Web: Bật Camera, Micro hoặc Chia sẻ màn hình bắt đầu buổi dạy
    Web->>API: POST /api/v1/live/sessions/:id/media-sync
    API->>DB: Cập nhật trạng thái buổi học sang LIVE
    API-->>Web: Phát tín hiệu SSE thông báo phòng học đã bắt đầu cho cả lớp
    Stu->>API: Yêu cầu tham gia phòng học (Tài khoản học viên hoặc Link khách mời)
    API-->>Stu: Cấp mã kết nối LiveKit JWT tương ứng đúng quyền phát biểu / theo dõi
    Inst->>LK: Truyền luồng hình ảnh, âm thanh bài giảng và bật ghi hình buổi học
    LK-->>Stu: Phân phối luồng nghe nhìn thời gian thực độ trễ thấp

    Note over Inst,R2: Kết thúc buổi dạy — Lưu trữ bản ghi và cập nhật kho tri thức AI
    LK->>API: Gửi Webhook hoàn tất xuất tệp ghi hình MP4 lên Cloudflare R2
    API->>DB: Lưu đường dẫn video_r2_key và chuyển buổi học sang REPLAY_READY
    API-->>Web: Phát tín hiệu SSE chuyển giao diện sang chế độ xem lại bản ghi
    Worker->>R2: Tải luồng âm thanh của bản ghi buổi học
    Worker->>Worker: Chạy Faster-Whisper tách phụ đề .vtt và gom đoạn ngữ nghĩa 48 giây
    Worker->>DB: Lưu phụ đề vào session_subtitles và nhúng vector vào knowledge_chunks
```

---

### 7.5. Kiểm tra trắc nghiệm, giám sát thi cuối khóa qua webcam và cấp chứng chỉ số

Để đảm bảo tính minh bạch trong đánh giá, hệ thống tách bạch hoàn toàn dữ liệu đề bài gửi xuống trình duyệt (tuyệt đối không trả về đáp án đúng hay lời giải khi học viên đang làm bài). Trong kỳ thi cuối khóa, trình duyệt gửi khung hình webcam định kỳ 250ms/lần qua kết nối WebSocket sang bộ phân tích thị giác máy tính để kiểm tra hướng nhìn, số lượng khuôn mặt và các vật dụng bị cấm (điện thoại, tài liệu giấy, tai nghe). Điểm cảnh báo được cộng dồn theo bộ trọng số động do quản trị viên cấu hình.

Khi học viên bấm nộp bài, hệ thống chấm điểm tức thì trong một giao dịch cơ sở dữ liệu, cập nhật điểm thành thạo từng kỹ năng liên quan, đồng thời tự động tra cứu đoạn video bài giảng tương ứng với từng câu trả lời sai để học viên xem lại. Nếu học viên đạt ngưỡng điểm quy chế và ca thi không vượt ngưỡng cảnh báo gian lận (`CLEAN`), chứng chỉ tốt nghiệp được ký số `HMAC-SHA256` và phát hành ngay; ngược lại, các bài thi có tổng điểm bất thường cao (`FLAGGED`) sẽ tạm hoãn công nhận để giảng viên xem lại ảnh chụp bằng chứng trước khi đưa ra quyết định cuối cùng.

```mermaid
sequenceDiagram
    autonumber
    actor Stu as Học viên
    participant Web as Phòng thi trực tuyến
    participant API as Backend API & WS Bridge
    participant AI as Dịch vụ Thị giác máy tính
    participant DB as PostgreSQL 16

    Stu->>Web: Mở bài thi cuối khóa (sau khi đã hoàn thành đủ số buổi học theo quy chế)
    Web->>API: GET /api/v1/assessments/:id (Chỉ nhận nội dung câu hỏi và 4 lựa chọn A-B-C-D)
    Web->>API: Thiết lập kết nối WebSocket /ws/proctoring kèm JWT
    loop Mỗi 250ms trong suốt thời gian làm bài
        Web->>API: Truyền khung hình webcam nén JPEG và sự kiện chuyển tab trình duyệt
        API->>AI: Chuyển tiếp khung hình qua cầu nối nội bộ
        AI->>AI: Phân tích hướng nhìn, số người trong khung hình (MediaPipe) và vật thể cấm (YOLO)
        AI-->>API: Trả kết quả phát hiện vi phạm và độ tin cậy
        API->>DB: Nhân trọng số quy chế động, ghi nhật ký proctoring_events & cộng điểm rủi ro ca thi
        API-->>Web: Phản hồi trạng thái nhắc nhở trực tiếp trên màn hình phòng thi
    end

    Stu->>Web: Hoàn thành bài làm và bấm Nộp bài
    Web->>API: POST /api/v1/assessments/:id/submit
    API->>DB: Bắt đầu Transaction chấm thi
    API->>API: Đối chiếu đáp án, tính điểm và tìm mốc giây bài giảng cho từng câu làm sai
    API->>DB: Lưu kết quả lượt thi, chi tiết từng câu và danh sách đoạn video cần ôn lại
    API->>DB: Cập nhật điểm thành thạo kỹ năng vào bảng student_skill_states
    alt Đạt điểm chuẩn quy định VÀ Ca thi hợp lệ (CLEAN)
        API->>DB: Chuyển trạng thái ghi danh sang COMPLETED, final_exam_passed = TRUE
        API->>DB: Tạo chữ ký HMAC-SHA256, phát hành chứng chỉ vào bảng certificates
    else Điểm cảnh báo vượt ngưỡng giám sát (FLAGGED)
        API->>DB: Giữ trạng thái chờ hậu kiểm để giảng viên xem xét bằng chứng ảnh tại /teach
    end
    API->>DB: Xác nhận Transaction (COMMIT)
    API->>DB: Ghi nhận tương tác nộp bài, đối chiếu nhắc học 48h & cập nhật lại chỉ số rủi ro bỏ học
    API-->>Web: Hiển thị kết quả điểm, biến động kỹ năng, hướng dẫn ôn câu sai & thông tin chứng chỉ
```

---

### 7.6. Theo dõi tiến độ, phát hiện sớm nguy cơ bỏ học và nhắc học tự động

Định kỳ hoặc theo yêu cầu từ giảng viên, hệ thống đánh giá tình trạng theo học của từng học viên đang hoạt động dựa trên bốn khía cạnh thực tế: mức độ chậm tiến độ so với số buổi đã có bản ghi của lớp, số ngày liên tiếp không phát sinh hoạt động học tập, tỷ lệ trượt hoặc điểm thấp ở các bài kiểm tra cuối buổi, và tình trạng mở video bài giảng nhưng bỏ dở giữa chừng. Cách tiếp cận này giúp phân biệt rõ học viên thực sự đang tụt lại với học viên thuộc các lớp mới khai giảng chưa có nhiều buổi học, đồng thời xuất ra nguyên nhân cụ thể bằng tiếng Việt để giảng viên nắm bắt ngay trên bảng theo dõi lớp.

Đối với những học viên có dấu hiệu chững lại (và nằm ngoài khung giờ nghỉ đêm cũng như đã qua thời gian giãn cách giữa hai lần nhắc), hệ thống tự động soạn thông điệp động viên sát với bài học đang dang dở, gửi đồng thời lên chuông thông báo Web và qua Email. Khi học viên nhấp vào thông báo hoặc chủ động quay lại xem bài giảng, nộp bài kiểm tra trong vòng 48 giờ tiếp theo, hệ thống tự động ghi nhận thông báo nhắc học đó đã phát huy tác dụng (`acted_at`), giúp đo lường chính xác hiệu quả thực tế của cơ chế đồng hành tự động.

```mermaid
sequenceDiagram
    autonumber
    participant Cron as Bộ quét định kỳ / Giảng viên
    participant API as Backend API (:4000)
    participant AI as Dịch vụ Phân tích (:8000)
    participant DB as PostgreSQL 16
    participant Mail as Gmail SMTP
    actor Stu as Học viên

    Cron->>API: Kích hoạt đợt rà soát tiến độ học viên đang theo học
    API->>DB: Tổng hợp số buổi đã mở của lớp, ngày học gần nhất, kết quả kiểm tra & thời lượng xem video
    API->>AI: POST /api/v1/ai/analytics/dropout-risk (Bộ đặc trưng tiến độ & tương tác của học viên)
    AI-->>API: Điểm nguy cơ bỏ học (0..1), phân nhóm mức độ (Thấp/Trung bình/Cao) và danh sách nguyên nhân
    API->>DB: Lưu điểm rủi ro và mức cảnh báo mới vào bảng enrollments

    alt Học viên cần được nhắc nhở & Thỏa điều kiện khung giờ gửi, thời gian giãn cách
        API->>API: Xác định nút thắt hiện tại (đang trượt Quiz, bỏ dở video, chậm buổi học...) & soạn lời nhắc
        API->>DB: Tạo thông báo nhắc học trong bảng notifications & cập nhật thời điểm nhắc gần nhất
        API->>Mail: Gửi Email nhắc học cá nhân hóa kèm liên kết mở thẳng bài học đang dang dở
    end

    Note over Stu,DB: Ghi nhận phản hồi khi học viên quay lại học tập
    alt Học viên bấm trực tiếp vào thông báo nhắc học trên giao diện Web
        Stu->>API: POST /api/v1/me/notifications/:id/act
        API->>DB: Đánh dấu đã đọc, cập nhật acted_at = NOW() và lưu nhật ký tương tác
    else Học viên đọc Email rồi tự vào xem tiếp video hoặc nộp bài kiểm tra trong vòng 48 giờ
        Stu->>API: Cập nhật tiến độ xem bài hoặc nộp bài kiểm tra
        API->>DB: Tự động ghi nhận acted_at = NOW() cho lời nhắc trong 48h gần nhất & tính lại mức rủi ro
    end

    Stu->>API: GET /api/v1/me/study-recommendations
    API->>DB: Tổng hợp các câu làm sai, kỹ năng dưới ngưỡng nắm vững, video đang xem dở & buổi học kế tiếp
    API-->>Stu: Trả danh sách việc nên làm hôm nay gắn kèm mốc phút-giây video & trang tài liệu cần đọc lại
```

---

### 7.7. Trích xuất hồ sơ CV và luyện phỏng vấn giọng nói theo mô tả công việc

Để hỗ trợ học viên chuẩn bị ứng tuyển sau khóa học, phân hệ nghề nghiệp cho phép tải lên tệp CV PDF cá nhân. Bộ phân tích sử dụng `PyMuPDF` đọc tọa độ khối văn bản hai chiều nhằm khôi phục đúng thứ tự đọc của các mẫu CV chia hai cột phổ biến, sau đó bóc tách trung thực các thông tin thực tế có trong hồ sơ (thông tin liên hệ, kỹ năng chuyên môn, dự án, kinh nghiệm làm việc, học vấn, chứng chỉ).

Quy trình luyện phỏng vấn diễn ra qua hai vòng tách biệt:
- **Vòng 1 (Rà soát hồ sơ miễn phí):** Đối chiếu hồ sơ CV và các kỹ năng học viên đã tích lũy được trên học viện với bản mô tả công việc (JD) và cấp bậc ứng tuyển, chỉ ra những yêu cầu đã đáp ứng, phần kỹ năng còn thiếu và cách chỉnh sửa cách trình bày CV.
- **Vòng 2 (Phỏng vấn vấn đáp 1-1 bằng giọng nói):** Khi học viên bắt đầu vào phòng phỏng vấn chuyên sâu, trợ lý đóng vai người phỏng vấn đặt câu hỏi bằng giọng nói (`edge-tts` có xử lý chuẩn hóa cách đọc các từ viết tắt công nghệ thông tin), lắng nghe câu trả lời và đặt câu hỏi xoáy sâu tiếp theo dựa trên nội dung thực chất học viên vừa trình bày. Lượt phỏng vấn (`interview_credits`) chỉ bị trừ một lần duy nhất khi phiên phỏng vấn hoàn tất và xuất báo cáo tổng kết.

```mermaid
sequenceDiagram
    autonumber
    actor Stu as Học viên
    participant Web as Giao diện Hồ sơ & Phỏng vấn
    participant API as Backend API (:4000)
    participant AI as Dịch vụ Career AI (:8000)
    participant DB as PostgreSQL 16

    Stu->>Web: Tải lên tệp CV cá nhân định dạng PDF
    Web->>API: POST /api/v1/me/cv/upload
    API->>AI: POST /api/v1/ai/cv/parse (Dữ liệu tệp PDF)
    AI->>AI: Khôi phục bố cục hai cột bằng PyMuPDF và bóc tách các mục thông tin thực có trong CV
    AI-->>API: Dữ liệu hồ sơ có cấu trúc (Liên hệ, Kỹ năng, Dự án, Kinh nghiệm, Học vấn, Chứng chỉ)
    API->>DB: Lưu cv_parsed_data vào user_profiles và cập nhật lại vector mục tiêu nghề nghiệp

    Note over Stu,DB: Vòng 1 — Đánh giá độ khớp CV với mô tả công việc (Không tốn lượt phỏng vấn)
    Stu->>Web: Chọn vị trí, cấp bậc ứng tuyển và dán nội dung tuyển dụng (JD)
    Web->>API: POST /api/v1/interviews/screen-cv
    API->>AI: POST /api/v1/ai/mock-interviews/round1-cv-defense (Dữ liệu CV + Điểm kỹ năng + JD)
    AI-->>API: Tỷ lệ phù hợp, kết quả qua vòng hồ sơ, kỹ năng còn thiếu và gợi ý cải thiện CV
    API->>DB: Tạo phiên mock_interviews ở trạng thái CV_SCREENING
    API-->>Web: Hiển thị nhận xét chi tiết Vòng 1

    Note over Stu,DB: Vòng 2 — Phỏng vấn chuyên môn bằng giọng nói 1-1
    Stu->>API: POST /api/v1/interviews/:id/start (Kiểm tra tài khoản còn lượt phỏng vấn)
    API-->>Web: Khởi tạo câu hỏi mở đầu và luồng âm thanh giọng đọc tự nhiên
    loop Qua từng lượt hỏi đáp chuyên môn
        Stu->>API: POST /api/v1/interviews/:id/turn (Câu trả lời giọng nói / văn bản của học viên)
        API->>AI: Đánh giá chiều sâu kiến thức, tính trung thực và sinh câu hỏi đào sâu kế tiếp
        AI-->>API: Nhận xét lượt trả lời + Câu hỏi tiếp theo
    end
    Stu->>API: POST /api/v1/interviews/:id/complete
    API->>DB: Lưu báo cáo đánh giá tổng hợp, chuyển trạng thái COMPLETED & trừ 1 lượt phỏng vấn
    API-->>Web: Hiển thị bảng đánh giá năng lực phỏng vấn chi tiết
```

---

### 7.8. Quản lý giảng dạy, cấu hình quy chế động và tổng hợp báo cáo thống kê

Ở phía vận hành đào tạo, giảng viên có thể chủ động cập nhật hồ sơ chuyên môn, khởi tạo khóa học mới kèm khung chương trình các buổi học (hệ thống tự động nhúng vector ngữ nghĩa và đưa thông tin khóa học vào kho tri thức tư vấn), cũng như yêu cầu AI soạn thảo bộ câu hỏi trắc nghiệm từ nội dung từng buổi dạy để rà soát trước khi xuất bản cho lớp làm bài.

Ở phía quản trị học viện, toàn bộ ngưỡng điểm qua bài kiểm tra, điểm đỗ kỳ thi cuối khóa, tỷ lệ buổi học bắt buộc, ngưỡng gắn cờ gian lận webcam, thông tin tài khoản nhận học phí VietQR và bộ câu hỏi thường gặp đều được lưu trữ động trong bảng `system_settings`, cho phép điều chỉnh trực tiếp trên giao diện `/admin/policy` mà không cần can thiệp mã nguồn hay khởi động lại máy chủ. Bảng tổng quan quản trị cũng tổng hợp đầy đủ các chỉ số vận hành từ quy mô học viên, phân bố điểm số, tỷ lệ hoàn thành/bỏ học, tiến độ theo thời gian cho đến lưu lượng câu hỏi gửi tới AI, các chủ đề được hỏi nhiều và tỷ lệ học viên quay lại học sau khi nhận nhắc nhở.

```mermaid
sequenceDiagram
    autonumber
    actor Inst as Giảng viên
    actor Adm as Quản trị viên
    participant API as Backend API (:4000)
    participant AI as Dịch vụ AI (:8000)
    participant DB as PostgreSQL + pgvector

    Inst->>API: PUT /api/v1/teach/profile (Cập nhật chức danh, đơn vị công tác, kinh nghiệm, tiểu sử)
    API->>DB: Lưu thông tin vào user_profiles & instructor_profiles (hiển thị đồng bộ trên trang khóa học)

    Inst->>API: POST /api/v1/teach/courses (Tạo khóa học mới, đề cương bài học & mở lớp khai giảng đầu tiên)
    API->>DB: Lưu courses kèm vector 1024 chiều, gắn kỹ năng, tạo đoạn tri thức PUBLIC, mở cohort & các buổi học

    Inst->>API: POST /api/v1/teach/sessions/:sessionId/generate-quiz
    API->>AI: POST /api/v1/ai/assessments/generate-quiz (Dựa trên lời giảng và tài liệu của buổi học)
    AI-->>API: Danh sách câu hỏi trắc nghiệm 4 lựa chọn kèm lời giải thích và mốc thời gian bài giảng
    API->>DB: Lưu bộ đề ở trạng thái bản nháp (DRAFT) để giảng viên kiểm duyệt trước khi mở cho lớp

    Adm->>API: PUT /api/v1/admin/academic-policy (Điều chỉnh quy chế điểm đạt, trọng số giám sát thi, VietQR, FAQ)
    API->>DB: Cập nhật bảng system_settings & tự động đồng bộ lại kho tri thức cho các mục FAQ thay đổi

    Adm->>API: GET /api/v1/admin/overview
    API->>DB: Truy vấn dữ liệu đào tạo, điểm số, tiến độ, hội thoại AI và thông báo nhắc học toàn học viện
    API->>API: Tổng hợp báo cáo thống kê đa chiều cho khóa học và hiệu quả hoạt động của trợ lý AI
    API-->>Adm: Trả dữ liệu hiển thị cho 3 bảng phân tích (Tăng trưởng & Học phí · Chất lượng Khóa học · Phân tích AI)
```

---

## 8. Cấu trúc không gian giao diện và luồng điều hướng người dùng

Giao diện ứng dụng Web được thiết kế theo hướng phân tách rõ ngữ cảnh sử dụng thông qua lớp kiểm soát truy cập `RoleAccessGuard` tại `App.tsx`. Khi đăng nhập bằng tài khoản giảng viên hoặc quản trị viên, hệ thống đưa người dùng vào thẳng cổng làm việc chuyên biệt với thanh điều hướng dọc bên trái, tách rời hoàn toàn khỏi các trang học tập của học viên:

1. **Không gian công khai và đăng ký học:** Sử dụng thanh điều hướng ngang phía trên, tập trung vào việc giới thiệu chương trình đào tạo, tra cứu thông tin khóa học, hỏi đáp tư vấn lộ trình, xác thực chứng chỉ bằng mã QR và thực hiện thanh toán học phí qua VietQR.
2. **Góc học tập của học viên (`/app/*`):** Bố cục bảng điều khiển cá nhân giúp học viên nhìn thấy ngay việc cần làm trong ngày, danh sách nội dung cần ôn tập lại, các lớp đang theo học, biểu đồ tiến độ kỹ năng, công cụ quản lý CV và phòng luyện phỏng vấn.
3. **Không gian phòng học và khảo thí tập trung:** Khi bước vào buổi học trực tuyến, phòng xem lại video bài giảng hoặc phòng làm bài thi có giám sát webcam, các thanh điều hướng chung được thu gọn để nhường toàn bộ diện tích màn hình cho video bài giảng, khung tương tác trợ giảng AI hoặc đề bài kiểm tra.
4. **Cổng giảng viên (`/teach/*`) và Cổng quản trị (`/admin/*`):** Hai bàn làm việc chuyên môn dành riêng cho đội ngũ giảng dạy và ban điều hành học viện để quản lý học liệu, theo dõi học viên, đối soát tài chính, tinh chỉnh quy chế và đọc báo cáo thống kê.

```mermaid
flowchart TD
    Entry(["Người dùng truy cập ứng dụng Web (:3000)"]) --> Router{"Bộ định tuyến & Kiểm tra vai trò\n(AppRouter + RoleAccessGuard)"}

    subgraph Space1["1. Không gian công khai & Ghi danh"]
        P_Home["Trang chủ giới thiệu học viện (/)"]
        P_Catalog["Danh mục khóa học & Gợi ý phù hợp (/courses)"]
        P_Detail["Chi tiết chương trình & Chọn đợt khai giảng (/courses/:slug)"]
        P_Advisor["Trợ lý tư vấn lộ trình học tập (/advisor)"]
        P_About["Thông tin học viện & Câu hỏi thường gặp (/about)"]
        P_Verify["Cổng tra cứu & xác thực chứng chỉ số (/verify/:code)"]
        P_Auth["Đăng nhập, Đăng ký & Thiết lập hồ sơ ban đầu (/login, /register, /onboarding)"]
        P_Checkout["Thanh toán chuyển khoản VietQR tự động (/checkout/:cohortCode)"]
    end

    subgraph Space2["2. Góc học tập của học viên (STUDENT)"]
        S_Today["Bảng điều khiển hôm nay (/app)\nKế hoạch ôn tập cá nhân & Khóa học gợi ý"]
        S_Cohorts["Danh sách lớp đang học (/app/cohorts)\nvà Không gian chi tiết từng lớp (/app/cohorts/:cohortId)"]
        S_Progress["Theo dõi tiến độ & Bản đồ kỹ năng (/app/progress)\nkèm hướng dẫn xem lại phần kiến thức hổng"]
        S_Profile["Quản lý hồ sơ năng lực & Trích xuất CV (/app/profile-cv)"]
        S_Interview["Phòng luyện phỏng vấn giọng nói 2 vòng (/app/mock-interview)"]
        S_Cert["Chứng chỉ đã cấp & Lịch sử biên lai học phí (/app/certificates)"]
        S_Setting["Thiết lập tài khoản & Ảnh khuôn mặt đối chiếu thi (/app/settings)"]
    end

    subgraph Space3["3. Không gian học tập & Khảo thí toàn màn hình"]
        C_Live["Phòng học trực tuyến LiveKit + SSE (/live/:sessionId & /live/guest)"]
        C_Video["Phòng xem lại bài giảng & Hỏi trợ giảng AI (/app/cohorts/:cId/sessions/:sId)"]
        C_Quiz["Phòng làm bài kiểm tra trắc nghiệm & Xem giải thích (/app/assessments/:id)"]
        C_Exam["Phòng thi cuối khóa có giám sát webcam (/app/exams/:id/proctored)"]
    end

    subgraph Space4["4. Cổng giảng dạy & Cổng điều hành học viện"]
        T_Portal["Cổng Giảng viên (/teach/*)\n- Lịch dạy trong ngày (/teach)\n- Quản lý lớp dạy, khóa học & đề cương (/teach/cohorts)\n- Theo dõi tiến độ học viên & Nhắc học (/teach/students)\n- Thống kê kết quả lớp học (/teach/analytics)\n- Giải đáp thảo luận bài giảng (/teach/discussions)\n- Hậu kiểm bằng chứng ca thi (/teach/schedule)\n- Hồ sơ chuyên môn giảng viên (/teach/profile)"]
        A_Portal["Cổng Quản trị viên (/admin/*)\n- Báo cáo tổng quan đào tạo, tài chính & AI (/admin)\n- Quản lý chương trình đào tạo gốc (/admin/courses)\n- Mở đợt khai giảng chống trùng lịch (/admin/cohorts)\n- Quản lý tài khoản người dùng (/admin/users)\n- Đối soát giao dịch VietQR & Cấp chứng chỉ (/admin/finance)\n- Cấu hình quy chế học vụ & hệ thống động (/admin/policy)"]
    end

    Router -->|"Khách / Công khai"| Space1
    P_Detail --> P_Checkout
    P_Checkout -->|"Xác nhận thanh toán thành công"| S_Cohorts
    Router -->|"Học viên (STUDENT)"| Space2
    S_Today & S_Cohorts & S_Progress --> Space3
    Router -->|"Giảng viên (INSTRUCTOR)"| T_Portal
    T_Portal -->|"Bắt đầu ca dạy trực tuyến"| C_Live
    Router -->|"Quản trị viên (ADMIN)"| A_Portal
```
