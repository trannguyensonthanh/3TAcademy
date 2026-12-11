import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Search,
  CheckCircle2,
  XCircle,
  ArrowLeft,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { catalogApi } from '../services/catalog.api';
import { CertificateRecord } from '../types/domain';
import { GraduationCertificateDiploma } from '../components/GraduationCertificateDiploma';

interface CertificateVerifyViewProps {
  initialCode?: string;
}

export const CertificateVerifyView: React.FC<CertificateVerifyViewProps> = ({ initialCode = '' }) => {
  const { navigate } = useAcademy();
  const [codeInput, setCodeInput] = useState(initialCode);
  const [isLoading, setIsLoading] = useState(false);
  const [searchedCode, setSearchedCode] = useState('');
  const [verifyState, setVerifyState] = useState<{
    found: boolean;
    message?: string;
    certificate: CertificateRecord | null;
  } | null>(null);

  const runVerification = async (rawCode: string) => {
    const trimmed = rawCode.trim();
    if (!trimmed) return;
    setIsLoading(true);
    setSearchedCode(trimmed);
    try {
      const res = await catalogApi.verifyCertificateByCode(trimmed);
      setVerifyState({
        found: Boolean(res.found && res.certificate),
        message: res.message,
        certificate: res.certificate,
      });
    } catch (err) {
      setVerifyState({
        found: false,
        message: err instanceof Error ? err.message : 'Không thể tra cứu văn bằng lúc này.',
        certificate: null,
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (initialCode.trim()) {
      setCodeInput(initialCode.trim());
      void runVerification(initialCode.trim());
    }
  }, [initialCode]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = codeInput.trim();
    if (!trimmed) return;
    navigate(`/certificates/verify/${encodeURIComponent(trimmed)}`);
    void runVerification(trimmed);
  };

  const cert = verifyState?.certificate;

  return (
    <div className="max-w-5xl mx-auto px-4 py-10 space-y-8">
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => navigate('/')}
          className="inline-flex items-center gap-2 text-xs font-semibold text-muted dark:text-muted-dark hover:text-brand cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Về trang chủ 3T Academy
        </button>
        <span className="px-3 py-1 rounded-full bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-semibold">
          Tra cứu văn bằng
        </span>
      </div>

      <div className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 sm:p-8 shadow-card space-y-5">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-extrabold text-ink dark:text-ink-dark flex items-center gap-2.5">
            <ShieldCheck className="w-6 h-6 text-brand" />
            Xác Thực Bằng Tốt Nghiệp Điện Tử
          </h1>
          <p className="text-sm text-muted dark:text-muted-dark">
            Nhập mã trên văn bằng (hoặc quét QR) để kiểm tra tính hợp lệ.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              placeholder="Ví dụ: 3T-CERT-2026-PY0041"
              className="w-full pl-10 pr-4 py-3 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-sm tabular-nums text-ink dark:text-ink-dark focus:outline-none focus:border-brand"
            />
          </div>
          <button
            type="submit"
            disabled={isLoading || !codeInput.trim()}
            className="px-6 py-3 rounded-xl bg-brand hover:bg-brand-hover disabled:opacity-50 text-white text-sm font-bold transition-colors cursor-pointer shrink-0"
          >
            {isLoading ? 'Đang xác thực...' : 'Kiểm tra văn bằng'}
          </button>
        </form>
      </div>

      {verifyState && !verifyState.found && (
        <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 p-6 flex items-start gap-4">
          <XCircle className="w-6 h-6 text-rose-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h2 className="text-base font-bold text-rose-900 dark:text-rose-200">
              Không tìm thấy văn bằng hợp lệ cho mã &ldquo;{searchedCode}&rdquo;
            </h2>
            <p className="text-sm text-rose-700 dark:text-rose-300">
              {verifyState.message ||
                'Mã chứng chỉ không tồn tại. Vui lòng kiểm tra lại từng ký tự.'}
            </p>
          </div>
        </div>
      )}

      {verifyState && verifyState.found && cert && (
        <div className="space-y-6">
          {cert.isRevoked ? (
            <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/40 border-2 border-rose-500 p-6 flex items-start gap-4">
              <ShieldAlert className="w-7 h-7 text-rose-600 shrink-0 mt-0.5" />
              <div className="space-y-1.5">
                <h2 className="text-lg font-extrabold text-rose-900 dark:text-rose-200">
                  CẢNH BÁO: VĂN BẰNG ĐÃ BỊ THU HỒI HIỆU LỰC
                </h2>
                <p className="text-sm text-rose-800 dark:text-rose-300">
                  Văn bằng mã số <strong className="tabular-nums">{cert.certificateCode}</strong> của{' '}
                  <strong>{cert.studentName}</strong> đã bị Hội đồng Khảo thí thu hồi.
                  {cert.revokedReason ? ` Lý do: ${cert.revokedReason}` : ''}
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl bg-brand-soft dark:bg-brand-soft-dark border border-brand/40 p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-brand shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-base font-bold text-brand-strong dark:text-brand-bright">
                    Văn bằng hợp lệ
                  </h2>
                  <p className="text-xs text-muted dark:text-muted-dark mt-0.5">
                    Cấp cho <strong>{cert.studentName}</strong> ({cert.studentEmail}) · Lớp{' '}
                    <strong className="tabular-nums">{cert.cohortCode}</strong> · Ngày cấp {cert.issuedAt}
                  </p>
                </div>
              </div>
              <span className="px-3 py-1 rounded-lg bg-brand text-white text-xs font-semibold">
                Đã xác thực
              </span>
            </div>
          )}

          {!cert.isRevoked && <GraduationCertificateDiploma certificate={cert} />}
        </div>
      )}
    </div>
  );
};
