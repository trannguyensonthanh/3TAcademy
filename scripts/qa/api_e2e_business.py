"""
Kịch bản E2E nghiệp vụ cho phần mềm 3T Academy (không cần AI Service).
Yêu cầu: đã chạy dev:infra + db:migrate + db:seed và API đang chạy ở cổng 4000.
Chạy:  python3 scripts/qa/api_e2e_business.py
Lưu ý: script GHI dữ liệu (tạo đơn, nộp bài...). Chạy lại `npm --prefix apps/api run db:seed` để làm sạch.
"""
import json, sys, time, subprocess, urllib.request, urllib.error

B = "http://localhost:4000/api/v1"
RESULTS = []


def req(method, path, token=None, body=None, headers=None, base=B):
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    h.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(base + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=20) as resp:
            raw = resp.read().decode()
            code = resp.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode(); code = e.code
    try:
        return code, json.loads(raw) if raw else None
    except json.JSONDecodeError:
        return code, raw


def check(name, cond, detail=""):
    RESULTS.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  -> {str(detail)[:300]}"))


def sql(q):
    out = subprocess.run(["docker", "exec", "edutech-postgres-dev", "psql", "-U", "edutech_user", "-d",
                          "edutech_db", "-tAc", q], capture_output=True, text=True)
    return out.stdout.strip()


def login(email):
    c, b = req("POST", "/auth/login", body={"email": email, "password": "123456"})
    assert c == 200, (email, c, b)
    return b["accessToken"]


AN, MAI, NAM = login("an.student@3t.edu.vn"), login("mai.student@3t.edu.vn"), login("nam.student@3t.edu.vn")
KHOA, HA, ADMIN = login("khoa.instructor@3t.edu.vn"), login("ha.instructor@3t.edu.vn"), login("admin@3t.edu.vn")

# ---------------------------------------------------------------- A. Mua khoá + thanh toán SePay
print("\n== A. Order + SePay payment flow (Nam buys cohort 3)")
seats_before = int(sql("select enrolled_count from cohorts where id=3"))
key = f"e2e-{int(time.time())}"
c, o1 = req("POST", "/orders", NAM, {"cohortId": 3, "idempotencyKey": key})
check("create order -> 2xx", c in (200, 201), (c, o1))
code = (o1 or {}).get("orderCode")
c2, o2 = req("POST", "/orders", NAM, {"cohortId": 3, "idempotencyKey": key})
check("same idempotencyKey returns same order", (o2 or {}).get("orderCode") == code, (c2, o2))
c, st = req("GET", f"/orders/{code}", NAM)
check("order status PENDING", c == 200 and st.get("status") == "PENDING", st)
amount = st.get("amountVnd")
c, _ = req("GET", f"/orders/{code}", MAI)
check("other student cannot read order (403)", c == 403, c)
c, _ = req("GET", "/cohorts/3/workspace", NAM)
check("workspace locked before payment (403)", c == 403, c)

wh = lambda body: req("POST", "/webhooks/sepay", body=body, base="http://localhost:4000")
txn = int(time.time())
c, r = wh({"id": txn, "transferType": "in", "transferAmount": amount // 2, "content": f"{code} thanh toan", "gateway": "MBBank"})
c, st = req("GET", f"/orders/{code}", NAM)
check("underpaid transfer does NOT mark order PAID", st.get("status") != "PAID", (r, st))
c, r = wh({"id": txn + 1, "transferType": "out", "transferAmount": amount, "content": code})
check("outgoing transfer ignored", (r or {}).get("ignored") is True, r)
c, st = req("GET", f"/orders/{code}", NAM)
check("outgoing transfer does NOT mark order PAID", st.get("status") != "PAID", st)
c, r = wh({"id": txn + 2, "transferType": "in", "transferAmount": amount, "content": f"CT DEN {code} HOC PHI", "gateway": "MBBank"})
check("full payment webhook accepted", c == 200, (c, r))
c, st = req("GET", f"/orders/{code}", NAM)
check("order PAID after full transfer", st.get("status") == "PAID", st)
c, r = wh({"id": txn + 2, "transferType": "in", "transferAmount": amount, "content": f"CT DEN {code} HOC PHI"})
check("duplicate webhook detected", (r or {}).get("duplicate") is True, r)
seats_after = int(sql("select enrolled_count from cohorts where id=3"))
check("enrolled_count +1 exactly (no double count)", seats_after == seats_before + 1, (seats_before, seats_after))
check("enrollment row created once", sql("select count(*) from enrollments where account_id=6 and cohort_id=3") == "1")
c, _ = req("GET", "/cohorts/3/workspace", NAM)
check("workspace unlocked after payment", c == 200, c)
c, r = req("POST", "/orders", NAM, {"cohortId": 3, "forceNew": True})
check("re-buying enrolled cohort returns existing PAID order (no new charge)", c >= 400 or ((r or {}).get("status") == "PAID" and sql("select count(*) from orders where account_id=6 and cohort_id=3 and status='PENDING'") == "0"), (c, r))
c, r = req("POST", "/orders", NAM, {"cohortId": 999999})
check("order for non-existent cohort -> 404", c == 404, (c, r))
c, r = req("POST", "/orders", NAM, {"cohortId": 1})
check("cannot buy a COMPLETED cohort", c >= 400, (c, r))
c, r = req("POST", "/orders", KHOA, {"cohortId": 5})
check("instructor cannot buy a course (role)", c == 403, (c, r))

# ---------------------------------------------------------------- B. Làm bài kiểm tra
print("\n== B. Assessment flow (Mai, cohort 2, assessment 10)")
c, a = req("GET", "/assessments/10", MAI)
check("get assessment 200", c == 200, (c, a))
leak = json.dumps(a, ensure_ascii=False)
check("assessment payload does not leak correctIndex/answers", "correctIndex" not in leak and "correct_index" not in leak, leak[:400])
c, _ = req("GET", "/assessments/10", NAM)
check("non-enrolled student cannot open assessment", c in (403, 404), c)
c, _ = req("GET", "/assessments/12", MAI)
check("DRAFT assessment hidden from student", c in (403, 404), c)
c, s = req("POST", "/assessments/10/start", MAI, {})
check("start attempt 2xx", c in (200, 201), (c, s))
correct = [json.loads(x)["correctIndex"] for x in sql(
    "select grading_config::text from assessment_items where assessment_id=10 order by item_order").splitlines()]
c, sub = req("POST", "/assessments/10/submit", MAI, {"answers": correct})
check("submit all-correct answers 2xx", c in (200, 201), (c, sub))
check("all-correct submission scores 100%", "100" in json.dumps(sub), json.dumps(sub)[:300])
c, res = req("GET", "/assessments/10/result", MAI)
check("result readable after submit", c == 200, (c, res))
c, _ = req("POST", "/assessments/10/submit", NAM, {"answers": correct})
check("non-enrolled cannot submit", c in (403, 404), c)
c, r = req("POST", "/assessments/10/submit", MAI, {"answers": "hack"})
check("malformed answers -> 400", c == 400, (c, r))
c, r = req("POST", "/assessments/11/start", MAI, {})
c, r = req("POST", "/assessments/11/submit", MAI, {"answers": [0, 0, 0, 0]})
check("wrong answers submission 2xx", c in (200, 201), (c, r))
check("wrong answers do not pass", '"passed": true' not in json.dumps(r) and '"isPassed": true' not in json.dumps(r), json.dumps(r)[:300])

# ---------------------------------------------------------------- C. Phân quyền giảng viên
print("\n== C. Instructor isolation")
c, _ = req("GET", "/teach/cohorts/2", KHOA)
check("Khoa sees own cohort 2", c == 200, c)
c, _ = req("GET", "/teach/cohorts/2", HA)
check("Ha cannot see Khoa's cohort 2", c in (403, 404), c)
c, _ = req("POST", "/teach/assessments/12/publish", HA, {})
check("Ha cannot publish Khoa's assessment", c in (400, 403, 404), c)
c, _ = req("POST", "/teach/sessions/7/generate-quiz", HA, {})
check("Ha cannot generate quiz in Khoa's session", c in (400, 403, 404), c)
c, _ = req("GET", "/teach/cohorts/2", MAI)
check("student blocked from teach API", c == 403, c)

# ---------------------------------------------------------------- D. Admin
print("\n== D. Admin")
c, r = req("POST", "/admin/cohorts", ADMIN, {})
check("admin create cohort with empty body -> 400", c == 400, (c, r))
c, r = req("POST", "/admin/cohorts", MAI, {})
check("student cannot create cohort", c == 403, c)
c, r = req("PUT", "/admin/users/4", MAI, {"role": "ADMIN"})
check("student cannot change roles", c == 403, c)
c, r = req("GET", "/admin/overview", ADMIN)
check("admin overview revenue includes new payment", c == 200 and r.get("totalRevenueVnd", 0) >= 50000 + amount, r)

# ---------------------------------------------------------------- E. Thảo luận + XSS
print("\n== E. Discussion")
xss = '<img src=x onerror=alert(1)><script>alert(1)</script>'
c, r = req("POST", "/sessions/7/discussions", MAI, {"title": "E2E test thread", "contentMd": xss})
check("enrolled student can post discussion", c in (200, 201), (c, r))
c, r = req("POST", "/sessions/7/discussions", NAM, {"title": "xxx", "contentMd": "xxx"})
check("non-enrolled cannot post discussion", c in (403, 404), c)

# ---------------------------------------------------------------- F. Auth
print("\n== F. Auth hardening")
codes = [req("POST", "/auth/login", body={"email": "bruteforce.qa@3t.edu.vn", "password": "wrongpass123"})[0] for _ in range(12)]
check("brute-force blocked with 429", 429 in codes, codes)
c, _ = req("POST", "/auth/login", body={"email": "an.student@3t.edu.vn", "password": "123456"})
check("other user still can login while attacker is throttled", c == 200, c)
c, r = req("GET", "/auth/me", "garbage.token.value")
check("garbage token -> 401 INVALID_TOKEN", c == 401 and r.get("code") == "INVALID_TOKEN", r)

fails = [r for r in RESULTS if not r[1]]
print(f"\nTOTAL {len(RESULTS)}  PASS {len(RESULTS) - len(fails)}  FAIL {len(fails)}")
sys.exit(1 if fails else 0)
