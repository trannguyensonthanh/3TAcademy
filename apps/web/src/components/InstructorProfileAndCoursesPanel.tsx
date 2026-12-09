import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Award,
  BookOpen,
  Building2,
  CheckCircle2,
  Edit3,
  ExternalLink,
  GraduationCap,
  Layers,
  Loader2,
  Mail,
  Phone,
  Plus,
  Save,
  Trash2,
  Users,
} from 'lucide-react';
import { useAcademy } from '../context/AcademyContext';
import { AvatarWithFallback } from './BotanicalStickers';
import {
  teachApi,
  type InstructorManagedCourseDto,
  type InstructorProfileDto,
  type InstructorSyllabusLessonDto,
} from '../services/teach.api';

// ============================================================================
// 1. TRANG QUẢN LÝ HỒ SƠ CHUYÊN MÔN GIẢNG VIÊN (/teach/profile — Đề cương 3.4)
// ============================================================================
export const InstructorProfileWorkspace: React.FC = () => {
  const { currentUser, setCurrentUser } = useAcademy();
  const [profile, setProfile] = useState<InstructorProfileDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [fullName, setFullName] = useState('');
  const [headline, setHeadline] = useState('');
  const [organization, setOrganization] = useState('');
  const [yearsOfExperience, setYearsOfExperience] = useState<number>(5);
  const [phone, setPhone] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [githubUrl, setGithubUrl] = useState('');
  const [linkedinUrl, setLinkedinUrl] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [bio, setBio] = useState('');
  const [expertiseSummaryMd, setExpertiseSummaryMd] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    teachApi
      .getInstructorProfile()
      .then((res) => {
        if (cancelled) return;
        setProfile(res);
        setFullName(res.fullName || '');
        setHeadline(res.headline || '');
        setOrganization(res.organization || '');
        setYearsOfExperience(res.yearsOfExperience ?? 5);
        setPhone(res.phone || '');
        setAvatarUrl(res.avatarUrl || '');
        setGithubUrl(res.githubUrl || '');
        setLinkedinUrl(res.linkedinUrl || '');
        setWebsiteUrl(res.websiteUrl || '');
        setBio(res.bio || '');
        setExpertiseSummaryMd(res.expertiseSummaryMd || '');
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setSaving(true);
    try {
      const res = await teachApi.updateInstructorProfile({
        fullName: fullName.trim(),
        headline: headline.trim(),
        organization: organization.trim(),
        yearsOfExperience: Number(yearsOfExperience) || 0,
        phone: phone.trim(),
        avatarUrl: avatarUrl.trim(),
        githubUrl: githubUrl.trim(),
        linkedinUrl: linkedinUrl.trim(),
        websiteUrl: websiteUrl.trim(),
        bio: bio.trim(),
        expertiseSummaryMd: expertiseSummaryMd.trim(),
      });
      if (profile) {
        setProfile({
          ...profile,
          ...res.profile,
        });
      }
      if (currentUser && res.profile.fullName) {
        setCurrentUser({
          ...currentUser,
          fullName: res.profile.fullName,
          avatarUrl: res.profile.avatarUrl || currentUser.avatarUrl,
        });
      }
      setNotice({
        type: 'success',
        text: 'Đã lưu hồ sơ chuyên môn giảng viên và đồng bộ lên trang thông tin khóa học công khai.',
      });
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể cập nhật hồ sơ giảng viên lúc này.',
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading && !profile) {
    return (
      <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-10 text-center text-xs text-[#475569] dark:text-[#94A3B8]">
        Đang tải hồ sơ chuyên môn giảng viên...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
            HỒ SƠ HỌC THUẬT &amp; THÔNG TIN GIẢNG VIÊN
          </div>
          <h1 className="text-xl sm:text-2xl font-bold">
            Quản lý Thông tin Chuyên môn Giảng viên
          </h1>
          <p className="text-xs sm:text-sm text-[#475569] dark:text-[#94A3B8]">
            Thông tin học hàm/học vị, đơn vị công tác và tóm tắt chuyên môn được hiển thị trực tiếp trên trang chi tiết khóa học và chứng chỉ học viên.
          </p>
        </div>
      </div>

      {notice && (
        <div
          className={`p-4 rounded-xl text-xs font-bold flex items-center gap-2 ${
            notice.type === 'success'
              ? 'bg-[#D1FAE5] dark:bg-emerald-950/60 text-[#065F46] dark:text-emerald-300 border border-[#10B981]/30'
              : 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Cột trái: Danh thiếp học thuật xem trước (Live Preview) */}
        <div className="lg:col-span-5 bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-5">
          <div className="flex items-start gap-4">
            {avatarUrl.trim() ? (
              <img
                src={avatarUrl.trim()}
                alt={fullName}
                className="w-16 h-16 rounded-2xl object-cover border border-[#10B981]/40 shrink-0"
              />
            ) : (
              <AvatarWithFallback name={fullName || 'Giảng viên'} className="w-16 h-16 rounded-2xl shrink-0" />
            )}
            <div className="space-y-1 min-w-0">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300 text-[10px] font-mono font-bold">
                <GraduationCap className="w-3 h-3" />
                <span>GIẢNG VIÊN CHÍNH THỨC</span>
              </span>
              <h2 className="text-lg font-bold text-[#0F172A] dark:text-white truncate">
                {fullName || 'Giảng viên'}
              </h2>
              <p className="text-xs font-semibold text-[#059669] dark:text-[#34D399]">
                {headline || 'Chuyên gia Đào tạo Công nghệ'}
              </p>
              {organization && (
                <p className="text-xs text-[#475569] dark:text-[#94A3B8] inline-flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#10B981]" />
                  <span>{organization}</span>
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]">
              <div className="text-[#475569] dark:text-[#94A3B8]">Kinh nghiệm</div>
              <div className="font-mono font-bold text-base text-[#10B981] mt-0.5">
                {yearsOfExperience || 0} năm
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]">
              <div className="text-[#475569] dark:text-[#94A3B8]">Khóa &amp; Lớp phụ trách</div>
              <div className="font-mono font-bold text-base mt-0.5">
                {profile?.stats.assignedCoursesCount ?? 0} khóa · {profile?.stats.assignedCohortsCount ?? 0} lớp
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]">
              <div className="text-[#475569] dark:text-[#94A3B8]">Học viên theo học</div>
              <div className="font-mono font-bold text-base mt-0.5">
                {profile?.stats.totalStudentsCount ?? 0} học viên
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]">
              <div className="text-[#475569] dark:text-[#94A3B8]">Tổng số buổi giảng</div>
              <div className="font-mono font-bold text-base mt-0.5">
                {profile?.stats.totalSessionsCount ?? 0} buổi
              </div>
            </div>
          </div>

          {(bio || expertiseSummaryMd) && (
            <div className="p-4 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-2 text-xs">
              <div className="font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                Giới thiệu &amp; Hướng nghiên cứu / Giảng dạy:
              </div>
              <p className="text-[#475569] dark:text-[#94A3B8] leading-relaxed whitespace-pre-line">
                {expertiseSummaryMd || bio}
              </p>
            </div>
          )}

          <div className="pt-2 border-t border-[#E2ECE7] dark:border-[#1E2D24] space-y-1.5 text-xs text-[#475569] dark:text-[#94A3B8]">
            <div className="flex items-center gap-2">
              <Mail className="w-3.5 h-3.5 text-[#10B981]" />
              <span>{profile?.email}</span>
            </div>
            {phone && (
              <div className="flex items-center gap-2">
                <Phone className="w-3.5 h-3.5 text-[#10B981]" />
                <span>{phone}</span>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3 pt-1">
              {linkedinUrl && (
                <a
                  href={linkedinUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#059669] dark:text-[#34D399] font-semibold hover:underline"
                >
                  <span>LinkedIn</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {githubUrl && (
                <a
                  href={githubUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#059669] dark:text-[#34D399] font-semibold hover:underline"
                >
                  <span>GitHub</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
        </div>

        {/* Cột phải: Biểu mẫu chỉnh sửa thông tin Giảng viên */}
        <form
          onSubmit={handleSaveProfile}
          className="lg:col-span-7 bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 space-y-4"
        >
          <h2 className="text-base font-bold">Cập nhật thông tin cá nhân &amp; học thuật</h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block font-semibold mb-1">Họ tên &amp; Học hàm / Học vị *</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="VD: TS. Lê Minh Khoa"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Chức danh chuyên môn (Headline) *</label>
              <input
                type="text"
                required
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                placeholder="VD: Principal AI Architect · Chuyên gia RAG & LLMOps"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Đơn vị công tác / Tổ chức</label>
              <input
                type="text"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                placeholder="VD: 3T AI Research Lab"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Số năm kinh nghiệm giảng dạy / thực chiến</label>
              <input
                type="number"
                min={0}
                max={60}
                value={yearsOfExperience}
                onChange={(e) => setYearsOfExperience(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Số điện thoại liên hệ</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="090xxxxxxx"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Đường dẫn Ảnh đại diện (Avatar URL)</label>
              <input
                type="text"
                value={avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
                placeholder="https://..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Liên kết LinkedIn</label>
              <input
                type="text"
                value={linkedinUrl}
                onChange={(e) => setLinkedinUrl(e.target.value)}
                placeholder="https://linkedin.com/in/..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Liên kết GitHub / Google Scholar</label>
              <input
                type="text"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                placeholder="https://github.com/..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
          </div>

          <div className="text-xs">
            <label className="block font-semibold mb-1">Tiểu sử tóm tắt (Bio)</label>
            <textarea
              rows={2}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Giới thiệu ngắn gọn phong cách giảng dạy và định hướng đồng hành cùng học viên..."
              className="w-full p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
            />
          </div>

          <div className="text-xs">
            <label className="block font-semibold mb-1">
              Tóm tắt Chuyên môn sâu &amp; Thành tựu nghiên cứu (Markdown)
            </label>
            <textarea
              rows={4}
              value={expertiseSummaryMd}
              onChange={(e) => setExpertiseSummaryMd(e.target.value)}
              placeholder="Các lĩnh vực chuyên sâu (Hybrid RAG, Distributed Systems, Data Engineering...), công trình tiêu biểu..."
              className="w-full p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
            />
          </div>

          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{saving ? 'Đang lưu hồ sơ...' : 'Lưu thông tin Giảng viên'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

// ============================================================================
// 2. QUẢN LÝ KHÓA HỌC & CHƯƠNG TRÌNH BÀI HỌC CHO GIẢNG VIÊN (Đề cương 3.4 & 3.5)
// ============================================================================
export const InstructorCoursesManager: React.FC<{
  onCohortCreated?: () => void;
}> = ({ onCohortCreated }) => {
  const [courses, setCourses] = useState<InstructorManagedCourseDto[]>([]);
  const [categories, setCategories] = useState<Array<{ id: number; name: string; slug: string }>>(
    []
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [editorMode, setEditorMode] = useState<'NONE' | 'CREATE' | 'EDIT'>('NONE');
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState<number>(1);
  const [difficultyLevel, setDifficultyLevel] = useState<number>(2);
  const [shortDescription, setShortDescription] = useState('');
  const [descriptionMd, setDescriptionMd] = useState('');
  const [skillsInput, setSkillsInput] = useState('PYTHON, RAG_VECTOR');
  const [lessons, setLessons] = useState<InstructorSyllabusLessonDto[]>([
    { order: 1, title: 'Bài 1: Tổng quan kiến trúc & Môi trường thực hành', summary: '' },
    { order: 2, title: 'Bài 2: Xây dựng Pipeline cốt lõi & Kiểm thử', summary: '' },
    { order: 3, title: 'Bài 3: Triển khai Production & Tối ưu hiệu năng', summary: '' },
  ]);
  const [openInitialCohort, setOpenInitialCohort] = useState<boolean>(true);
  const [initialCohortTuitionVnd, setInitialCohortTuitionVnd] = useState<number>(10000);

  const loadCourses = async () => {
    setLoading(true);
    try {
      const res = await teachApi.getInstructorCourses();
      setCourses(res.courses);
      setCategories(res.categories);
      if (res.categories[0] && !categoryId) {
        setCategoryId(res.categories[0].id);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCourses();
  }, []);

  const openCreateForm = () => {
    setEditorMode('CREATE');
    setEditingCourseId(null);
    setTitle('');
    setCategoryId(categories[0]?.id ?? 1);
    setDifficultyLevel(2);
    setShortDescription('');
    setDescriptionMd('');
    setSkillsInput('PYTHON, SQL');
    setLessons([
      { order: 1, title: 'Buổi 1: Nền tảng cốt lõi & Thiết lập dự án', summary: '' },
      { order: 2, title: 'Buổi 2: Thiết kế mô hình dữ liệu & Xử lý nghiệp vụ', summary: '' },
      { order: 3, title: 'Buổi 3: Tích hợp AI / Tối ưu hóa & Kiểm thử thực chiến', summary: '' },
      { order: 4, title: 'Buổi 4: Đóng gói triển khai & Tổng kết đồ án', summary: '' },
    ]);
    setOpenInitialCohort(true);
  };

  const openEditForm = (cr: InstructorManagedCourseDto) => {
    setEditorMode('EDIT');
    setEditingCourseId(cr.id);
    setTitle(cr.title);
    setCategoryId(cr.categoryId);
    setDifficultyLevel(cr.difficultyLevel);
    setShortDescription(cr.shortDescription);
    setDescriptionMd(cr.descriptionMd);
    const outcomeCodes = cr.skills
      .filter((s) => s.role === 'LEARNING_OUTCOME')
      .map((s) => s.code);
    setSkillsInput(outcomeCodes.join(', ') || 'PYTHON');
    setLessons(
      cr.syllabusTemplate.length > 0
        ? cr.syllabusTemplate.map((l, idx) => ({
            order: idx + 1,
            title: l.title,
            summary: l.summary || '',
          }))
        : [{ order: 1, title: 'Buổi 1: Nội dung mở đầu', summary: '' }]
    );
  };

  const handleAddLessonRow = () => {
    setLessons((prev) => [
      ...prev,
      {
        order: prev.length + 1,
        title: `Buổi ${prev.length + 1}: Chuyên đề mới`,
        summary: '',
      },
    ]);
  };

  const handleMoveLesson = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= lessons.length) return;
    const copy = [...lessons];
    const tmp = copy[index]!;
    copy[index] = copy[target]!;
    copy[target] = tmp;
    setLessons(copy.map((item, idx) => ({ ...item, order: idx + 1 })));
  };

  const handleDeleteLesson = (index: number) => {
    if (lessons.length <= 1) return;
    setLessons((prev) =>
      prev.filter((_, idx) => idx !== index).map((item, idx) => ({ ...item, order: idx + 1 }))
    );
  };

  const handleSaveCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setSaving(true);
    const parsedSkillCodes = skillsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      if (editorMode === 'CREATE') {
        await teachApi.createInstructorCourse({
          title: title.trim(),
          categoryId,
          difficultyLevel,
          shortDescription: shortDescription.trim(),
          descriptionMd: descriptionMd.trim() || shortDescription.trim(),
          syllabusTemplate: lessons.map((l, idx) => ({
            order: idx + 1,
            title: l.title.trim(),
            summary: l.summary.trim(),
          })),
          outcomeSkillCodes: parsedSkillCodes,
          openInitialCohort,
          initialCohortTuitionVnd,
        });
        setNotice({
          type: 'success',
          text: openInitialCohort
            ? 'Đã tạo khóa học mới, nhúng chỉ mục Vector AI 1024 chiều và khởi tạo Lớp K01 đầu tiên!'
            : 'Đã tạo khóa học mới và đồng bộ kho tri thức AI Advisor / Hệ thống Khuyến nghị!',
        });
        if (openInitialCohort && onCohortCreated) {
          onCohortCreated();
        }
      } else if (editorMode === 'EDIT' && editingCourseId) {
        await teachApi.updateInstructorCourse(editingCourseId, {
          title: title.trim(),
          categoryId,
          difficultyLevel,
          shortDescription: shortDescription.trim(),
          descriptionMd: descriptionMd.trim() || shortDescription.trim(),
          syllabusTemplate: lessons.map((l, idx) => ({
            order: idx + 1,
            title: l.title.trim(),
            summary: l.summary.trim(),
          })),
          outcomeSkillCodes: parsedSkillCodes,
        });
        setNotice({
          type: 'success',
          text: 'Đã cập nhật khóa học, đề cương chương/bài học và đồng bộ lại Vector ngữ nghĩa AI!',
        });
      }
      setEditorMode('NONE');
      await loadCourses();
    } catch (err) {
      setNotice({
        type: 'error',
        text: err instanceof Error ? err.message : 'Không thể lưu thông tin khóa học.',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="text-xs font-mono font-bold text-[#059669] dark:text-[#34D399]">
            QUẢN LÝ KHÓA HỌC &amp; ĐỀ CƯƠNG BÀI GIẢNG CHUYÊN MÔN
          </div>
          <h2 className="text-lg sm:text-xl font-bold">
            Khóa học đang phụ trách &amp; Biên soạn Chương / Bài học ({courses.length} khóa)
          </h2>
          <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
            Tạo khóa học mới hoặc biên tập cấu trúc bài học, kỹ năng chuẩn đầu ra (tự động đồng bộ Vector 1024 chiều cho AI Advisor &amp; Hệ thống Khuyến nghị).
          </p>
        </div>

        <button
          type="button"
          onClick={() => (editorMode === 'CREATE' ? setEditorMode('NONE') : openCreateForm())}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{editorMode === 'CREATE' ? 'Đóng biểu mẫu' : 'Tạo khóa học mới'}</span>
        </button>
      </div>

      {notice && (
        <div
          className={`p-4 rounded-xl text-xs font-bold flex items-center gap-2 ${
            notice.type === 'success'
              ? 'bg-[#D1FAE5] dark:bg-emerald-950/60 text-[#065F46] dark:text-emerald-300 border border-[#10B981]/30'
              : 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30'
          }`}
        >
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice.text}</span>
        </div>
      )}

      {/* Biểu mẫu Tạo mới / Biên tập Khóa học & Danh sách Chương / Bài học */}
      {editorMode !== 'NONE' && (
        <form
          onSubmit={handleSaveCourse}
          className="bg-white dark:bg-[#111A15] rounded-2xl border-2 border-[#10B981] p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#E2ECE7] dark:border-[#1E2D24] pb-3">
            <h3 className="text-base font-bold">
              {editorMode === 'CREATE'
                ? 'Khởi tạo Khóa học & Chương trình Bài học mới'
                : 'Chỉnh sửa Khóa học & Đề cương Bài giảng'}
            </h3>
            <button
              type="button"
              onClick={() => setEditorMode('NONE')}
              className="text-xs font-semibold text-[#475569] hover:text-[#EF4444] cursor-pointer"
            >
              Hủy bỏ
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">Tên khóa học *</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="VD: Thiết kế Hệ thống Multi-Agent & Đánh giá LLMOps Thực chiến"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>

            <div>
              <label className="block font-semibold mb-1">Danh mục đào tạo</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-semibold mb-1">Cấp độ khó (1 = Nền tảng → 5 = Chuyên gia)</label>
              <select
                value={difficultyLevel}
                onChange={(e) => setDifficultyLevel(Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              >
                <option value={1}>Cấp độ 1 — Nhập môn / Nền tảng</option>
                <option value={2}>Cấp độ 2 — Thực chiến Cơ bản–Trung cấp</option>
                <option value={3}>Cấp độ 3 — Chuyên sâu Kỹ sư</option>
                <option value={4}>Cấp độ 4 — Kiến trúc sư Hệ thống</option>
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">
                Mã kỹ năng chuẩn đầu ra (cách nhau bởi dấu phẩy, phục vụ Elo-IRT &amp; Khuyến nghị)
              </label>
              <input
                type="text"
                value={skillsInput}
                onChange={(e) => setSkillsInput(e.target.value)}
                placeholder="VD: PYTHON, RAG_VECTOR, LLM_AGENTS"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block font-semibold mb-1">Mô tả tóm tắt khóa học *</label>
              <textarea
                rows={3}
                required
                value={shortDescription}
                onChange={(e) => setShortDescription(e.target.value)}
                placeholder="Tóm tắt giá trị cốt lõi học viên đạt được sau khóa học..."
                className="w-full p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Mô tả học thuật chi tiết (Markdown)</label>
              <textarea
                rows={3}
                value={descriptionMd}
                onChange={(e) => setDescriptionMd(e.target.value)}
                placeholder="Đối tượng phù hợp, công nghệ sử dụng, yêu cầu đồ án tốt nghiệp..."
                className="w-full p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24]"
              />
            </div>
          </div>

          {/* Trình biên tập Danh sách Chương / Bài học (syllabusTemplate) */}
          <div className="space-y-3 pt-2 border-t border-[#E2ECE7] dark:border-[#1E2D24]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold">
                Cấu trúc Chương / Bài học ({lessons.length} bài giảng)
              </div>
              <button
                type="button"
                onClick={handleAddLessonRow}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-[#10B981] text-[#059669] dark:text-[#34D399] text-xs font-bold cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Thêm bài học</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {lessons.map((les, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center text-xs"
                >
                  <div className="sm:col-span-1 font-mono font-bold text-[#059669] dark:text-[#34D399]">
                    Bài {idx + 1}
                  </div>
                  <div className="sm:col-span-5">
                    <input
                      type="text"
                      required
                      value={les.title}
                      onChange={(e) =>
                        setLessons((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, title: e.target.value } : item
                          )
                        )
                      }
                      placeholder="Tên bài học"
                      className="w-full px-3 py-2 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] font-semibold"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <input
                      type="text"
                      value={les.summary}
                      onChange={(e) =>
                        setLessons((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, summary: e.target.value } : item
                          )
                        )
                      }
                      placeholder="Tóm tắt trọng tâm bài học (tùy chọn)"
                      className="w-full px-3 py-2 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24]"
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => handleMoveLesson(idx, -1)}
                      disabled={idx === 0}
                      className="p-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] disabled:opacity-40 cursor-pointer"
                      title="Đưa lên"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveLesson(idx, 1)}
                      disabled={idx === lessons.length - 1}
                      className="p-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] disabled:opacity-40 cursor-pointer"
                      title="Đưa xuống"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteLesson(idx)}
                      disabled={lessons.length <= 1}
                      className="p-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] hover:text-[#EF4444] disabled:opacity-40 cursor-pointer"
                      title="Xóa bài học"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {editorMode === 'CREATE' && (
            <div className="p-3.5 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] flex flex-wrap items-center justify-between gap-3 text-xs">
              <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={openInitialCohort}
                  onChange={(e) => setOpenInitialCohort(e.target.checked)}
                  className="accent-[#10B981]"
                />
                <span>
                  Tự động khởi tạo kèm Đợt học K01 đầu tiên (sinh sẵn các buổi học &amp; khung Quiz nháp) do tôi phụ trách
                </span>
              </label>

              {openInitialCohort && (
                <div className="flex items-center gap-2">
                  <span className="text-[#475569] dark:text-[#94A3B8]">Học phí (VNĐ):</span>
                  <input
                    type="number"
                    min={0}
                    step={1000}
                    value={initialCohortTuitionVnd}
                    onChange={(e) => setInitialCohortTuitionVnd(Number(e.target.value))}
                    className="w-28 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111A15] border border-[#E2ECE7] dark:border-[#1E2D24] font-mono font-bold"
                  />
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setEditorMode('NONE')}
              className="px-4 py-2.5 rounded-xl border border-[#E2ECE7] dark:border-[#1E2D24] text-xs font-semibold cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{saving ? 'Đang lưu...' : 'Lưu Khóa học & Đề cương'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Danh sách các khóa học của giảng viên */}
      {loading ? (
        <div className="p-8 text-center text-xs text-[#475569] dark:text-[#94A3B8]">
          Đang tải danh sách khóa học phụ trách...
        </div>
      ) : courses.length === 0 ? (
        <div className="bg-white dark:bg-[#111A15] rounded-2xl border border-dashed border-[#E2ECE7] dark:border-[#1E2D24] p-8 text-center space-y-2">
          <div className="text-sm font-bold">Chưa có khóa học nào gắn với tài khoản giảng viên</div>
          <p className="text-xs text-[#475569] dark:text-[#94A3B8]">
            Bấm &ldquo;Tạo khóa học mới&rdquo; ở góc phải để biên soạn khóa học chuyên môn đầu tiên của bạn.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {courses.map((cr) => (
            <div
              key={cr.id}
              className="bg-white dark:bg-[#111A15] rounded-2xl border border-[#E2ECE7] dark:border-[#1E2D24] hover:border-[#10B981] p-6 flex flex-col justify-between gap-4 transition-colors"
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="px-2.5 py-0.5 rounded-md bg-[#D1FAE5] dark:bg-emerald-950 text-[#065F46] dark:text-emerald-300 font-bold">
                    {cr.categoryName}
                  </span>
                  <span className="font-mono text-[11px] text-[#475569] dark:text-[#94A3B8]">
                    Độ khó {cr.difficultyLevel}/5 · {cr.syllabusTemplate.length} bài học
                  </span>
                </div>

                <h3 className="text-base sm:text-lg font-bold text-[#0F172A] dark:text-[#ECFDF5]">
                  {cr.title}
                </h3>

                <p className="text-xs text-[#475569] dark:text-[#94A3B8] line-clamp-2 leading-relaxed">
                  {cr.shortDescription}
                </p>

                {cr.skills.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {cr.skills.map((sk) => (
                      <span
                        key={`${sk.code}-${sk.role}`}
                        className="px-2 py-0.5 rounded bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] font-mono text-[10px] font-semibold text-[#059669] dark:text-[#34D399]"
                      >
                        {sk.name} ({sk.code})
                      </span>
                    ))}
                  </div>
                )}

                <div className="p-3 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#E2ECE7] dark:border-[#1E2D24] space-y-1 text-[11px]">
                  <div className="font-bold text-[#0F172A] dark:text-[#ECFDF5] flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>Đề cương tóm tắt:</span>
                  </div>
                  {cr.syllabusTemplate.slice(0, 3).map((les) => (
                    <div key={les.order} className="text-[#475569] dark:text-[#94A3B8] truncate">
                      • Bài {les.order}: {les.title}
                    </div>
                  ))}
                  {cr.syllabusTemplate.length > 3 && (
                    <div className="text-[#059669] dark:text-[#34D399] font-semibold">
                      + {cr.syllabusTemplate.length - 3} bài học tiếp theo
                    </div>
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-[#E2ECE7] dark:border-[#1E2D24] flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-3 text-[#475569] dark:text-[#94A3B8]">
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <Layers className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>{cr.cohortsCount} đợt lớp</span>
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <Users className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>{cr.totalStudentsCount} học viên</span>
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold">
                    <Award className="w-3.5 h-3.5 text-[#10B981]" />
                    <span>{cr.status}</span>
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => openEditForm(cr)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#F7FBF9] dark:bg-[#090F0C] border border-[#10B981] text-[#059669] dark:text-[#34D399] font-bold cursor-pointer hover:bg-[#D1FAE5]/40"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>Biên tập đề cương &amp; bài học</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
