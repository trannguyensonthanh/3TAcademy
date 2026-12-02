# Chất lượng câu trả lời Advisor và Tutor của Edutech

Ngày 02/12/2026. Thử nghiệm trên 12 tình huống tiếng Việt có nguồn cố định. Hai cấu hình đạt **35/36** ở phép chấm tự động. Dữ liệu hiện tại chưa cho thấy tăng temperature từ 0,2 lên 0,5 cải thiện chất lượng.

## Lỗi đã sửa và cách xác minh

| Tình huống | Hành vi sau sửa |
|---|---|
| Người học đã biết Python và muốn học xử lý dữ liệu | Trên Express localhost, đường AI service trả khóa Kỹ sư Dữ liệu Hiện đại, mã lớp trong lời tư vấn và mã trên thẻ cùng là **DATA-PIPE-2026-K01**, cohort ID **5**. Tại thời điểm kiểm tra, catalog ghi học phí **10.000 đ** và ngày khai giảng **2026-12-05**. |
| Lời tư vấn, thẻ và nút ghi danh | Một bản ghi khóa/lớp cung cấp tên khóa, mã, học phí, ngày và đích ghi danh. Express chuyển tiếp lựa chọn từ Python. Nhánh Node dự phòng cũng dựng lời đáp và thẻ từ cùng một lựa chọn. Với câu hỏi về mục tiêu, Python có thể dùng LLM ghép hai trích đoạn đã kiểm tra từ câu hỏi và mô tả khóa để giải thích. |
| Dữ liệu tuyển sinh thay đổi | Test đổi học phí và ngày trong catalog. Học phí 0 được giữ là miễn phí. Giá thiếu hiện “chưa có thông tin”. Chỉ lớp mở ghi danh mới có thẻ. |
| Thiếu nguồn sau khi tìm lại | Advisor trả INSUFFICIENT_EVIDENCE khi bằng chứng vẫn yếu. Trường có thật trong catalog có thể trả trực tiếp. Nếu xác định được lớp nhưng thiếu giá hoặc ngày được hỏi, bot báo phần còn thiếu. |
| PDF hoặc video thiếu metadata | Tài liệu có thể được trích dẫn bằng nhãn chữ. Chỉ transcript đúng buổi có thời gian mới tạo nút tua. Giây 0 thực được giữ. Khi nạp mới văn bản thiếu thông tin trang, worker giữ giá trị trống. |
| Vị trí xem và nguồn trích dẫn | Phép đo ban đầu bắt được câu “Đoạn giảng bắt đầu ở giây 0” dù nguồn thiếu timestamp. Đã bỏ mốc mặc định khỏi câu hỏi đưa cho LLM, đồng thời phân biệt rõ vị trí phát và mốc nguồn. Hai cấu hình đều đạt ở cả ba lần chạy ca này trong phép đo cuối. |

Không ghi lại lịch sử chat cũ hay suy ngược metadata đã mất của học liệu cũ. Phạm vi kiểm tra trực tiếp là API phát triển localhost. Hành vi cấp quyền tài khoản và giao dịch ghi danh không nằm trong thử nghiệm này.

## Thiết kế phép đo

A dùng temperature 0,2 và B dùng 0,5. Model sinh được cố định ở qwen/qwen3.8-27b qua Groq. Mỗi câu được hỏi ba lần ở mỗi cấu hình, tổng cộng **72 câu trả lời thật**, ghép thành **36 cặp**. Runner giữ cố định nguồn, câu hỏi, model, prompt sản phẩm và giới hạn đầu ra, đổi thứ tự A/B giữa các ca và lần lặp. Nó gọi node sinh câu trả lời đang dùng trong dự án với truy xuất đã được cố định. Các ca gồm sáu câu Tutor và sáu câu Advisor. Việc chọn lớp, chuẩn hóa dữ kiện và quyết định guardrail có bộ hồi quy riêng.

Mỗi ca có các ý cần xuất hiện, mẫu phát biểu cần tránh và số liệu được nguồn hỗ trợ. Một lượt đạt khi văn bản đầu ra đáp ứng cả ba điều kiện. Ví dụ, nguồn quy định hoàn thành dự án và tham gia ít nhất 80% số buổi. Thiếu ý dự án hoặc thay 80% bằng 100% làm lượt đó trượt. Số thứ tự danh sách, số lượng mục liệt kê khớp thực tế và metadata đã biết được tách khỏi các con số cần kiểm tra. Cách chấm này bắt được một số lỗi cụ thể. Nó có thể bỏ sót câu đảo nghĩa hoặc cách diễn đạt mới.

| Kết quả | A · 0,2 | B · 0,5 |
|---|---:|---:|
| Đạt chuẩn | 35/36 | 35/36 |
| Tỷ lệ đạt | 97,2% | 97,2% |
| Thắng theo cặp | 1 | 1 |
| Hòa | 34 cặp | 34 cặp |

Cả hai lần trượt đều ở câu cosine, mỗi cấu hình trượt ở một lượt khác nhau. Model bổ sung “gần 1” trong khi nguồn fixture chỉ nói giá trị cao hơn biểu thị hai vector cùng hướng hơn. Đây là một chi tiết toán học đúng nhưng vượt dữ kiện của phép chấm bám nguồn. Chênh lệch tỷ lệ đạt là **0 điểm phần trăm**. Khi gộp ba lần lặp theo từng câu hỏi, không có ca nào nghiêng về một cấu hình.

Một giám khảo riêng dùng openai/gpt-oss-120b ở temperature 0, chấm mù **12 cặp của lượt đầu**. Giám khảo nhận câu hỏi, nguồn và hai đáp án X/Y. Vị trí X/Y được đảo giữa các ca. Mỗi kết luận phải kèm trích đoạn khớp nguyên văn nguồn. Giám khảo chọn A một lần ở câu RRF và hòa 11 lần. Đánh giá ngữ nghĩa này bổ sung cho các ràng buộc cứng. Hai cách chấm đều chưa cho thấy lợi thế của B; quy mô 12 câu cũng chưa đủ để suy rộng ra mọi câu hỏi của học viên.

## Dùng phép đo cho lần chỉnh sau

Chạy từ thư mục apps/ai-service trên Windows. Mỗi ví dụ ghi ra tệp riêng. Khóa Groq lấy từ môi trường hoặc cấu hình dự án.

~~~powershell
# So sánh temperature, 12 câu x 3 lần x 2 cấu hình
.\.venv\Scripts\python.exe -m evals.rag.answer_ab --temperature-a 0.2 --temperature-b 0.5 --repeats 3 --output evals/reports/temperature_trial.json

# So sánh một thay đổi prompt, giữ nguyên temperature
.\.venv\Scripts\python.exe -m evals.rag.answer_ab --temperature-a 0.2 --temperature-b 0.2 --instruction-b "Nêu ý có bằng chứng trước và chỉ rõ phần học liệu chưa xác nhận." --repeats 3 --output evals/reports/prompt_trial.json

# Chấm mù các đáp án của lần lặp đầu
.\.venv\Scripts\python.exe -m evals.rag.answer_judge evals/reports/prompt_trial.json --repeat 1 --output evals/reports/prompt_judge.json
~~~

Dùng --resume cùng các tham số nếu nhà cung cấp giới hạn tốc độ. Runner dùng lại các câu đã sinh khi fixture, model, cấu hình và hash prompt khớp. Dùng --rescore với --output trỏ tới báo cáo có sẵn để chấm lại bằng quy tắc mà không phát sinh lượt gọi. Các cặp thiếu phản hồi bị loại khỏi so sánh và được thể hiện qua số cặp hoàn tất so với kế hoạch.

**Cách quyết định.** Trước hết kiểm tra các lỗi nghiêm trọng như gợi ý sai lớp, sai giá hoặc timestamp thiếu căn cứ. Sau đó xem số cặp thắng, thua, hòa, nhóm câu bị lùi và mức độ lặp lại trên những câu hỏi khác nhau. Một cấu hình đáng đưa vào sử dụng khi nó sửa lỗi mục tiêu một cách ổn định và vẫn vượt qua các ca hồi quy quan trọng. Khi hai cấu hình ngang nhau như trong lần này, giữ thiết lập đang chạy. Nếu thay model chính của sản phẩm, cần đo lại trên chính model triển khai.

[72 câu trả lời và điểm từng lượt](rag_answers_ab_vi.json) · [Nhận xét chấm mù](rag_answers_judge_vi.json) · [Câu hỏi, nguồn và tiêu chí](../rag/datasets/answer_cases_vi.jsonl) · [Runner A/B](../rag/answer_ab.py)
