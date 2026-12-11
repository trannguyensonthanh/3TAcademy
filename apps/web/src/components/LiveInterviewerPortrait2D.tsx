import React, { useEffect, useState } from 'react';
import { Mic, MicOff, Volume2 } from 'lucide-react';

interface LiveInterviewerPortrait2DProps {
  interviewerName: string;
  interviewerTitle: string;
  companyName: string;
  gender: 'male' | 'female';
  isSpeaking: boolean;
  isListeningToCandidate: boolean;
  isThinking: boolean;
  aiWaveBars: number[];
  candidateName: string;
  micWaveBars: number[];
}

/**
 * Khung hình Video Call 1-1 chuẩn Google Meet với Nhân vật Người phỏng vấn 2D Bán thân Tương tác:
 * - Chớp mắt tự nhiên ngẫu nhiên mỗi 3.2s - 4.8s.
 * - Khớp khẩu hình miệng 4 mức độ mở trực tiếp theo phổ âm thanh TTS thời gian thực (`aiWaveBars`).
 * - Nghiêng/gật đầu nhẹ chăm chú khi ứng viên đang trình bày qua Micro (`isListeningToCandidate`).
 * - Kèm ô Picture-in-Picture (PiP) của chính Ứng viên ở góc dưới bên phải như cuộc gọi trực tuyến thật.
 */
export const LiveInterviewerPortrait2D: React.FC<LiveInterviewerPortrait2DProps> = ({
  interviewerName,
  interviewerTitle,
  companyName,
  gender,
  isSpeaking,
  isListeningToCandidate,
  isThinking,
  aiWaveBars,
  candidateName,
  micWaveBars,
}) => {
  const [isBlinking, setIsBlinking] = useState(false);

  useEffect(() => {
    let blinkTimeout: number | undefined;
    let nextCycleTimeout: number | undefined;

    const scheduleBlink = () => {
      const delayMs = 3100 + Math.random() * 1900;
      nextCycleTimeout = window.setTimeout(() => {
        setIsBlinking(true);
        blinkTimeout = window.setTimeout(() => {
          setIsBlinking(false);
          scheduleBlink();
        }, 135);
      }, delayMs);
    };

    scheduleBlink();
    return () => {
      if (blinkTimeout) window.clearTimeout(blinkTimeout);
      if (nextCycleTimeout) window.clearTimeout(nextCycleTimeout);
    };
  }, []);

  // Tính độ mở khẩu hình (0..1) từ biên độ trung bình sóng âm giọng đọc
  const avgEnergy =
    aiWaveBars.length > 0
      ? aiWaveBars.reduce((acc, v) => acc + v, 0) / aiWaveBars.length
      : 10;
  const mouthOpenRatio = isSpeaking
    ? Math.max(0.14, Math.min(1, (avgEnergy - 9) / 22))
    : 0;

  const mouthRx = isSpeaking ? 8.5 + mouthOpenRatio * 3.5 : 9;
  const mouthRy = isSpeaking ? 2.2 + mouthOpenRatio * 7.2 : 1.2;

  const candidateInitials = candidateName
    .split(' ')
    .filter(Boolean)
    .slice(-2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

  const headTransform = isListeningToCandidate
    ? 'translate(0, 2)'
    : isThinking
    ? 'translate(0, 3) rotate(-1.5 200 135)'
    : isSpeaking && mouthOpenRatio > 0.45
    ? 'translate(0, -1.5)'
    : 'translate(0, 0)';

  const isFemale = gender === 'female';

  return (
    <div className="relative w-full aspect-[16/9] min-h-[260px] rounded-2xl overflow-hidden bg-gradient-to-b from-slate-deep via-ink-panel-dark to-ink border border-slate-700/70 shadow-raised select-none">
      {/* Phông nền văn phòng công nghệ hiện đại mờ nhẹ (Bokeh Office Studio) */}
      <svg
        viewBox="0 0 400 225"
        className="w-full h-full object-cover"
        aria-label={`Khung hình phỏng vấn trực tuyến cùng ${interviewerName}`}
      >
        <defs>
          <linearGradient id="officeWallGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#243247" />
            <stop offset="100%" stopColor="#131C2B" />
          </linearGradient>
          <radialGradient id="studioWarmGlow" cx="50%" cy="38%" r="55%">
            <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.12" />
            <stop offset="65%" stopColor="#10B981" stopOpacity="0.06" />
            <stop offset="100%" stopColor="#0F172A" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="suitGradMale" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1E293B" />
            <stop offset="100%" stopColor="#0F172A" />
          </linearGradient>
          <linearGradient id="suitGradFemale" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0F766E" />
            <stop offset="100%" stopColor="#115E59" />
          </linearGradient>
        </defs>

        <rect width="400" height="225" fill="url(#officeWallGrad)" />
        <rect width="400" height="225" fill="url(#studioWarmGlow)" />

        {/* Cửa sổ kính & kệ sách văn phòng phía xa tạo chiều sâu phòng họp */}
        <rect x="26" y="24" width="92" height="118" rx="8" fill="#1E293B" opacity="0.55" stroke="#334155" strokeWidth="1" />
        <line x1="26" y1="64" x2="118" y2="64" stroke="#334155" strokeWidth="1" opacity="0.6" />
        <rect x="38" y="42" width="24" height="18" rx="2" fill="#334155" opacity="0.65" />
        <rect x="68" y="38" width="16" height="22" rx="2" fill="#0D9488" opacity="0.35" />
        <rect x="40" y="78" width="46" height="8" rx="2" fill="#475569" opacity="0.45" />

        <rect x="284" y="28" width="90" height="110" rx="8" fill="#0F172A" opacity="0.45" stroke="#334155" strokeWidth="1" />
        <circle cx="330" cy="72" r="24" fill="#10B981" opacity="0.08" />
        <path d="M318 118c4-14 10-22 14-26 4 6 8 14 10 26z" fill="#10B981" opacity="0.28" />
        <rect x="316" y="116" width="28" height="16" rx="4" fill="#475569" opacity="0.55" />

        {/* Bàn làm việc phía trước */}
        <rect x="0" y="206" width="400" height="20" fill="#0B111D" opacity="0.85" />

        {/* Tóc sau cho nhân vật Nữ */}
        {isFemale && (
          <g transform={headTransform} style={{ transition: 'transform 220ms ease-out' }}>
            <path
              d="M150 96c0-34 22-54 50-54s50 20 50 54c0 24-5 50-12 62h-76c-7-12-12-38-12-62z"
              fill="#1C2434"
            />
          </g>
        )}

        {/* Phần vai & Áo vest công sở lịch sự */}
        <g>
          <path
            d="M108 226c8-42 38-64 92-64s84 22 92 64z"
            fill={isFemale ? 'url(#suitGradFemale)' : 'url(#suitGradMale)'}
            stroke="#334155"
            strokeWidth="1"
          />
          {/* Cổ áo sơ mi trắng bên trong */}
          <path d="M174 162l26 42 26-42-12-6h-28z" fill="#F8FAFC" />
          {!isFemale && <path d="M196 172h8l3 28-7 8-7-8z" fill="#059669" opacity="0.88" />}
          <path d="M168 162l32 44-16 18-28-54z" fill={isFemale ? '#0D9488' : '#1E293B'} opacity="0.9" />
          <path d="M232 162l-32 44 16 18 28-54z" fill={isFemale ? '#0D9488' : '#1E293B'} opacity="0.9" />
        </g>

        {/* Cổ nhân vật */}
        <rect x="185" y="138" width="30" height="30" rx="10" fill="#EBB99A" />
        <path d="M185 148c5 6 25 6 30 0v8c-6 6-24 6-30 0z" fill="#D49E7D" opacity="0.55" />

        {/* Phần Đầu + Khuôn mặt + Biểu cảm động */}
        <g transform={headTransform} style={{ transition: 'transform 180ms ease-out' }}>
          {/* Tai trái & phải */}
          <ellipse cx="155" cy="104" rx="7" ry="12" fill="#EBB99A" />
          <ellipse cx="245" cy="104" rx="7" ry="12" fill="#EBB99A" />

          {/* Khuôn mặt */}
          <rect x="158" y="54" width="84" height="94" rx="38" fill="#F3C6A8" />

          {/* Mái tóc */}
          {isFemale ? (
            <path
              d="M154 92c2-30 20-46 46-46s44 16 46 46c-8-16-20-24-38-26-14 8-32 14-54 26z"
              fill="#1C2434"
            />
          ) : (
            <path
              d="M156 88c0-26 18-42 44-42s44 15 44 42c-5-12-16-19-32-20-12 0-26 4-38 11-8 2-14 5-18 9z"
              fill="#1E293B"
            />
          )}

          {/* Chân mày tự nhiên */}
          <path
            d={isSpeaking ? 'M172 86q10-4 19-1' : 'M172 88q10-3 19 0'}
            stroke="#1E293B"
            strokeWidth="2.6"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d={isSpeaking ? 'M209 85q9-3 19 1' : 'M209 88q9-3 19 0'}
            stroke="#1E293B"
            strokeWidth="2.6"
            strokeLinecap="round"
            fill="none"
          />

          {/* Đôi mắt (chớp mắt tự nhiên) */}
          {isBlinking ? (
            <>
              <path d="M174 98q8 3 16 0" stroke="#1E293B" strokeWidth="2.4" strokeLinecap="round" fill="none" />
              <path d="M210 98q8 3 16 0" stroke="#1E293B" strokeWidth="2.4" strokeLinecap="round" fill="none" />
            </>
          ) : (
            <>
              <ellipse cx="182" cy="98" rx="7.5" ry="4.8" fill="#FFFFFF" />
              <circle cx="182" cy={isThinking ? 99.2 : 98} r="3.4" fill="#1E293B" />
              <circle cx="183.3" cy="96.8" r="1.1" fill="#FFFFFF" />

              <ellipse cx="218" cy="98" rx="7.5" ry="4.8" fill="#FFFFFF" />
              <circle cx="218" cy={isThinking ? 99.2 : 98} r="3.4" fill="#1E293B" />
              <circle cx="219.3" cy="96.8" r="1.1" fill="#FFFFFF" />
            </>
          )}

          {/* Gọng kính thanh lịch cho Nam Tech Lead */}
          {!isFemale && (
            <g stroke="#334155" strokeWidth="1.8" fill="none" opacity="0.88">
              <rect x="169" y="91" width="25" height="15" rx="5" />
              <rect x="206" y="91" width="25" height="15" rx="5" />
              <line x1="194" y1="97" x2="206" y2="97" />
            </g>
          )}

          {/* Sống mũi tinh tế */}
          <path d="M200 98v14q-2 3 3 4" stroke="#D49E7D" strokeWidth="2" strokeLinecap="round" fill="none" />

          {/* Khẩu hình miệng khớp thời gian thực theo biên độ giọng nói */}
          {isSpeaking ? (
            <g>
              <ellipse cx="200" cy="127" rx={mouthRx} ry={mouthRy} fill="#7F1D1D" />
              {mouthOpenRatio > 0.25 && (
                <path
                  d={`M${200 - mouthRx + 2} 124.5h${(mouthRx - 2) * 2}`}
                  stroke="#F8FAFC"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              )}
              <ellipse cx="200" cy={127 + mouthRy * 0.38} rx={mouthRx * 0.55} ry={mouthRy * 0.42} fill="#EF4444" opacity="0.7" />
            </g>
          ) : (
            <path
              d={
                isListeningToCandidate
                  ? 'M190 126q10 6 20 0'
                  : 'M191 126.5q9 4.5 18 0'
              }
              stroke="#9A3412"
              strokeWidth="2.5"
              strokeLinecap="round"
              fill="none"
            />
          )}
        </g>
      </svg>

      {/* Nhãn trạng thái nhẹ nhàng góc trên bên trái (chuẩn Google Meet) */}
      <div className="absolute top-3 left-3 flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-900/75 backdrop-blur-md border border-white/10 text-xs text-slate-100">
        {isSpeaking ? (
          <>
            <Volume2 className="w-3.5 h-3.5 text-emerald-400 animate-pulse" />
            <span>Đang trao đổi</span>
          </>
        ) : isThinking ? (
          <>
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
            <span>Đang ghi chú câu trả lời...</span>
          </>
        ) : isListeningToCandidate ? (
          <>
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
            <span>Đang lắng nghe bạn trình bày</span>
          </>
        ) : (
          <>
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            <span>Đang chờ câu trả lời của bạn</span>
          </>
        )}
      </div>

      {/* Bảng tên Người phỏng vấn góc dưới bên trái */}
      <div className="absolute bottom-3 left-3 max-w-[65%] px-3 py-1.5 rounded-xl bg-slate-950/75 backdrop-blur-md border border-white/10">
        <div className="text-xs sm:text-sm font-semibold text-white truncate">
          {interviewerName}
        </div>
        <div className="text-[11px] text-slate-300 truncate">
          {interviewerTitle} · {companyName}
        </div>
      </div>

      {/* Ô nhỏ của Ứng viên (Self-View PiP) góc dưới bên phải như cuộc gọi trực tuyến thật */}
      <div className="absolute bottom-3 right-3 w-28 sm:w-36 h-20 sm:h-24 rounded-xl bg-slate-900/90 backdrop-blur-md border border-white/15 shadow-raised flex flex-col items-center justify-center p-2">
        <div
          className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-bold transition-all ${
            isListeningToCandidate
              ? 'bg-emerald-500 text-white ring-4 ring-emerald-400/30'
              : 'bg-slate-700 text-slate-200'
          }`}
        >
          {candidateInitials || 'UV'}
        </div>
        <div className="mt-1.5 flex items-center gap-1 text-[10px] text-slate-200 max-w-full truncate">
          {isListeningToCandidate ? (
            <Mic className="w-3 h-3 text-emerald-400 shrink-0" />
          ) : (
            <MicOff className="w-3 h-3 text-slate-400 shrink-0" />
          )}
          <span className="truncate">Bạn ({candidateName.split(' ').pop()})</span>
        </div>
        {isListeningToCandidate && (
          <div className="mt-1 h-3 flex items-center gap-0.5">
            {micWaveBars.slice(0, 6).map((h, i) => (
              <span
                key={i}
                className="w-1 rounded-full bg-emerald-400 transition-all duration-75"
                style={{ height: `${Math.max(3, Math.min(12, Math.round(h / 3.2)))}px` }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
