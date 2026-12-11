import React, { useState, useEffect } from 'react';
import {
  Copy,
  Check,
  Clock,
  ShieldCheck,
  AlertCircle,
  Download,
  ArrowRight,
  RotateCcw,
  Lock,
  LogIn,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import {
  formatVnd,
  formatTimestamp,
  generateCohortIcsContent,
  formatScheduleSlots,
} from '../utils/academyLogic';
import { CelebrationBotanicalSticker } from '../components/BotanicalStickers';
import { OrderReceipt } from '../types/domain';
import { orderApi, SepayOrderCreatedResponse } from '../services/order.api';
import { learningApi } from '../services/learning.api';

export const VietQrCheckoutView: React.FC<{ cohortCode: string }> = ({ cohortCode }) => {
  const {
    cohorts,
    courses,
    refreshEnrollments,
    currentUser,
    navigate,
    role,
  } = useAcademy();

  const targetCohort = cohorts.find(
    (c) =>
      c.code.toLowerCase() === cohortCode.toLowerCase() ||
      String(c.id) === String(cohortCode)
  );
  const course = targetCohort
    ? courses.find((cr) => cr.id === targetCohort.courseId)
    : undefined;

  const [paymentState, setPaymentState] = useState<'WAITING' | 'SUCCESS' | 'EXPIRED'>('WAITING');
  const [secondsLeft, setSecondsLeft] = useState<number>(900);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<OrderReceipt | null>(null);
  const [icsDownloaded, setIcsDownloaded] = useState(false);
  const [qrImageError, setQrImageError] = useState(false);
  const [order, setOrder] = useState<SepayOrderCreatedResponse | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [isRenewingOrder, setIsRenewingOrder] = useState<boolean>(false);
  const [isCheckingPayment, setIsCheckingPayment] = useState<boolean>(false);

  const computeRemainingSeconds = (expiresAtIso?: string): number => {
    if (!expiresAtIso) return 900;
    const diffSec = Math.floor((new Date(expiresAtIso).getTime() - Date.now()) / 1000);
    return Math.max(0, diffSec);
  };

  const finalizePaidOrder = React.useCallback(
    async (
      activeOrder: SepayOrderCreatedResponse,
      statusRes?: {
        orderCode?: string;
        paidAt?: string;
        transactionRef?: string;
        receipt?: OrderReceipt;
      }
    ) => {
      if (!targetCohort) return;
      await refreshEnrollments();
      const enrollmentsRes = await learningApi.getMyEnrollments();
      const matchedReceipt =
        statusRes?.receipt ??
        enrollmentsRes.receipts.find(
          (r) =>
            r.orderCode === (statusRes?.orderCode || activeOrder.orderCode) ||
            r.cohortCode === targetCohort.code
        );
      setReceipt(
        matchedReceipt ?? {
          orderCode: statusRes?.orderCode || activeOrder.orderCode,
          cohortCode: targetCohort.code,
          courseTitle: course?.title || targetCohort.name,
          amountVnd: activeOrder.amountVnd,
          paidAt: statusRes?.paidAt || new Date().toLocaleDateString('vi-VN'),
          bankName: activeOrder.bankName,
          transactionRef:
            statusRes?.transactionRef || `SEPAY-${statusRes?.orderCode || activeOrder.orderCode}`,
        }
      );
      setPaymentState('SUCCESS');
    },
    [course?.title, refreshEnrollments, targetCohort]
  );

  const initializeOrRenewOrder = React.useCallback(
    async (forceNew = false) => {
      if (!targetCohort || role !== 'STUDENT') return;
      try {
        setOrderError(null);
        if (forceNew) {
          setIsRenewingOrder(true);
        }
        const idempotencyKey = forceNew
          ? `idem-renew-${targetCohort.id}-${Date.now()}`
          : `idem-checkout-${targetCohort.id}`;
        let created = await orderApi.createCohortOrder(targetCohort.id, idempotencyKey, forceNew);

        if (created.status === 'PAID') {
          setOrder(created);
          await finalizePaidOrder(created);
          return;
        }

        let remaining = computeRemainingSeconds(created.expiresAt);
        // If backend returned an already-expired order, request a fresh 15-minute order
        if ((created.status === 'EXPIRED' || remaining <= 0) && !forceNew) {
          created = await orderApi.createCohortOrder(
            targetCohort.id,
            `idem-renew-${targetCohort.id}-${Date.now()}`,
            true
          );
          remaining = computeRemainingSeconds(created.expiresAt);
        }

        setOrder(created);
        setQrImageError(false);
        setSecondsLeft(remaining > 0 ? remaining : 900);
        setPaymentState('WAITING');
      } catch (err) {
        setOrderError(
          err instanceof Error ? err.message : 'Không thể khởi tạo đơn thanh toán SePay.'
        );
      } finally {
        setIsRenewingOrder(false);
      }
    },
    [finalizePaidOrder, role, targetCohort]
  );

  useEffect(() => {
    void initializeOrRenewOrder(false);
  }, [initializeOrRenewOrder]);

  const orderCode = order?.orderCode || '';
  const accountNumber = order?.accountNumber || '';
  const accountHolder = order?.accountHolder || '';

  useEffect(() => {
    if (paymentState !== 'WAITING' || !order) return;
    const timer = setInterval(() => {
      if (order.expiresAt) {
        const remaining = computeRemainingSeconds(order.expiresAt);
        setSecondsLeft(remaining);
        if (remaining <= 0) {
          setPaymentState('EXPIRED');
        }
      } else {
        setSecondsLeft((prev) => {
          if (prev <= 1) {
            setPaymentState('EXPIRED');
            return 0;
          }
          return prev - 1;
        });
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [paymentState, order]);

  // Poll GET /orders/:orderCode every 3 seconds in both WAITING and EXPIRED states
  // so that late bank webhooks arriving near/after the 15-minute mark still auto-unlock the course
  useEffect(() => {
    if (paymentState === 'SUCCESS' || !order?.orderCode || !targetCohort) return;
    let active = true;
    const pollTimer = setInterval(async () => {
      try {
        const statusRes = await orderApi.getOrderStatus(order.orderCode);
        if (!active) return;
        if (statusRes.status === 'PAID') {
          await finalizePaidOrder(order, statusRes);
        } else if (statusRes.status === 'EXPIRED' && paymentState === 'WAITING') {
          setSecondsLeft(0);
          setPaymentState('EXPIRED');
        }
      } catch {
        // Ignore transient network poll errors
      }
    }, 3000);
    return () => {
      active = false;
      clearInterval(pollTimer);
    };
  }, [finalizePaidOrder, order, paymentState, targetCohort]);

  const handleManualCheckPayment = async () => {
    if (!order?.orderCode) return;
    try {
      setIsCheckingPayment(true);
      setOrderError(null);
      const statusRes = await orderApi.getOrderStatus(order.orderCode);
      if (statusRes.status === 'PAID') {
        await finalizePaidOrder(order, statusRes);
      } else {
        setOrderError(
          `Hệ thống chưa ghi nhận biến động số dư cho mã đơn ${order.orderCode}. Nếu bạn chưa chuyển khoản, hãy nhấn "Tạo lại mã VietQR mới (15:00)" bên dưới.`
        );
      }
    } catch (err) {
      setOrderError(
        err instanceof Error ? err.message : 'Không thể kiểm tra trạng thái đơn hàng.'
      );
    } finally {
      setIsCheckingPayment(false);
    }
  };

  const handleCopy = (fieldKey: string, value: string) => {
    navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedField(fieldKey);
    setTimeout(() => setCopiedField(null), 1800);
  };

  const handleDownloadIcs = () => {
    if (!targetCohort) return;
    const content = generateCohortIcsContent(targetCohort, course?.title || targetCohort.name);
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `Lich-Hoc-${targetCohort.code}.ics`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setIcsDownloaded(true);
  };

  if (role !== 'STUDENT') {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-5">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/10 text-warning flex items-center justify-center mx-auto">
          <Lock className="w-7 h-7" />
        </div>
        <div className="space-y-2">
          <h1 className="text-xl sm:text-2xl font-bold text-ink dark:text-ink-dark">
            Yêu cầu đăng nhập tài khoản Học viên
          </h1>
          <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">
            Bạn cần đăng nhập tài khoản học viên để tiến hành ghi danh và thanh toán học phí đợt học{' '}
            <strong className="font-mono text-brand-hover dark:text-brand-bright">{cohortCode}</strong>.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => navigate('/login')}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer shadow-card"
          >
            <LogIn className="w-4 h-4" />
            <span>Đăng nhập tài khoản Học viên</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs sm:text-sm font-semibold text-ink dark:text-ink-dark cursor-pointer"
          >
            <span>Về trang chủ</span>
          </button>
        </div>
      </div>
    );
  }

  if (!targetCohort) {
    return (
      <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
        <AlertCircle className="w-10 h-10 text-amber-500 mx-auto" />
        <h1 className="text-lg font-bold text-ink dark:text-ink-dark">
          Không tìm thấy đợt khai giảng ({cohortCode})
        </h1>
        <button
          type="button"
          onClick={() => navigate('/courses')}
          className="px-4 py-2 rounded-lg bg-brand text-white text-xs font-semibold cursor-pointer"
        >
          Quay lại danh mục khóa học
        </button>
      </div>
    );
  }

  if (paymentState === 'SUCCESS' && receipt) {
    return (
      <div className="max-w-[780px] mx-auto px-6 py-12">
        <div className="rounded-xl bg-white dark:bg-surface-dark border-2 border-brand p-8 space-y-6 text-center shadow-card">
          <CelebrationBotanicalSticker className="w-20 h-20 mx-auto" />

          <div className="space-y-2">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-mono text-xs font-bold">
              ĐÃ XÁC NHẬN THANH TOÁN · MỞ KHÓA LỚP HỌC TỨC THÌ
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-ink dark:text-ink-dark">
              Ghi danh thành công đợt {targetCohort.code}
            </h1>
            <p className="text-sm text-muted dark:text-muted-dark max-w-xl mx-auto">
              Đã xác nhận khoản <span className="font-mono font-semibold text-brand-hover dark:text-brand-bright">{receipt.orderCode}</span> và mở lớp học cho <strong>{currentUser?.fullName}</strong>.
            </p>
          </div>

          {/* Transaction Receipt Card */}
          <div className="rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark p-5 text-left space-y-3 text-xs">
            <div className="flex items-center justify-between pb-2.5 border-b border-line dark:border-line-dark">
              <span className="font-semibold text-muted dark:text-muted-dark">
                BIÊN LAI ĐÓNG HỌC PHÍ ĐIỆN TỬ
              </span>
              <span className="font-mono font-bold text-brand">{receipt.transactionRef}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="text-muted dark:text-muted-dark">Mã đơn ghi danh:</div>
                <div className="font-mono font-bold text-ink dark:text-ink-dark">
                  {receipt.orderCode}
                </div>
              </div>
              <div>
                <div className="text-muted dark:text-muted-dark">Số tiền đã thanh toán:</div>
                <div className="font-mono font-bold text-brand-hover dark:text-brand-bright">
                  {formatVnd(receipt.amountVnd)}
                </div>
              </div>
              <div>
                <div className="text-muted dark:text-muted-dark">Đợt khai giảng &amp; Lịch học:</div>
                <div className="font-semibold text-ink dark:text-ink-dark">
                  {targetCohort.code} · {formatScheduleSlots(targetCohort.scheduleSlots)}
                </div>
              </div>
              <div>
                <div className="text-muted dark:text-muted-dark">Ngân hàng:</div>
                <div className="font-medium text-ink dark:text-ink-dark">
                  {receipt.bankName}
                </div>
              </div>
            </div>
          </div>

          {/* Actions: Download .ics Calendar & Enter Cohort Workspace */}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={handleDownloadIcs}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-semibold hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>
                {icsDownloaded
                  ? 'Đã tải tệp Lịch học (.ics)'
                  : `Tải Lịch Học Chuẩn (.ics) Cho ${targetCohort.code}`}
              </span>
            </button>

            <button
              type="button"
              onClick={() => navigate(`/app/cohorts/${targetCohort.id}`)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg bg-brand hover:bg-brand-hover text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              <span>Vào Không Gian Lớp Học Ngay</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1180px] mx-auto px-6 pt-8 pb-28 space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-ink dark:text-ink-dark">
          Thanh toán học phí qua VietQR
        </h1>
        <p className="text-sm text-muted dark:text-muted-dark">
          Quét mã bằng app ngân hàng, lớp học mở khóa ngay sau khi chuyển khoản.
        </p>
      </div>

      {orderError && (
        <div className="rounded-xl bg-danger/10 border border-danger/40 p-4 text-xs text-danger">
          {orderError}
        </div>
      )}

      {/* 2-Column Instant VietQR Bank Transfer Checkout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* LEFT COLUMN (6 cols): Order Summary & Instructions */}
        <div className="lg:col-span-6 space-y-6">
          <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-line dark:border-line-dark">
              <div>
                <div className="text-xs text-muted dark:text-muted-dark">
                  Thông tin đơn ghi danh trực tiếp
                </div>
                <div className="font-mono text-base font-bold text-brand-hover dark:text-brand-bright">
                  Mã đơn: {orderCode || 'Đang khởi tạo...'}
                </div>
              </div>
              <div
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-mono text-xs font-bold ${
                  paymentState === 'EXPIRED'
                    ? 'bg-red-500/10 text-danger'
                    : 'bg-amber-500/10 text-warning'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                <span>
                  {paymentState === 'EXPIRED'
                    ? 'Đơn đã hết hạn (00:00)'
                    : `Hết hạn sau: ${formatTimestamp(secondsLeft)}`}
                </span>
              </div>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="text-muted dark:text-muted-dark">Chương trình đào tạo:</div>
                <div className="text-sm font-bold text-ink dark:text-ink-dark mt-0.5">
                  {course?.title || targetCohort.name}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2">
                <div>
                  <div className="text-muted dark:text-muted-dark">Mã đợt khai giảng:</div>
                  <div className="font-mono font-semibold text-ink dark:text-ink-dark">
                    {targetCohort.code} ({targetCohort.curriculumVersion})
                  </div>
                </div>
                <div>
                  <div className="text-muted dark:text-muted-dark">Ngày khai giảng:</div>
                  <div className="font-mono font-semibold text-ink dark:text-ink-dark">
                    {targetCohort.startDate}
                  </div>
                </div>
                <div>
                  <div className="text-muted dark:text-muted-dark">Lịch học hàng tuần:</div>
                  <div className="font-medium text-ink dark:text-ink-dark">
                    {formatScheduleSlots(targetCohort.scheduleSlots)}
                  </div>
                </div>
                <div>
                  <div className="text-muted dark:text-muted-dark">Email học viên nhận lớp:</div>
                  <div className="font-mono font-medium text-ink dark:text-ink-dark">
                    {currentUser?.email}
                  </div>
                </div>
              </div>

              <div className="pt-4 border-t border-line dark:border-line-dark flex items-baseline justify-between">
                <span className="text-xs font-semibold text-ink dark:text-ink-dark">
                  Tổng học phí thanh toán:
                </span>
                <span className="text-2xl font-mono font-bold text-brand-hover dark:text-brand-bright">
                  {formatVnd(targetCohort.tuitionVnd)}
                </span>
              </div>
            </div>
          </div>

          {/* 3-Step Guide */}
          <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-4">
            <h2 className="text-sm font-bold text-ink dark:text-ink-dark">
              Thanh toán trong 3 bước
            </h2>
            <ol className="space-y-3 text-xs text-muted dark:text-muted-dark">
              <li className="flex items-start gap-3">
                <span className="font-mono font-bold px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright">
                  1
                </span>
                <span>
                  Mở <strong>App Ngân hàng bất kỳ</strong> (MBBank, Vietcombank, Techcombank, BIDV, ACB...) hoặc ví điện tử.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="font-mono font-bold px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright">
                  2
                </span>
                <span>
                  Quét <strong>mã VietQR bên phải</strong> — số tiền <strong className="font-mono">{formatVnd(targetCohort.tuitionVnd)}</strong> và nội dung chuyển khoản bắt buộc <strong className="font-mono text-brand-hover dark:text-brand-bright">{orderCode}</strong> sẽ được điền tự động.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="font-mono font-bold px-2 py-0.5 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright">
                  3
                </span>
                <span>
                  Hệ thống tự xác nhận và mở khóa lớp học sau vài giây.
                </span>
              </li>
            </ol>
          </div>
        </div>

        {/* RIGHT COLUMN (6 cols): Interactive VietQR Payment Box */}
        <div className="lg:col-span-6 space-y-5">
          <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-5">
            {/* Bank & Napas247 Header */}
            <div className="flex items-center justify-between pb-3 border-b border-line dark:border-line-dark">
              <div>
                <div className="text-xs font-bold text-ink dark:text-ink-dark">
                  {order?.bankName || 'Chuyển khoản nhanh Napas247'}
                </div>
                <div className="text-[11px] text-muted dark:text-muted-dark">
                  VietQR chính thức
                </div>
              </div>
              <span className="px-2.5 py-1 rounded bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright font-mono text-xs font-bold">
                VietQR 24/7
              </span>
            </div>

            {paymentState === 'EXPIRED' ? (
              <div className="rounded-xl bg-danger/10 border border-danger/40 p-8 text-center space-y-4">
                <AlertCircle className="w-10 h-10 text-danger mx-auto" />
                <div className="space-y-1">
                  <h3 className="text-base font-bold text-ink dark:text-ink-dark">
                    Mã VietQR Cho Đơn {orderCode} Đã Hết Thời Gian Giữ Chỗ
                  </h3>
                  <p className="text-xs text-muted dark:text-muted-dark">
                    Vừa chuyển khoản cho mã <span className="font-mono font-semibold">{orderCode}</span>? Hệ thống tự xác nhận, hoặc bấm kiểm tra bên dưới. Chưa chuyển? Tạo mã mới (15:00).
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                  <button
                    type="button"
                    disabled={isRenewingOrder}
                    onClick={() => {
                      void initializeOrRenewOrder(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-brand text-white text-xs font-semibold hover:bg-brand-hover disabled:opacity-60 cursor-pointer"
                  >
                    <RotateCcw className={`w-3.5 h-3.5 ${isRenewingOrder ? 'animate-spin' : ''}`} />
                    <span>
                      {isRenewingOrder
                        ? 'Đang khởi tạo mã VietQR mới...'
                        : 'Tạo lại mã VietQR mới (15:00)'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isCheckingPayment}
                    onClick={() => {
                      void handleManualCheckPayment();
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-ink dark:text-ink-dark text-xs font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-brand" />
                    <span>
                      {isCheckingPayment
                        ? 'Đang kiểm tra...'
                        : 'Tôi đã chuyển khoản — Kiểm tra lại'}
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* VietQR Code Card */}
                <div className="flex flex-col items-center justify-center p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                  <div className="bg-white p-3.5 rounded-xl border border-slate-200 shadow-card">
                    {order?.qrImageUrl && !qrImageError ? (
                      <img
                        src={order.qrImageUrl}
                        alt={`Mã VietQR thanh toán đơn ${orderCode}`}
                        onError={() => setQrImageError(true)}
                        className="w-44 h-44 object-contain"
                      />
                    ) : (
                      <div className="w-44 h-44 flex items-center justify-center text-xs text-slate-500 text-center p-4">
                        {order ? `Mã QR đơn ${orderCode}` : 'Đang tạo mã VietQR...'}
                      </div>
                    )}
                  </div>
                  <span className="text-[11px] text-muted dark:text-muted-dark mt-2">
                    Quét bằng app ngân hàng · Tự kiểm tra mỗi 3 giây
                  </span>
                </div>

                {/* Copyable Bank Transfer Details */}
                <div className="space-y-2.5 text-xs">
                  <div className="flex items-center justify-between p-3 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                    <div>
                      <div className="text-[11px] text-muted dark:text-muted-dark">
                        Chủ tài khoản thụ hưởng:
                      </div>
                      <div className="font-mono font-bold text-ink dark:text-ink-dark">
                        {accountHolder || '—'}
                      </div>
                    </div>
                    <ShieldCheck className="w-4 h-4 text-brand" />
                  </div>

                  <div className="flex items-center justify-between p-3 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                    <div>
                      <div className="text-[11px] text-muted dark:text-muted-dark">
                        Số tài khoản thụ hưởng:
                      </div>
                      <div className="font-mono text-sm font-bold text-ink dark:text-ink-dark">
                        {accountNumber || '—'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!accountNumber}
                      onClick={() => handleCopy('ACC', accountNumber)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand font-medium cursor-pointer"
                    >
                      {copiedField === 'ACC' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-brand" />
                          <span className="text-brand">Đã chép</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Sao chép</span>
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex items-center justify-between p-3 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
                    <div>
                      <div className="text-[11px] text-muted dark:text-muted-dark">
                        Số tiền chính xác:
                      </div>
                      <div className="font-mono text-sm font-bold text-ink dark:text-ink-dark">
                        {formatVnd(targetCohort.tuitionVnd)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopy('AMT', targetCohort.tuitionVnd.toString())}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand font-medium cursor-pointer"
                    >
                      {copiedField === 'AMT' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-brand" />
                          <span className="text-brand">Đã chép</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Sao chép</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Mandatory Transfer Content Highlighted in Emerald Mono */}
                  <div className="flex items-center justify-between p-3.5 rounded-lg bg-brand-soft/80 dark:bg-brand-soft-dark border border-brand">
                    <div>
                      <div className="text-[11px] font-semibold text-brand-strong dark:text-brand-bright">
                        Nội dung chuyển khoản (bắt buộc):
                      </div>
                      <div className="font-mono text-base font-bold text-brand-strong dark:text-brand-bright tracking-wide">
                        {orderCode || '—'}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!orderCode}
                      onClick={() => handleCopy('CODE', orderCode)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-brand text-white font-semibold hover:bg-brand-hover cursor-pointer"
                    >
                      {copiedField === 'CODE' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>Đã chép mã</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Sao chép mã</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Live SePay Webhook Polling Status Indicator */}
                <div className="flex flex-col sm:flex-row items-center justify-between gap-2.5 py-2.5 px-4 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs font-medium text-brand-hover dark:text-brand-bright">
                  <div className="flex items-center gap-2.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-brand animate-ping shrink-0" />
                    <span>Đang chờ ngân hàng xác nhận...</span>
                  </div>
                  <button
                    type="button"
                    disabled={isCheckingPayment}
                    onClick={() => {
                      void handleManualCheckPayment();
                    }}
                    className="shrink-0 px-2.5 py-1 rounded bg-white dark:bg-surface-dark border border-brand/40 hover:border-brand text-[11px] font-semibold text-brand-hover dark:text-brand-bright disabled:opacity-60 cursor-pointer"
                  >
                    {isCheckingPayment ? 'Đang kiểm tra...' : 'Kiểm tra ngay'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
