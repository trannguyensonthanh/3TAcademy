import React, { useState } from 'react';
import { Send, Calendar, Clock, Users, ArrowRight, RotateCcw, LogIn } from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { formatVnd, formatScheduleSlots } from '../utils/academyLogic';
import {
  AiTutorCompanionSticker,
  AvatarWithFallback,
} from '../components/BotanicalStickers';
import { FormattedChatMessage } from '../components/FormattedChatMessage';
import { catalogApi } from '../services/catalog.api';

interface AdvisorChatTurn {
  id: string;
  sender: 'USER' | 'AI';
  text: string;
  recommendedCohortCodes?: string[];
  timestamp: string;
}

const QUICK_PROMPTS = [
  'Mình mới bắt đầu học lập trình thì nên chọn lộ trình nào tại 3T Academy?',
  'Mình biết Python cơ bản, muốn chuyển sang làm AI Engineer thì nên đăng ký lớp nào?',
  'So sánh giúp mình lộ trình học AI và lập trình Backend?',
];

export const AiAdvisorView: React.FC = () => {
  const { cohorts, courses, enrolledCohortIds, navigate, role } = useAcademy();
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [messages, setMessages] = useState<AdvisorChatTurn[]>([
    {
      id: 'welcome-ai',
      sender: 'AI',
      text: 'Chào bạn! Mình là trợ lý tư vấn lộ trình của 3T Academy. Bạn muốn học hướng nào, hoặc đang ở trình độ nào?',
      recommendedCohortCodes: [],
      timestamp: 'Vừa xong',
    },
  ]);

  const generateAdvisorReply = async (promptText: string) => {
    const recentHistory = messages
      .filter((m) => !m.id.startsWith('welcome-') && !m.id.startsWith('reset-') && !m.id.startsWith('ai-err-'))
      .slice(-4)
      .map((m) => ({
        role: (m.sender === 'USER' ? 'user' : 'assistant') as 'user' | 'assistant',
        content: m.text,
      }));

    const userTurn: AdvisorChatTurn = {
      id: `u-${Date.now()}`,
      sender: 'USER',
      text: promptText,
      timestamp: 'Vừa xong',
    };
    setMessages((prev) => [...prev, userTurn]);
    setInput('');
    setIsStreaming(true);

    try {
      const apiRes = await catalogApi.askCareerAdvisor(promptText, undefined, recentHistory);
      const matchedCohort = apiRes.recommendedCohortId
        ? cohorts.find(
            (c) =>
              c.id === apiRes.recommendedCohortId ||
              c.code.toLowerCase() === String(apiRes.recommendedCohortId).toLowerCase()
          )
        : undefined;

      const recommendedCodes =
        apiRes.recommendedCohortCodes && apiRes.recommendedCohortCodes.length > 0
          ? apiRes.recommendedCohortCodes
          : matchedCohort
          ? [matchedCohort.code]
          : [];

      const aiTurn: AdvisorChatTurn = {
        id: `ai-${Date.now()}`,
        sender: 'AI',
        text: apiRes.replyText,
        recommendedCohortCodes: recommendedCodes,
        timestamp: 'Phản hồi tức thời',
      };
      setMessages((prev) => [...prev, aiTurn]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `ai-err-${Date.now()}`,
          sender: 'AI',
          text: 'Hiện tại kết nối tư vấn đang tạm bận. Bạn vui lòng thử gửi lại câu hỏi sau ít giây hoặc xem trực tiếp danh sách khóa học tại mục Các khóa học nhé!',
          timestamp: 'Vừa xong',
        },
      ]);
    } finally {
      setIsStreaming(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    void generateAdvisorReply(input.trim());
  };

  return (
    <div className="max-w-[1040px] mx-auto px-6 py-10 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-5">
        <div className="flex items-center gap-3.5">
          <AiTutorCompanionSticker className="w-12 h-12 shrink-0" />
          <div>
            <h1 className="text-xl font-bold text-ink dark:text-ink-dark">
              Trợ lý AI tư vấn lộ trình
            </h1>
            <p className="text-sm text-muted dark:text-muted-dark">
              Gợi ý lớp đúng trình độ, hợp lịch và mục tiêu của bạn.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() =>
            setMessages([
              {
                id: 'reset-ai',
                sender: 'AI',
                text: 'Phiên tư vấn đã được làm mới. Hãy chọn một câu hỏi gợi ý bên dưới hoặc nhập mục tiêu nghề nghiệp của bạn nhé!',
                recommendedCohortCodes: [],
                timestamp: 'Vừa xong',
              },
            ])
          }
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line dark:border-line-dark text-xs font-medium text-muted dark:text-muted-dark hover:text-ink dark:hover:text-white cursor-pointer whitespace-nowrap self-start sm:self-auto"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Làm mới hội thoại</span>
        </button>
      </div>

      {/* Quick Prompt Chips */}
      <div className="space-y-2">
        <div className="text-xs font-semibold text-muted dark:text-muted-dark">
          Câu hỏi phổ biến:
        </div>
        <div className="flex flex-wrap gap-2">
          {QUICK_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => generateAdvisorReply(prompt)}
              className="text-left px-3.5 py-2 rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card hover:border-brand text-xs font-medium text-ink dark:text-ink-dark transition-colors cursor-pointer"
            >
              “{prompt}”
            </button>
          ))}
        </div>
      </div>

      {/* Conversation Thread */}
      <div className="rounded-xl bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-6 space-y-6">
        <div className="space-y-6 max-h-[540px] overflow-y-auto pr-1">
          {messages.map((msg) => {
            const isAi = msg.sender === 'AI';
            const recCohorts = (msg.recommendedCohortCodes ?? [])
              .map((code) => cohorts.find((c) => c.code === code))
              .filter((c): c is NonNullable<typeof c> => Boolean(c));

            return (
              <div
                key={msg.id}
                className={`flex gap-3.5 ${isAi ? 'items-start' : 'items-start justify-end'}`}
              >
                {isAi && <AiTutorCompanionSticker className="w-9 h-9 shrink-0 mt-0.5" />}

                <div
                  className={`max-w-2xl rounded-xl p-4 space-y-4 ${
                    isAi
                      ? 'bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-ink dark:text-ink-dark'
                      : 'bg-brand text-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-4 text-[11px] opacity-80">
                    <span className="font-semibold">
                      {isAi ? 'Trợ lý AI' : 'Bạn'}
                    </span>
                    <span className="tabular-nums">{msg.timestamp}</span>
                  </div>

                  <FormattedChatMessage text={msg.text} isUser={!isAi} />

                  {/* Interactive Embedded Cohort Cards inside AI reply */}
                  {isAi && recCohorts.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                      {recCohorts.map((ch) => {
                        const course = courses.find((cr) => cr.id === ch.courseId);
                        return (
                          <div
                            key={ch.id}
                            className="rounded-lg bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card p-3.5 flex flex-col justify-between space-y-3"
                          >
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="tabular-nums font-bold text-brand-hover dark:text-brand-bright">
                                  {ch.code}
                                </span>
                              </div>
                              <div className="text-xs font-bold text-ink dark:text-ink-dark line-clamp-2">
                                {course?.title ?? ch.name}
                              </div>
                              <div className="space-y-1 text-[11px] text-muted dark:text-muted-dark pt-1">
                                <div className="flex items-center gap-1.5">
                                  <Calendar className="w-3 h-3 text-brand" />
                                  <span>Khai giảng: {ch.startDate}</span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <Clock className="w-3 h-3 text-brand" />
                                  <span>{formatScheduleSlots(ch.scheduleSlots)}</span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <Users className="w-3 h-3 text-brand" />
                                  <span>Đã ghi danh: {ch.enrolledCount} học viên</span>
                                </div>
                              </div>

                              {/* Instructor miniature */}
                              {ch.staff[0] && (
                                <div className="flex items-center gap-2 pt-1.5 border-t border-line dark:border-line-dark">
                                  <AvatarWithFallback
                                    src={ch.staff[0].avatarUrl}
                                    name={ch.staff[0].fullName}
                                    className="w-5 h-5 rounded-full"
                                  />
                                  <span className="text-[11px] text-ink dark:text-ink-dark truncate">
                                    GV: {ch.staff[0].fullName}
                                  </span>
                                </div>
                              )}
                            </div>

                            <div className="pt-2.5 border-t border-line dark:border-line-dark flex items-center justify-between gap-2">
                              <span className="tabular-nums text-xs font-bold text-ink dark:text-ink-dark">
                                {ch.tuitionVnd == null ? 'Chưa có học phí' : ch.tuitionVnd === 0 ? 'Miễn phí' : formatVnd(ch.tuitionVnd)}
                              </span>
                              {role === 'GUEST' ? (
                                <button
                                  type="button"
                                  onClick={() => navigate('/login')}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shadow-card"
                                >
                                  <LogIn className="w-3.5 h-3.5" />
                                  <span>Đăng nhập để ghi danh</span>
                                </button>
                              ) : role === 'STUDENT' ? (
                                enrolledCohortIds.includes(ch.id) ? (
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/app/cohorts/${ch.id}`)}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-brand-soft dark:bg-brand-soft-dark text-brand-strong dark:text-brand-bright text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                                  >
                                    <span>Vào lớp học</span>
                                    <ArrowRight className="w-3 h-3" />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/checkout/${ch.code}`)}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shadow-card"
                                  >
                                    <span>Ghi danh ngay</span>
                                    <ArrowRight className="w-3 h-3" />
                                  </button>
                                )
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const matchedCourse = courses.find((cr) => cr.id === ch.courseId);
                                    if (matchedCourse) {
                                      navigate(`/courses/${matchedCourse.slug}?cohort=${ch.code}`);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                                >
                                  <span>Xem chi tiết</span>
                                  <ArrowRight className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {isStreaming && (
            <div className="flex items-center gap-3 text-xs text-brand-hover dark:text-brand-bright font-medium">
              <AiTutorCompanionSticker className="w-7 h-7 animate-pulse" />
              <span>Đang tìm lớp phù hợp...</span>
            </div>
          )}
        </div>

        {/* Input Form */}
        <form
          onSubmit={handleSubmit}
          className="pt-4 border-t border-line dark:border-line-dark flex gap-2.5"
        >
          <input
            type="text"
            aria-label="Nhập câu hỏi tư vấn lộ trình học"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Nhập mục tiêu của bạn (VD: Mình biết SQL và Python cơ bản, muốn học RAG thực chiến)..."
            className="flex-1 px-4 py-2.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark text-xs sm:text-sm text-ink dark:text-ink-dark focus:outline-2 focus:outline-brand"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-brand hover:bg-brand-hover text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Gửi câu hỏi</span>
          </button>
        </form>
      </div>
    </div>
  );
};
