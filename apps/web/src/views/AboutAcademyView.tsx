import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  BookOpen,
  Users,
  Clock,
  CheckSquare,
  Award,
  HeartHandshake,
  ArrowRight,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import {
  AiTutorCompanionSticker,
  CompetencyVerifiedShield,
} from '../components/BotanicalStickers';
import { useAsyncData } from '../hooks/useAsyncData';
import { catalogApi } from '../services/catalog.api';
import { Button } from '../components/ui';

const ACADEMY_STORY_STEPS = [
  {
    step: 'Bước 1',
    title: 'Chọn lớp vừa sức',
    description: 'Xác định trình độ và mục tiêu để bắt đầu đúng chỗ.',
    icon: BookOpen,
  },
  {
    step: 'Bước 2',
    title: 'Học tối cùng thầy cô',
    description: '2 buổi tối/tuần, giảng trực tiếp và code cùng bạn.',
    icon: Users,
  },
  {
    step: 'Bước 3',
    title: 'Trợ giảng AI 24/7',
    description: 'Ôn khuya gặp khó, AI chỉ ngay đúng phút video cần xem.',
    icon: Clock,
  },
  {
    step: 'Bước 4',
    title: 'Làm bài, được sửa',
    description: 'Bài tập mỗi buổi, đồ án được góp ý từng phần.',
    icon: CheckSquare,
  },
  {
    step: 'Bước 5',
    title: 'Tốt nghiệp có CV',
    description: 'Đồ án vào CV, luyện phỏng vấn 1-1 trước khi ứng tuyển.',
    icon: Award,
  },
];

export const AboutAcademyView: React.FC = () => {
  const { navigate } = useAcademy();
  const { data: faqsData } = useAsyncData(() => catalogApi.getFaqs(), []);
  const { data: publicSysConfig } = useAsyncData(() => catalogApi.getPublicSystemConfig(), []);
  const ACADEMY_FAQS = publicSysConfig?.faqs?.length ? publicSysConfig.faqs : (faqsData ?? []);
  const branding = publicSysConfig?.branding ?? {
    academyName: 'Học viện Công nghệ 3T Academy',
    tagline: 'Triết lý đào tạo tử tế & thực chất',
    hotline: '1900 636 809',
    supportEmail: 'academic@3t.edu.vn',
  };
  const [openFaqIds, setOpenFaqIds] = useState<string[]>([]);

  React.useEffect(() => {
    if (ACADEMY_FAQS.length > 0 && openFaqIds.length === 0) {
      setOpenFaqIds(ACADEMY_FAQS.slice(0, 1).map((f) => f.id));
    }
  }, [ACADEMY_FAQS, openFaqIds.length]);

  const toggleFaq = (id: string) => {
    setOpenFaqIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="max-w-[1120px] mx-auto px-6 pt-10 pb-28 space-y-16">
      {/* 1. Câu chuyện về Học viện — Chân thành, gần gũi, không có nút quét CV hay phỏng vấn AI */}
      <section className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-8 sm:p-10 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-semibold">
            <HeartHandshake className="w-3.5 h-3.5 text-brand" />
            <span>
              Về {branding.academyName} · {branding.tagline}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted dark:text-muted-dark">
            <span className="px-2.5 py-1 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark tabular-nums font-semibold">
              Hotline: {branding.hotline}
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark tabular-nums font-semibold">
              Email: {branding.supportEmail}
            </span>
          </div>
        </div>

        <h1 className="text-2xl sm:text-4xl font-bold text-ink dark:text-ink-dark leading-tight max-w-3xl">
          Học công nghệ, không phải tự bơi một mình
        </h1>

        <div className="space-y-4 text-sm sm:text-base text-muted dark:text-muted-dark leading-relaxed max-w-2xl">
          <p>
            Nhiều bạn mua khóa video thu sẵn rồi bỏ dở vì gặp lỗi không biết hỏi ai. 3T Academy học theo đợt cùng thầy cô thực chiến, có trợ giảng chữa bài và AI đồng hành — đi cùng bạn tới ngày có sản phẩm đi ứng tuyển.
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <Button onClick={() => navigate('/courses')} trailingIcon={<ArrowRight className="w-4 h-4" />}>
            Xem khóa học
          </Button>
          <Button variant="secondary" onClick={() => navigate('/advisor')}>
            Nhờ AI tư vấn
          </Button>
        </div>

        <div className="pt-2 grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-line dark:border-line-dark">
          <div className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-1">
            <div className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
              Cam kết chất lượng đầu ra
            </div>
            <div className="text-sm font-bold text-ink dark:text-ink-dark">
              Học thật, làm đồ án thật, không chạy theo lý thuyết suông
            </div>
          </div>
          <div className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-1">
            <div className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
              Sự đồng hành sát sao
            </div>
            <div className="text-sm font-bold text-ink dark:text-ink-dark">
              Mỗi lớp đều có Giảng viên chính &amp; Trợ giảng chữa bài từng tuần
            </div>
          </div>
          <div className="p-4 rounded-xl bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark space-y-1">
            <div className="text-xs font-semibold text-brand-hover dark:text-brand-bright">
              Linh hoạt cho người đi làm
            </div>
            <div className="text-sm font-bold text-ink dark:text-ink-dark">
              Học buổi tối, có bản ghi nét cao và tóm tắt nhanh khi bận việc
            </div>
          </div>
        </div>
      </section>

      {/* 2. Cách chúng mình đồng hành cùng học viên qua 5 bước */}
      <section className="space-y-6">
        <div className="space-y-2">
          <h2 className="text-2xl sm:text-3xl font-bold text-ink dark:text-ink-dark">
            Hành trình học tại 3T, 5 bước
          </h2>
        </div>

        <div className="space-y-4">
          {ACADEMY_STORY_STEPS.map((item) => {
            const Icon = item.icon;
            return (
              <article
                key={item.step}
                className="rounded-2xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 sm:p-7 flex items-start gap-4"
              >
                <div className="w-11 h-11 rounded-2xl bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright flex items-center justify-center shrink-0 mt-0.5">
                  <Icon className="w-5 h-5" />
                </div>
                <div className="space-y-1.5">
                  <div className="inline-block tabular-nums text-xs font-bold px-2.5 py-0.5 rounded bg-brand text-white">
                    {item.step}
                  </div>
                  <h3 className="text-base sm:text-lg font-bold text-ink dark:text-ink-dark leading-snug">
                    {item.title}
                  </h3>
                  <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">
                    {item.description}
                  </p>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* 3. CÂU HỎI THƯỜNG GẶP (ĐẶT ĐỘC QUYỀN TẠI TRANG VỀ HỌC VIỆN) */}
      <section className="space-y-6">
        <div className="flex items-center gap-3">
          <AiTutorCompanionSticker className="w-10 h-10 shrink-0" />
          <div>
            <h2 className="text-2xl sm:text-3xl font-bold text-ink dark:text-ink-dark">
              Những Câu Hỏi Thường Gặp
            </h2>
          </div>
        </div>

        <div className="space-y-3">
          {ACADEMY_FAQS.map((faq) => {
            const isOpen = openFaqIds.includes(faq.id);
            return (
              <div
                key={faq.id}
                className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card overflow-hidden"
              >
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => toggleFaq(faq.id)}
                  className="w-full flex items-center justify-between gap-4 p-5 text-left hover:bg-canvas dark:hover:bg-white/5 transition-colors cursor-pointer"
                >
                  <span className="text-sm sm:text-base font-bold text-ink dark:text-ink-dark">
                    {faq.question}
                  </span>
                  {isOpen ? (
                    <ChevronUp className="w-4 h-4 text-brand shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-muted shrink-0" />
                  )}
                </button>
                {isOpen && (
                  <div className="px-5 pb-5 pt-1 border-t border-line dark:border-line-dark text-sm text-muted dark:text-muted-dark leading-relaxed">
                    {faq.answer}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Bottom Simple Course Exploration Link */}
      <section className="rounded-xl bg-brand-soft/70 dark:bg-brand-soft-dark border border-brand p-6 sm:p-8 flex flex-col sm:flex-row items-center justify-between gap-6">
        <div className="flex items-center gap-4">
          <CompetencyVerifiedShield className="w-12 h-12 shrink-0" />
          <div className="space-y-1">
            <h3 className="text-lg font-bold text-ink dark:text-ink-dark">
              Sẵn sàng tìm lớp phù hợp?
            </h3>
          </div>
        </div>
        <button
          type="button"
          onClick={() => navigate('/courses')}
          className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs sm:text-sm font-semibold cursor-pointer whitespace-nowrap shrink-0"
        >
          <span>Xem khóa học</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </section>
    </div>
  );
};
