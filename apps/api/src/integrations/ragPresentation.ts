type Course = { id: number; title: string; slug: string; shortDescription: string };
type Cohort = { id: number; courseId: number; status: string; code: string; startDate: string | null; tuitionVnd: number | null };
type SourceMetadata = { courseId: number | null; sessionId: number | null; sourceType: string; startSec: number | null; pageNumber: number | null };

export function catalogRecommendation(cleanQuestion: string, allCourses: Course[], activeCohorts: Cohort[], ownedCourseIdSet: Set<number>) {
  const isCatalogRequest = /thông tin|học phí|khai giảng|giá|chọn|nên học|muốn học|đăng ký|gợi ý|lộ trình/i.test(cleanQuestion);
  const isOtherQuestion = /so sánh|phân biệt|chính sách|hoàn tiền|ưu đãi|giảm giá|cam kết|học bổng|vì sao|tại sao|giảng viên|lịch học|mấy buổi/i.test(cleanQuestion);
  if (!isCatalogRequest || isOtherQuestion) return undefined;
  const codes = cleanQuestion.toLowerCase().match(/\b(?:[a-z0-9]+-)+[a-z]*\d+[a-z0-9]*\b/g) ?? [];
  const knownCodes = new Set(activeCohorts.map(c => c.code.toLowerCase()));
  if (codes.some(code => !knownCodes.has(code))) {
    const replyText = 'Mình chưa xác nhận được mã lớp này trong danh mục. Bạn kiểm tra lại mã lớp nhé.';
    return { replyText, answerMd: replyText, recommendedCourseSlug: '', recommendedCohortId: '',
      recommendedCohortCodes: [], citations: [], epistemicMode: 'INSUFFICIENT_EVIDENCE' };
  }
  const goal = cleanQuestion.toLowerCase().split(/muốn|mục tiêu|định hướng/).pop() || cleanQuestion;
  const matches = activeCohorts.filter(ch => cleanQuestion.toLowerCase().includes(ch.code.toLowerCase()));
  if (matches.length > 1) return undefined;
  const exactCohort = matches[0];
  const terms = Array.from(new Set(goal.match(/[\p{L}\d]+/gu) ?? []))
    .filter(term => !'học lớp khóa nào nên chọn kỹ sư cho đăng ngày khai giảng phí giá em mình tôi muốn ký thì bao nhiêu'.split(' ').includes(term));
  const ranked = allCourses.map(course => {
    const title = course.title.toLowerCase();
    const main = title.split(/\s+cho\s+|:/)[0] ?? title;
    const words = new Set(main.match(/[\p{L}\d]+/gu));
    const details = new Set((title + ' ' + course.shortDescription.toLowerCase()).match(/[\p{L}\d]+/gu));
    const score = Number(cleanQuestion.toLowerCase().includes(title)) * 100 + terms.reduce((sum, term) => sum + Number(words.has(term)) * 3 + Number(details.has(term)), 0);
    return { course, score, owned: ownedCourseIdSet.has(course.id) };
  }).sort((a, b) => b.score - a.score || Number(a.owned) - Number(b.owned));
  const first = ranked[0];
  const hasMatch = first?.score && !(ranked[1]?.score === first.score && ranked[1].owned === first.owned);
  const selected = exactCohort ? allCourses.find(c => c.id === exactCohort.courseId) : hasMatch ? first.course : undefined;
  if (!selected) return undefined;
  const cohort = exactCohort ?? activeCohorts.find(ch => ch.courseId === selected.id && ch.status === 'OPENING')
    ?? activeCohorts.find(ch => ch.courseId === selected.id);
  const fee = cohort?.tuitionVnd;
  const price = fee == null ? 'chưa có thông tin' : fee === 0 ? 'miễn phí' : fee.toLocaleString('vi-VN') + ' đ';
  const replyText = '**' + selected.title + '** — ' + selected.shortDescription +
    '\n\n- Mã lớp: ' + (cohort?.code ?? 'chưa có lớp') + '\n- Học phí: ' + price + '\n- Khai giảng: ' + (cohort?.startDate ?? 'chưa có thông tin');
  const opening = cohort?.status === 'OPENING';
  const missingFee = /học phí|giá/i.test(cleanQuestion) && fee == null;
  const missingDate = /khai giảng/i.test(cleanQuestion) && !cohort?.startDate;
  return {
    catalogCourseSlug: selected.slug,
    recommendedCourseSlug: opening ? selected.slug : '',
    recommendedCohortId: opening ? String(cohort.id) : '',
    recommendedCohortCodes: opening ? [cohort.code] : [],
    replyText,
    answerMd: replyText,
    citations: [],
    epistemicMode: missingFee || missingDate ? 'PARTIAL_EVIDENCE' : 'GROUNDED',
  };
}

export function tutorSourceLabel(ch: SourceMetadata, courseId: number, sessionId: number) {
    if (ch.courseId === courseId && ch.sessionId === sessionId && ch.sourceType === 'VIDEO_TRANSCRIPT' && ch.startSec != null && ch.startSec >= 0) {
      return { label: '[' + String(Math.floor(ch.startSec / 60)).padStart(2, '0') + ':' + String(ch.startSec % 60).padStart(2, '0') + ']', jumpSec: ch.startSec, slideLabel: 'Đoạn giảng trên video' };
    }
    const label = ch.pageNumber && ch.pageNumber > 0 ? 'Tài liệu trang ' + ch.pageNumber : 'Tài liệu buổi học';
    return { label, slideLabel: label };
}
