import React, { useState } from 'react';
import { ShieldCheck, CheckCircle2, ArrowRight, AlertCircle } from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { evaluatePasswordStrength } from '../utils/academyLogic';
import { CompetencyVerifiedShield } from '../components/BotanicalStickers';
import { authApi } from '../services/auth.api';
import { setAuthAccessToken, setAuthRefreshToken } from '../services/apiClient';

export const AuthView: React.FC<{ initialMode: 'LOGIN' | 'REGISTER' }> = ({
  initialMode,
}) => {
  const { setRole, setCurrentUser, navigate } = useAcademy();
  const [mode, setMode] = useState<'LOGIN' | 'REGISTER'>(initialMode);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const strength = evaluatePasswordStrength(password);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !email.includes('@')) {
      setErrorMsg('Vui lòng nhập địa chỉ Email hợp lệ.');
      return;
    }
    if (!password || password.length < 6) {
      setErrorMsg('Mật khẩu cần tối thiểu 6 ký tự.');
      return;
    }
    setErrorMsg(null);

    try {
      if (mode === 'REGISTER') {
        const res = await authApi.register(fullName, email, password);
        if (res.accessToken) {
          setAuthAccessToken(res.accessToken);
        }
        if (res.refreshToken) {
          setAuthRefreshToken(res.refreshToken);
        }
        if (res.user) {
          setCurrentUser(res.user);
        }
        setRole(res.user.role || 'STUDENT');
        navigate('/onboarding');
      } else {
        const res = await authApi.login(email, password);
        if (res.accessToken) {
          setAuthAccessToken(res.accessToken);
        }
        if (res.refreshToken) {
          setAuthRefreshToken(res.refreshToken);
        }
        if (res.user) {
          setCurrentUser(res.user);
        }
        const userRole = res.user.role || 'STUDENT';
        setRole(userRole);
        if (userRole === 'INSTRUCTOR') {
          navigate('/teach');
        } else if (userRole === 'ADMIN') {
          navigate('/admin');
        } else {
          navigate('/app');
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Đăng nhập / đăng ký thất bại. Vui lòng kiểm tra lại thông tin.');
    }
  };

  const handleGoogleOneTap = async () => {
    setErrorMsg(null);
    try {
      const envObj = (import.meta as any).env || {};
      const isDev = Boolean(envObj.DEV) || envObj.MODE !== 'production';
      const fallbackEmail = email.trim() && email.includes('@') ? email.trim() : 'an.student@3t.edu.vn';

      let idToken = '';
      const googleSdk = (window as any).google?.accounts?.id;
      if (googleSdk && envObj.VITE_GOOGLE_CLIENT_ID) {
        idToken = await new Promise<string>((resolve, reject) => {
          googleSdk.initialize({
            client_id: String(envObj.VITE_GOOGLE_CLIENT_ID),
            callback: (resp: { credential?: string }) => {
              if (resp?.credential) resolve(resp.credential);
              else reject(new Error('Không nhận được Google ID Token.'));
            },
          });
          googleSdk.prompt();
        });
      } else if (isDev) {
        idToken = `dev-google-oauth:${fallbackEmail}`;
      } else {
        setErrorMsg('Chưa cấu hình VITE_GOOGLE_CLIENT_ID trên môi trường Production.');
        return;
      }

      const res = await authApi.googleLogin(idToken);
      if (res.accessToken) {
        setAuthAccessToken(res.accessToken);
      }
      if (res.refreshToken) {
        setAuthRefreshToken(res.refreshToken);
      }
      if (res.user) {
        setCurrentUser(res.user);
      }
      const nextRole = res.user?.role || 'STUDENT';
      setRole(nextRole);
      if (nextRole === 'INSTRUCTOR') {
        navigate('/teach');
      } else if (nextRole === 'ADMIN') {
        navigate('/admin');
      } else if (res.isNewUser) {
        navigate('/onboarding');
      } else {
        navigate('/app');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Xác thực Google OAuth không thành công.');
    }
  };

  return (
    <div className="max-w-[1160px] mx-auto px-6 py-12">
      <div className="grid grid-cols-1 lg:grid-cols-12 rounded-2xl overflow-hidden bg-white dark:bg-surface-dark border border-line dark:border-line-dark shadow-card">
        {/* Left 5 Columns: Botanical Editorial Brand Panel */}
        <div className="lg:col-span-5 bg-gradient-to-br from-brand-soft/80 via-canvas to-white dark:from-brand-soft-dark dark:via-surface-dark dark:to-canvas-dark p-8 flex flex-col justify-between space-y-8 border-b lg:border-b-0 lg:border-r border-line dark:border-line-dark">
          <div className="space-y-4">
            <CompetencyVerifiedShield className="w-12 h-12" />
            <h1 className="text-2xl font-bold text-ink dark:text-ink-dark leading-snug">
              Một tài khoản cho cả hành trình học của bạn
            </h1>
            <p className="text-sm text-muted dark:text-muted-dark leading-relaxed">
              Học trực tiếp theo đợt, hỏi trợ giảng AI 24/7, nhận chứng chỉ tốt nghiệp.
            </p>
          </div>

          <div className="space-y-3 text-sm text-ink dark:text-ink-dark">
            {[
              'Lưu tiến độ trên mọi thiết bị',
              'Bài tập ngắn sau mỗi buổi',
              'Gợi ý lộ trình đúng mục tiêu',
            ].map((item) => (
              <div key={item} className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-brand shrink-0" />
                <span>{item}</span>
              </div>
            ))}
          </div>

          <div className="pt-4 border-t border-line dark:border-line-dark flex items-center gap-2 text-[11px] text-muted dark:text-muted-dark">
            <ShieldCheck className="w-4 h-4 text-brand" />
            <span>Đăng nhập an toàn, bảo mật.</span>
          </div>
        </div>

        {/* Right 7 Columns: Streamlined Auth Form + Google OAuth 1-Tap */}
        <div className="lg:col-span-7 p-8 sm:p-10 space-y-6">
          {/* Mode Switcher Tabs (Max 2 tabs) */}
          <div className="flex items-center justify-between gap-4 pb-4 border-b border-line dark:border-line-dark">
            <div className="inline-flex p-1 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark">
              <button
                type="button"
                onClick={() => {
                  setMode('LOGIN');
                  navigate('/login');
                }}
                className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'LOGIN'
                    ? 'bg-white dark:bg-surface-dark text-ink dark:text-ink-dark shadow-card'
                    : 'text-muted dark:text-muted-dark'
                }`}
              >
                Đăng nhập
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('REGISTER');
                  navigate('/register');
                }}
                className={`px-4 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  mode === 'REGISTER'
                    ? 'bg-white dark:bg-surface-dark text-ink dark:text-ink-dark shadow-card'
                    : 'text-muted dark:text-muted-dark'
                }`}
              >
                Tạo tài khoản mới
              </button>
            </div>

            <span className="text-xs text-muted dark:text-muted-dark">
              Cổng tài khoản 3T Academy
            </span>
          </div>

          {/* Google Sign-In Button */}
          <div>
            <button
              type="button"
              onClick={handleGoogleOneTap}
              className="w-full flex items-center justify-center gap-3 py-3 px-4 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark hover:border-brand text-xs sm:text-sm font-semibold text-ink dark:text-ink-dark transition-colors cursor-pointer"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.13-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                />
              </svg>
              <span>Tiếp tục với tài khoản Google</span>
            </button>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-muted dark:text-muted-dark">
            <div className="h-px flex-1 bg-line dark:bg-line-dark" />
            <span>HOẶC DÙNG EMAIL</span>
            <div className="h-px flex-1 bg-line dark:bg-line-dark" />
          </div>

          {errorMsg && (
            <div className="flex items-center gap-2 p-3 rounded-lg bg-danger/10 border border-danger/40 text-xs text-danger font-medium">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'REGISTER' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="auth-fullname"
                  className="block text-xs font-semibold text-ink dark:text-ink-dark"
                >
                  Họ và tên (in trên chứng chỉ)
                </label>
                <input
                  id="auth-fullname"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark transition-colors focus:outline-none focus:border-brand focus-visible:ring-2 focus-visible:ring-brand/30 text-sm text-ink dark:text-ink-dark"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="auth-email"
                className="block text-xs font-semibold text-ink dark:text-ink-dark"
              >
                Địa chỉ Email
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark transition-colors focus:outline-none focus:border-brand focus-visible:ring-2 focus-visible:ring-brand/30 tabular-nums text-sm text-ink dark:text-ink-dark"
              />
            </div>

            <div className="space-y-2">
              <label
                htmlFor="auth-password"
                className="block text-xs font-semibold text-ink dark:text-ink-dark"
              >
                Mật khẩu
              </label>
              <input
                id="auth-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-canvas dark:bg-canvas-dark border border-line dark:border-line-dark transition-colors focus:outline-none focus:border-brand focus-visible:ring-2 focus-visible:ring-brand/30 tabular-nums text-sm text-ink dark:text-ink-dark"
              />

              {/* Live Red -> Amber -> Green Password Strength Bar */}
              <div className="space-y-1.5 pt-1">
                <div className="grid grid-cols-3 gap-1.5 h-1.5">
                  <div
                    className={`rounded-full transition-colors ${
                      strength.score >= 1
                        ? strength.level === 'WEAK'
                          ? 'bg-danger'
                          : strength.level === 'MEDIUM'
                          ? 'bg-warning'
                          : 'bg-brand'
                        : 'bg-line dark:bg-line-dark'
                    }`}
                  />
                  <div
                    className={`rounded-full transition-colors ${
                      strength.score >= 2
                        ? strength.level === 'MEDIUM'
                          ? 'bg-warning'
                          : 'bg-brand'
                        : 'bg-line dark:bg-line-dark'
                    }`}
                  />
                  <div
                    className={`rounded-full transition-colors ${
                      strength.score >= 3 ? 'bg-brand' : 'bg-line dark:bg-line-dark'
                    }`}
                  />
                </div>
                <div
                  className={`text-[11px] font-medium ${
                    strength.level === 'WEAK'
                      ? 'text-danger'
                      : strength.level === 'MEDIUM'
                      ? 'text-warning'
                      : strength.level === 'STRONG'
                      ? 'text-brand'
                      : 'text-muted dark:text-muted-dark'
                  }`}
                >
                  Độ mạnh mật khẩu: {strength.label}
                </div>
              </div>
            </div>

            <div className="pt-2 flex flex-col sm:flex-row gap-3">
              <button
                type="submit"
                className="flex-1 inline-flex items-center justify-center gap-2 py-3 px-5 rounded-lg bg-brand hover:bg-brand-hover text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                <span>{mode === 'LOGIN' ? 'Đăng nhập' : 'Tạo tài khoản'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
