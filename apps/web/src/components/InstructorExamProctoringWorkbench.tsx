import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  Filter,
  Maximize2,
  Mic,
  Monitor,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';

export interface ProctoringEvidenceEventItem {
  id: string;
  eventType: string;
  category?: 'CAMERA_CV' | 'AUDIO_VAD' | 'BROWSER_GUARD';
  timestamp: string;
  occurrenceCount?: number;
  confidence?: number;
  riskDelta: number;
  snapshotUrl: string;
  note: string;
}

export interface ProctoredExamReviewItem {
  id: string;
  studentName: string;
  studentEmail: string;
  studentFaceReferenceUrl?: string;
  cohortCode: string;
  examTitle: string;
  mcqScore: string;
  submittedAt: string;
  totalRiskScore?: number;
  hasAlerts?: boolean;
  autoClean?: boolean;
  integrityStatus?: string;
  cameraFlagReason: string;
  aiDetectedReason?: string;
  instructorReviewNote?: string;
  cameraTimestamp: string;
  snapshotNote: string;
  evidencePhotoUrl?: string;
  evidenceEvents?: ProctoringEvidenceEventItem[];
  decision: 'PENDING' | 'APPROVED' | 'RETAKE_REQUIRED';
}

export function formatProctoringEventLabel(eventType: string): string {
  const upper = (eventType || '').toUpperCase();
  if (upper === 'FACE_MISMATCH') return 'Không khớp khuôn mặt hồ sơ';
  if (upper === 'PHONE_DETECTED' || upper === 'PROHIBITED_OBJECT') {
    return 'Phát hiện thiết bị / tài liệu';
  }
  if (upper === 'MULTI_FACE') return 'Nhiều người trong khung hình';
  if (upper === 'AUDIO_SPEECH_DETECTED') return 'Phát hiện giọng nói / hội thoại';
  if (upper === 'NO_FACE' || upper === 'LEFT_SEAT_NO_FACE') return 'Rời khỏi khung hình Camera';
  if (upper === 'LOOK_AWAY' || upper === 'SUSTAINED_LOOK_AWAY' || upper === 'SUSPICIOUS_GAZE') {
    return 'Quay đầu / lệch hướng nhìn lâu';
  }
  if (upper === 'FULLSCREEN_EXIT') return 'Thoát chế độ toàn màn hình';
  if (upper === 'WINDOW_FOCUS_LOST') return 'Mất tiêu điểm cửa sổ bài thi';
  if (upper === 'TAB_HIDDEN') return 'Chuyển sang tab khác';
  return eventType || 'Cảnh báo giám sát';
}

function inferCategory(ev: ProctoringEvidenceEventItem): 'CAMERA_CV' | 'AUDIO_VAD' | 'BROWSER_GUARD' {
  if (ev.category) return ev.category;
  const upper = (ev.eventType || '').toUpperCase();
  if (upper.includes('AUDIO') || upper.includes('SPEECH') || upper.includes('VOICE')) {
    return 'AUDIO_VAD';
  }
  if (upper.includes('TAB') || upper.includes('FOCUS') || upper.includes('FULLSCREEN')) {
    return 'BROWSER_GUARD';
  }
  return 'CAMERA_CV';
}

function isUsableImageUrl(url?: string): boolean {
  const v = (url || '').trim();
  if (!v) return false;
  return (
    v.startsWith('https://') ||
    v.startsWith('http://') ||
    v.startsWith('data:image/') ||
    v.startsWith('/materials/') ||
    v.startsWith('/api/')
  );
}

function getStudentInitials(name: string): string {
  const parts = (name || 'HV').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'HV';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] || ''}${parts[parts.length - 1]![0] || ''}`.toUpperCase();
}

type QueueTab = 'NEEDS_REVIEW' | 'RESOLVED' | 'CLEAN_EXAMS';
type SignalFilter = 'ALL' | 'CAMERA_CV' | 'AUDIO_VAD' | 'BROWSER_GUARD';

interface Props {
  examReviews: ProctoredExamReviewItem[];
  onDecision: (
    reviewId: string,
    decision: 'APPROVED' | 'RETAKE_REQUIRED',
    note?: string
  ) => Promise<void> | void;
  onViewAnswers?: (reviewId: string, studentName: string) => Promise<void> | void;
  viewAnswersLoadingId?: string | null;
}

const QUICK_VERDICT_PRESETS = [
  'Nhiễu thông báo hệ điều hành / ánh sáng ngắn hạn — Công nhận hợp lệ',
  'Xác nhận sử dụng điện thoại / tài liệu trái phép trong giờ thi',
  'Phát hiện hội thoại / người lạ hỗ trợ trong phòng thi',
];

export const InstructorExamProctoringWorkbench: React.FC<Props> = ({
  examReviews,
  onDecision,
  onViewAnswers,
  viewAnswersLoadingId,
}) => {
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});
  const [queueTab, setQueueTab] = useState<QueueTab>('NEEDS_REVIEW');
  const [cohortFilter, setCohortFilter] = useState<string>('ALL');
  const [signalFilter, setSignalFilter] = useState<SignalFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedReviewId, setSelectedReviewId] = useState<string>('');
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [verdictNotes, setVerdictNotes] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [reopenEditId, setReopenEditId] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{
    studentName: string;
    referenceUrl?: string;
    evidenceUrl: string;
    caption: string;
  } | null>(null);

  const markBroken = (url: string) => {
    setBrokenUrls((prev) => ({ ...prev, [url]: true }));
  };

  const canRenderImg = (url?: string): url is string =>
    Boolean(url && isUsableImageUrl(url) && !brokenUrls[url]);

  const isAlertCase = (r: ProctoredExamReviewItem): boolean => {
    if (typeof r.hasAlerts === 'boolean') return r.hasAlerts;
    return (
      (r.evidenceEvents?.length ?? 0) > 0 ||
      (r.totalRiskScore ?? 0) > 0 ||
      r.integrityStatus === 'FLAGGED' ||
      r.integrityStatus === 'CONFIRMED_CHEAT'
    );
  };

  const counts = useMemo(() => {
    let needsReview = 0;
    let resolved = 0;
    let cleanExams = 0;
    for (const r of examReviews) {
      if (!isAlertCase(r)) {
        cleanExams += 1;
      } else if (r.decision === 'PENDING') {
        needsReview += 1;
      } else {
        resolved += 1;
      }
    }
    return { needsReview, resolved, cleanExams };
  }, [examReviews]);

  // Nếu hàng đợi chờ duyệt đã trống nhưng có ca đã hậu kiểm, tự động chuyển sang tab Đã hậu kiểm lần đầu
  useEffect(() => {
    if (queueTab === 'NEEDS_REVIEW' && counts.needsReview === 0 && counts.resolved > 0) {
      setQueueTab('RESOLVED');
    }
  }, [counts.needsReview, counts.resolved]);

  const cohortOptions = useMemo(() => {
    const set = new Set<string>();
    for (const r of examReviews) {
      if (r.cohortCode) set.add(r.cohortCode);
    }
    return Array.from(set).sort();
  }, [examReviews]);

  const filteredList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return examReviews.filter((r) => {
      const alertCase = isAlertCase(r);
      if (queueTab === 'NEEDS_REVIEW' && (!alertCase || r.decision !== 'PENDING')) return false;
      if (queueTab === 'RESOLVED' && (!alertCase || r.decision === 'PENDING')) return false;
      if (queueTab === 'CLEAN_EXAMS' && alertCase) return false;

      if (cohortFilter !== 'ALL' && r.cohortCode !== cohortFilter) return false;
      if (q) {
        const hay = `${r.studentName} ${r.studentEmail} ${r.cohortCode}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (signalFilter !== 'ALL') {
        const evs = r.evidenceEvents || [];
        if (!evs.some((e) => inferCategory(e) === signalFilter)) return false;
      }
      return true;
    });
  }, [examReviews, queueTab, cohortFilter, signalFilter, searchQuery]);

  useEffect(() => {
    if (filteredList.length === 0) {
      setSelectedReviewId('');
      return;
    }
    if (!filteredList.some((r) => r.id === selectedReviewId)) {
      setSelectedReviewId(filteredList[0]!.id);
    }
  }, [filteredList, selectedReviewId]);

  const activeReview = useMemo(
    () => filteredList.find((r) => r.id === selectedReviewId) || filteredList[0] || null,
    [filteredList, selectedReviewId]
  );

  useEffect(() => {
    if (!activeReview) {
      setSelectedEventId('');
      return;
    }
    const evs = activeReview.evidenceEvents || [];
    const firstWithPhoto = evs.find((e) => canRenderImg(e.snapshotUrl));
    setSelectedEventId(firstWithPhoto?.id || evs[0]?.id || '');
    setReopenEditId(null);
  }, [activeReview?.id]);

  const activeEvents = activeReview?.evidenceEvents || [];
  const activeEvent =
    activeEvents.find((e) => e.id === selectedEventId) || activeEvents[0] || null;

  const activeSnapshotUrl =
    (activeEvent && canRenderImg(activeEvent.snapshotUrl) ? activeEvent.snapshotUrl : '') ||
    (activeReview && canRenderImg(activeReview.evidencePhotoUrl)
      ? activeReview.evidencePhotoUrl
      : '');

  const photoEvents = activeEvents.filter((e) => canRenderImg(e.snapshotUrl));

  const submitVerdict = async (decision: 'APPROVED' | 'RETAKE_REQUIRED') => {
    if (!activeReview || submittingId) return;
    setSubmittingId(activeReview.id);
    try {
      await onDecision(activeReview.id, decision, verdictNotes[activeReview.id]);
      setReopenEditId(null);
    } finally {
      setSubmittingId(null);
    }
  };

  return (
    <div className="space-y-5 pb-16">
      {/* Tiêu đề & Triết lý Human-in-the-Loop */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
            Bàn hậu kiểm Giám sát Thi tốt nghiệp (AI Co-Pilot & Giảng viên)
          </h1>
          <p className="text-xs sm:text-sm text-muted dark:text-muted-dark mt-1 max-w-3xl">
            Hệ thống AI tự động chụp ảnh bằng chứng khi phát hiện dấu hiệu bất thường từ{' '}
            <strong>Camera (YOLO / Khuôn mặt)</strong>, <strong>Âm thanh (Silero VAD)</strong> hoặc{' '}
            <strong>Trình duyệt</strong> để Giảng viên đối chiếu trực quan và ra quyết định cuối cùng.
          </p>
        </div>

        {/* 3 Thẻ KPI Tóm tắt Gọn gàng */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-500" />
            <div>
              <div className="text-[10px] uppercase font-bold text-amber-600 dark:text-amber-300">
                Chờ hậu kiểm
              </div>
              <div className="text-sm font-mono font-bold text-amber-700 dark:text-amber-200">
                {counts.needsReview} ca thi
              </div>
            </div>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
            <div>
              <div className="text-[10px] uppercase font-bold text-emerald-600 dark:text-emerald-300">
                Đã xử lý
              </div>
              <div className="text-sm font-mono font-bold text-emerald-700 dark:text-emerald-200">
                {counts.resolved} ca thi
              </div>
            </div>
          </div>
          <div className="px-3.5 py-2 rounded-xl bg-slate-500/10 border border-slate-500/20 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-slate-500 dark:text-slate-400" />
            <div>
              <div className="text-[10px] uppercase font-bold text-slate-500 dark:text-slate-400">
                Ca thi sạch (0 cờ)
              </div>
              <div className="text-sm font-mono font-bold text-slate-700 dark:text-slate-200">
                {counts.cleanExams} ca thi
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Thanh Công cụ Lọc & Phân luồng Hàng đợi */}
      <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Tabs phân luồng */}
          <div className="inline-flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
            <button
              type="button"
              onClick={() => setQueueTab('NEEDS_REVIEW')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                queueTab === 'NEEDS_REVIEW'
                  ? 'bg-amber-500 text-white shadow-xs'
                  : 'text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white'
              }`}
            >
              <span>Cần Giảng viên duyệt</span>
              <span
                className={`px-1.5 py-0.2 rounded-full font-mono text-[11px] ${
                  queueTab === 'NEEDS_REVIEW'
                    ? 'bg-white/25 text-white'
                    : 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                }`}
              >
                {counts.needsReview}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setQueueTab('RESOLVED')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                queueTab === 'RESOLVED'
                  ? 'bg-brand text-white shadow-xs'
                  : 'text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white'
              }`}
            >
              <span>Đã hậu kiểm</span>
              <span
                className={`px-1.5 py-0.2 rounded-full font-mono text-[11px] ${
                  queueTab === 'RESOLVED'
                    ? 'bg-white/25 text-white'
                    : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                }`}
              >
                {counts.resolved}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setQueueTab('CLEAN_EXAMS')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                queueTab === 'CLEAN_EXAMS'
                  ? 'bg-slate-700 text-white shadow-xs'
                  : 'text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white'
              }`}
            >
              <span>Ca thi sạch (0 cảnh báo)</span>
              <span className="px-1.5 py-0.2 rounded-full font-mono text-[11px] bg-slate-500/15">
                {counts.cleanExams}
              </span>
            </button>
          </div>

          {/* Bộ lọc lớp, kênh tín hiệu & tìm kiếm */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm tên học viên..."
                className="pl-8 pr-3 py-1.5 rounded-xl text-xs bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark focus:outline-hidden focus:border-brand w-44"
              />
            </div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs">
              <Filter className="w-3.5 h-3.5 text-brand" />
              <select
                value={cohortFilter}
                onChange={(e) => setCohortFilter(e.target.value)}
                className="bg-transparent focus:outline-hidden font-semibold cursor-pointer"
              >
                <option value="ALL">Tất cả lớp ({examReviews.length})</option>
                {cohortOptions.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>

            {queueTab !== 'CLEAN_EXAMS' && (
              <select
                value={signalFilter}
                onChange={(e) => setSignalFilter(e.target.value as SignalFilter)}
                className="px-2.5 py-1.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs font-semibold focus:outline-hidden cursor-pointer"
              >
                <option value="ALL">Mọi nguồn cảnh báo</option>
                <option value="CAMERA_CV">Camera CV (Vật cấm / Khuôn mặt)</option>
                <option value="AUDIO_VAD">Âm thanh (Hội thoại VAD)</option>
                <option value="BROWSER_GUARD">Trình duyệt (Chuyển tab / Cửa sổ)</option>
              </select>
            )}
          </div>
        </div>
      </div>

      {/* Bố cục Master-Detail 2 Cột: Trái (Danh sách gọn) — Phải (Bàn đối chiếu chi tiết) */}
      {filteredList.length === 0 ? (
        <div className="bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-10 text-center space-y-2">
          <ShieldCheck className="w-9 h-9 text-brand mx-auto" />
          <div className="text-sm font-bold">
            {queueTab === 'NEEDS_REVIEW'
              ? 'Không còn ca thi cuối khóa nào đang chờ hậu kiểm!'
              : 'Không tìm thấy ca thi nào khớp bộ lọc hiện tại.'}
          </div>
          <p className="text-xs text-[#64748B] max-w-md mx-auto">
            Các bài kiểm tra trắc nghiệm cuối buổi thông thường đã được lọc tách biệt; chỉ những kỳ thi tốt nghiệp cuối khóa mới hiển thị tại đây.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* CỘT TRÁI (5/12): Danh sách ca thi thu gọn dễ quét mắt */}
          <div className="lg:col-span-5 bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-3 space-y-2 max-h-[740px] overflow-y-auto">
            <div className="px-2 py-1 flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              <span>Danh sách ca thi ({filteredList.length})</span>
              <span>Sắp xếp theo mức rủi ro</span>
            </div>

            {filteredList.map((rev) => {
              const isSelected = activeReview?.id === rev.id;
              const risk = rev.totalRiskScore ?? 0;
              const evs = rev.evidenceEvents || [];
              const hasCam = evs.some((e) => inferCategory(e) === 'CAMERA_CV');
              const hasAud = evs.some((e) => inferCategory(e) === 'AUDIO_VAD');
              const hasBrw = evs.some((e) => inferCategory(e) === 'BROWSER_GUARD');
              const photoCount = evs.filter((e) => canRenderImg(e.snapshotUrl)).length;

              const riskBadge =
                risk >= 60
                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30'
                  : risk > 0
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';

              return (
                <button
                  key={rev.id}
                  type="button"
                  onClick={() => setSelectedReviewId(rev.id)}
                  className={`w-full text-left p-3.5 rounded-xl border transition-all cursor-pointer space-y-2.5 ${
                    isSelected
                      ? 'bg-[#ECFDF5]/70 dark:bg-brand/12 border-brand shadow-xs'
                      : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark hover:border-brand/50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-brand/15 text-brand-hover dark:text-brand-bright font-bold text-xs flex items-center justify-center shrink-0">
                        {getStudentInitials(rev.studentName)}
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-sm truncate">{rev.studentName}</div>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          <span className="px-1.5 py-0.5 rounded bg-white dark:bg-surface-dark border border-line dark:border-line-dark font-mono text-[10px] font-bold text-brand-hover dark:text-brand-bright">
                            {rev.cohortCode}
                          </span>
                          <span className="text-[11px] font-mono font-semibold text-muted dark:text-muted-dark">
                            Điểm: {rev.mcqScore}
                          </span>
                        </div>
                      </div>
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-md border font-mono text-[11px] font-bold shrink-0 ${riskBadge}`}
                    >
                      {risk > 0 ? `Rủi ro: ${risk}đ` : '0 cảnh báo'}
                    </span>
                  </div>

                  {/* Tóm tắt nhanh các kênh phát hiện */}
                  {evs.length > 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-line/80 dark:border-line-dark">
                      <div className="flex flex-wrap items-center gap-1">
                        {hasCam && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/10 text-rose-600 dark:text-rose-300 text-[10px] font-semibold">
                            <Camera className="w-3 h-3" />
                            <span>Camera CV</span>
                          </span>
                        )}
                        {hasAud && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/10 text-violet-600 dark:text-violet-300 text-[10px] font-semibold">
                            <Mic className="w-3 h-3" />
                            <span>Âm thanh</span>
                          </span>
                        )}
                        {hasBrw && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                            <Monitor className="w-3 h-3" />
                            <span>Chuyển tab</span>
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-[#64748B]">
                        {evs.length} mốc{photoCount > 0 ? ` · ${photoCount} ảnh` : ''}
                      </span>
                    </div>
                  ) : (
                    <div className="text-[11px] text-[#64748B] truncate">
                      Không ghi nhận sự kiện bất thường trong suốt bài thi.
                    </div>
                  )}

                  {/* Trạng thái quyết định */}
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#64748B] inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      <span>{rev.submittedAt}</span>
                    </span>
                    {rev.decision === 'PENDING' ? (
                      <span className="font-bold text-amber-600 dark:text-amber-300">
                        ● Chờ Giảng viên duyệt
                      </span>
                    ) : rev.decision === 'APPROVED' ? (
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">
                        ✓ Đã công nhận
                      </span>
                    ) : (
                      <span className="font-bold text-rose-500">✕ Yêu cầu thi lại</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* CỘT PHẢI (7/12): Bàn đối chiếu Bằng chứng Trực quan & Phán quyết */}
          {activeReview && (
            <div className="lg:col-span-7 bg-white dark:bg-surface-dark rounded-2xl border border-line dark:border-line-dark p-5 space-y-5">
              {/* Header thông tin thí sinh */}
              <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-line dark:border-line-dark">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-bold">{activeReview.studentName}</h2>
                    <span className="px-2 py-0.5 rounded-md bg-[#ECFDF5] dark:bg-brand/15 text-brand-hover dark:text-brand-bright font-mono text-xs font-bold">
                      {activeReview.cohortCode}
                    </span>
                    {(activeReview.totalRiskScore ?? 0) > 0 && (
                      <span className="px-2.5 py-0.5 rounded-md bg-rose-500/15 text-rose-600 dark:text-rose-300 font-mono text-xs font-bold">
                        Tổng điểm rủi ro: {activeReview.totalRiskScore}đ
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[#64748B]">
                    {activeReview.studentEmail} · {activeReview.examTitle} · Nộp lúc{' '}
                    {activeReview.submittedAt}
                  </div>
                </div>

                <div className="text-right space-y-1">
                  <div className="text-[11px] uppercase font-bold text-[#64748B]">
                    Điểm trắc nghiệm
                  </div>
                  <div className="text-base font-mono font-bold text-brand">
                    {activeReview.mcqScore}
                  </div>
                  {onViewAnswers && (
                    <button
                      type="button"
                      disabled={viewAnswersLoadingId === activeReview.id}
                      onClick={() => onViewAnswers(activeReview.id, activeReview.studentName)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-line dark:border-line-dark hover:border-brand text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      <FileText className="w-3 h-3" />
                      <span>
                        {viewAnswersLoadingId === activeReview.id ? 'Đang tải...' : 'Xem bài làm'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Khung Đối chiếu Song song: Ảnh mẫu Hồ sơ vs Ảnh Bằng chứng tại mốc đang chọn */}
              <div className="p-4 rounded-2xl bg-slate-900 text-white space-y-3.5 border border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                    <Eye className="w-4 h-4" />
                    <span>Khung đối chiếu Danh tính & Hiện trường Phòng thi</span>
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    {activeEvent
                      ? `Đang xem mốc [${activeEvent.timestamp}] · +${activeEvent.riskDelta}đ`
                      : `Mốc ghi nhận: ${activeReview.cameraTimestamp}`}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Khung Trái: Ảnh mẫu Hồ sơ đăng ký (Chống vỡ ảnh 100%) */}
                  <div className="rounded-xl bg-slate-950 border border-slate-800 p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-emerald-400">
                        1. Ảnh mẫu Hồ sơ đăng ký
                      </span>
                      <span className="text-[10px] text-slate-400">ArcFace 512d</span>
                    </div>

                    {canRenderImg(activeReview.studentFaceReferenceUrl) ? (
                      <img
                        src={activeReview.studentFaceReferenceUrl}
                        alt={`Ảnh mẫu ${activeReview.studentName}`}
                        onError={() => markBroken(activeReview.studentFaceReferenceUrl!)}
                        className="w-full h-48 sm:h-52 object-cover rounded-lg border border-slate-800"
                      />
                    ) : (
                      <div className="h-48 sm:h-52 rounded-lg bg-slate-900/90 border border-dashed border-slate-700 flex flex-col items-center justify-center p-4 text-center space-y-2">
                        <div className="w-12 h-12 rounded-full bg-emerald-500/15 text-emerald-300 font-bold text-sm flex items-center justify-center">
                          {getStudentInitials(activeReview.studentName)}
                        </div>
                        <div className="text-xs font-semibold text-slate-300">
                          Chưa lưu tệp ảnh chân dung gốc
                        </div>
                        <p className="text-[11px] text-slate-400 max-w-[210px]">
                          Học viên sử dụng hồ sơ mặc định hoặc chỉ lưu vector sinh trắc 512 chiều.
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Khung Phải: Ảnh chụp tại mốc cảnh báo đang chọn */}
                  <div className="rounded-xl bg-slate-950 border border-amber-500/40 p-2.5 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-amber-300">
                        2. Bằng chứng tại mốc [{activeEvent?.timestamp || activeReview.cameraTimestamp}]
                      </span>
                      {activeSnapshotUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            setLightbox({
                              studentName: activeReview.studentName,
                              referenceUrl: canRenderImg(activeReview.studentFaceReferenceUrl)
                                ? activeReview.studentFaceReferenceUrl
                                : undefined,
                              evidenceUrl: activeSnapshotUrl,
                              caption: activeEvent
                                ? `[${activeEvent.timestamp}] ${formatProctoringEventLabel(activeEvent.eventType)} — ${activeEvent.note}`
                                : activeReview.cameraFlagReason,
                            })
                          }
                          className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:underline font-semibold cursor-pointer"
                        >
                          <Maximize2 className="w-3 h-3" />
                          <span>Phóng to</span>
                        </button>
                      )}
                    </div>

                    {activeSnapshotUrl ? (
                      <button
                        type="button"
                        onClick={() =>
                          setLightbox({
                            studentName: activeReview.studentName,
                            referenceUrl: canRenderImg(activeReview.studentFaceReferenceUrl)
                              ? activeReview.studentFaceReferenceUrl
                              : undefined,
                            evidenceUrl: activeSnapshotUrl,
                            caption: activeEvent
                              ? `[${activeEvent.timestamp}] ${formatProctoringEventLabel(activeEvent.eventType)} — ${activeEvent.note}`
                              : activeReview.cameraFlagReason,
                          })
                        }
                        className="w-full block relative group cursor-pointer"
                      >
                        <img
                          src={activeSnapshotUrl}
                          alt="Ảnh bằng chứng phòng thi"
                          onError={() => markBroken(activeSnapshotUrl)}
                          className="w-full h-48 sm:h-52 object-cover rounded-lg border border-amber-500/30 group-hover:opacity-90 transition-opacity"
                        />
                        <span className="absolute bottom-2 right-2 px-2 py-1 rounded-md bg-black/75 text-[10px] font-semibold text-white inline-flex items-center gap-1">
                          <Maximize2 className="w-3 h-3" />
                          <span>Xem cỡ lớn</span>
                        </span>
                      </button>
                    ) : (
                      <div className="h-48 sm:h-52 rounded-lg bg-slate-900/90 border border-dashed border-slate-700 flex flex-col items-center justify-center p-4 text-center space-y-2">
                        {activeEvent && inferCategory(activeEvent) === 'AUDIO_VAD' ? (
                          <Mic className="w-8 h-8 text-violet-400" />
                        ) : activeEvent ? (
                          <Monitor className="w-8 h-8 text-amber-400" />
                        ) : (
                          <ShieldCheck className="w-8 h-8 text-emerald-400" />
                        )}
                        <div className="text-xs font-semibold text-slate-200">
                          {activeEvent
                            ? formatProctoringEventLabel(activeEvent.eventType)
                            : 'Không có ảnh cảnh báo'}
                        </div>
                        <p className="text-[11px] text-slate-400 max-w-[230px]">
                          {activeEvent
                            ? 'Bản ghi nhật ký trình duyệt / âm thanh trước đó không đính kèm khung hình tĩnh.'
                            : 'Ca thi hoàn tất ổn định, không phát sinh ảnh chụp bất thường.'}
                        </p>
                      </div>
                    )}
                  </div>
                </div>

                {/* Dải Filmstrip chọn nhanh giữa các ảnh chụp (nếu có >= 2 ảnh) */}
                {photoEvents.length > 1 && (
                  <div className="pt-1 space-y-1.5">
                    <div className="text-[11px] text-slate-400 font-semibold">
                      Dải ảnh chụp tự động trong ca thi (bấm để đổi khung hình đối chiếu):
                    </div>
                    <div className="flex items-center gap-2 overflow-x-auto pb-1">
                      {photoEvents.map((pev) => {
                        const activeThumb = activeEvent?.id === pev.id;
                        return (
                          <button
                            key={pev.id}
                            type="button"
                            onClick={() => setSelectedEventId(pev.id)}
                            className={`relative shrink-0 rounded-lg overflow-hidden border-2 transition-all cursor-pointer ${
                              activeThumb
                                ? 'border-amber-400 ring-2 ring-amber-400/30'
                                : 'border-slate-700 opacity-75 hover:opacity-100'
                            }`}
                          >
                            <img
                              src={pev.snapshotUrl}
                              alt={pev.timestamp}
                              onError={() => markBroken(pev.snapshotUrl)}
                              className="w-20 h-14 object-cover"
                            />
                            <span className="absolute bottom-0 inset-x-0 bg-black/75 text-[9px] font-mono text-amber-300 text-center py-0.5">
                              {pev.timestamp}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Tóm tắt nhận định AI cho mốc đang chọn */}
                <div className="p-3 rounded-xl bg-slate-950/90 border border-slate-800 text-xs space-y-1">
                  <div className="font-bold text-amber-300">
                    {activeEvent
                      ? `[${activeEvent.timestamp}] ${formatProctoringEventLabel(activeEvent.eventType)}${
                          (activeEvent.occurrenceCount ?? 1) > 1
                            ? ` (Lặp lại ${activeEvent.occurrenceCount} nhịp liên tiếp)`
                            : ''
                        }`
                      : 'Tổng kết giám sát AI'}
                  </div>
                  <div className="text-slate-200 leading-relaxed">
                    {activeEvent ? activeEvent.note : activeReview.cameraFlagReason}
                  </div>
                </div>
              </div>

              {/* Dòng thời gian Sự kiện Đã Sắp xếp & Gộp Nhịp Trùng */}
              {activeEvents.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-muted dark:text-muted-dark">
                      Dòng thời gian sự kiện trong ca thi ({activeEvents.length} mốc đã chuẩn hóa)
                    </h3>
                    <span className="text-[11px] text-[#64748B]">
                      Bấm vào từng mốc để xem bằng chứng tương ứng
                    </span>
                  </div>

                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {activeEvents.map((ev) => {
                      const cat = inferCategory(ev);
                      const isCurr = activeEvent?.id === ev.id;
                      const CatIcon =
                        cat === 'AUDIO_VAD' ? Mic : cat === 'BROWSER_GUARD' ? Monitor : Camera;
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => setSelectedEventId(ev.id)}
                          className={`w-full text-left px-3 py-2.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                            isCurr
                              ? 'bg-amber-500/10 border-amber-500/50'
                              : 'bg-canvas dark:bg-canvas-dark border-line dark:border-line-dark hover:border-amber-500/30'
                          }`}
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <CatIcon
                              className={`w-4 h-4 mt-0.5 shrink-0 ${
                                cat === 'AUDIO_VAD'
                                  ? 'text-violet-500'
                                  : cat === 'BROWSER_GUARD'
                                    ? 'text-amber-500'
                                    : 'text-rose-500'
                              }`}
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-bold flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-amber-600 dark:text-amber-300">
                                  [{ev.timestamp}]
                                </span>
                                <span>{formatProctoringEventLabel(ev.eventType)}</span>
                                {(ev.occurrenceCount ?? 1) > 1 && (
                                  <span className="px-1.5 py-0.2 rounded bg-slate-500/15 text-[10px] font-mono">
                                    ×{ev.occurrenceCount} nhịp
                                  </span>
                                )}
                                {canRenderImg(ev.snapshotUrl) && (
                                  <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10px]">
                                    Có ảnh chụp
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[#64748B] truncate mt-0.5">
                                {ev.note}
                              </div>
                            </div>
                          </div>

                          <span className="font-mono text-xs font-bold text-rose-500 shrink-0">
                            +{ev.riskDelta}đ
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Khu vực Ra Quyết Định Hậu Kiểm của Giảng Viên (Human-in-the-Loop Verdict) */}
              <div className="pt-3 border-t border-line dark:border-line-dark space-y-3">
                {activeReview.decision !== 'PENDING' && reopenEditId !== activeReview.id ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                    <div className="space-y-0.5">
                      {activeReview.decision === 'APPROVED' ? (
                        <div className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 text-xs font-bold">
                          <UserCheck className="w-4 h-4" />
                          <span>
                            {activeReview.autoClean
                              ? 'Ca thi hợp lệ tự động (Không có cảnh báo bất thường)'
                              : 'Đã công nhận kết quả thi hợp lệ'}
                          </span>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1.5 text-rose-500 text-xs font-bold">
                          <RotateCcw className="w-4 h-4" />
                          <span>Đã hủy kết quả & yêu cầu học viên thi lại</span>
                        </div>
                      )}
                      <div className="text-[11px] text-[#64748B] space-y-0.5">
                        <div>
                          Lý do AI phát hiện ban đầu:{' '}
                          {activeReview.aiDetectedReason || activeReview.cameraFlagReason}
                        </div>
                        {activeReview.instructorReviewNote && (
                          <div>Ghi chú giảng viên: {activeReview.instructorReviewNote}</div>
                        )}
                      </div>
                    </div>

                    {isAlertCase(activeReview) && (
                      <button
                        type="button"
                        onClick={() => setReopenEditId(activeReview.id)}
                        className="px-3 py-1.5 rounded-lg border border-line dark:border-line-dark hover:border-brand text-xs font-semibold cursor-pointer"
                      >
                        Điều chỉnh phán quyết
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <label className="block text-xs font-bold text-[#334155] dark:text-[#CBD5E1]">
                        Ghi chú xác nhận của Giảng viên (lưu vào biên bản ca thi & gửi thông báo cho học viên):
                      </label>
                      <input
                        type="text"
                        value={verdictNotes[activeReview.id] ?? ''}
                        onChange={(e) =>
                          setVerdictNotes((prev) => ({
                            ...prev,
                            [activeReview.id]: e.target.value,
                          }))
                        }
                        placeholder="Nhập nhận xét hậu kiểm hoặc chọn nhanh mẫu bên dưới..."
                        className="w-full px-3 py-2 rounded-xl text-xs bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark focus:outline-hidden focus:border-brand"
                      />
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {QUICK_VERDICT_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              setVerdictNotes((prev) => ({
                                ...prev,
                                [activeReview.id]: preset,
                              }))
                            }
                            className="px-2.5 py-1 rounded-lg bg-canvas dark:bg-canvas-dark hover:bg-[#ECFDF5] dark:hover:bg-brand/15 border border-line dark:border-line-dark text-[11px] text-muted dark:text-muted-dark cursor-pointer"
                          >
                            + {preset}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        disabled={submittingId === activeReview.id}
                        onClick={() => void submitVerdict('APPROVED')}
                        className="flex-1 min-w-[180px] inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-60 text-white text-xs font-bold cursor-pointer shadow-xs"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Công nhận kết quả thi</span>
                      </button>
                      <button
                        type="button"
                        disabled={submittingId === activeReview.id}
                        onClick={() => void submitVerdict('RETAKE_REQUIRED')}
                        className="flex-1 min-w-[180px] inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#EF4444]/12 hover:bg-[#EF4444]/20 disabled:opacity-60 text-[#EF4444] border border-[#EF4444]/30 text-xs font-bold cursor-pointer"
                      >
                        <AlertTriangle className="w-4 h-4" />
                        <span>Hủy bài & Yêu cầu thi lại</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Lightbox Phóng to Đối chiếu Toàn màn hình */}
      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="bg-slate-900 border border-slate-700 rounded-2xl max-w-4xl w-full p-5 space-y-4 text-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-sm sm:text-base font-bold">
                  Đối chiếu Bằng chứng Phòng thi · {lightbox.studentName}
                </h3>
                <p className="text-xs text-amber-300 mt-0.5">{lightbox.caption}</p>
              </div>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold cursor-pointer"
              >
                Đóng
              </button>
            </div>
            <div
              className={`grid grid-cols-1 ${
                lightbox.referenceUrl ? 'sm:grid-cols-2' : ''
              } gap-4`}
            >
              {lightbox.referenceUrl && (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-emerald-400">
                    Ảnh khuôn mặt mẫu trong Hồ sơ
                  </div>
                  <img
                    src={lightbox.referenceUrl}
                    alt="Ảnh khuôn mặt mẫu"
                    onError={() => markBroken(lightbox.referenceUrl!)}
                    className="w-full max-h-96 object-contain bg-slate-950 rounded-xl border border-emerald-500/40"
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-amber-300">
                  Ảnh chụp tự động tại thời điểm cảnh báo
                </div>
                <img
                  src={lightbox.evidenceUrl}
                  alt="Ảnh bằng chứng phòng thi"
                  onError={() => markBroken(lightbox.evidenceUrl)}
                  className="w-full max-h-96 object-contain bg-slate-950 rounded-xl border border-amber-500/40"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
