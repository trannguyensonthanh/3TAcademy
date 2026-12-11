type Course = { id: number; title: string; slug: string; shortDescription: string };
type Cohort = { id: number; courseId: number; status: string; code: string; startDate: string | null; tuitionVnd: number | null };

export type SourceMetadata = {
  courseId: number | null;
  sessionId: number | null;
  sourceType: string;
  startSec: number | null;
  endSec?: number | null;
  pageNumber: number | null;
  pageNumbers?: number[];
  attachmentId?: number | null;
  attachmentFileName?: string | null;
  content?: string | null;
};

export type TutorCitationDto = {
  label: string;
  slideLabel: string;
  jumpSec?: number;
  startSec?: number;
  endSec?: number;
  sourceType?: string;
  attachmentId?: number;
  attachmentFileName?: string;
  pageNumber?: number;
  pageNumbers?: number[];
};

export interface SubtitleSourceBlock {
  id?: string | number;
  startSec: number;
  endSec?: number | null;
  text: string;
  pageNumber?: number | null;
}

export interface GeneratedSubtitleCue {
  id: string;
  sec: number;
  startSec: number;
  endSec: number;
  timeLabel: string;
  rangeLabel: string;
  text: string;
  slidePage: number | null;
}

export function formatMmSs(sec: number): string {
  const clean = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(clean / 60)).padStart(2, '0');
  const ss = String(clean % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function formatCompactPageRanges(pages: number[]): string {
  const uniq = Array.from(
    new Set(pages.filter((p) => typeof p === 'number' && Number.isFinite(p) && p > 0).map((p) => Math.floor(p)))
  ).sort((a, b) => a - b);

  if (uniq.length === 0) return '';
  const parts: string[] = [];
  let i = 0;
  while (i < uniq.length) {
    let j = i;
    while (j + 1 < uniq.length && uniq[j + 1] === uniq[j]! + 1) {
      j += 1;
    }
    if (j - i >= 2) {
      parts.push(`${uniq[i]}–${uniq[j]}`);
    } else if (j - i === 1) {
      parts.push(`${uniq[i]}, ${uniq[j]}`);
    } else {
      parts.push(String(uniq[i]));
    }
    i = j + 1;
  }
  return parts.join(', ');
}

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

export function tutorSourceLabel(ch: SourceMetadata, courseId: number, sessionId: number): TutorCitationDto {
  const effectiveType =
    ch.sourceType === 'VIDEO_TRANSCRIPT' && (ch.content || '').trimStart().startsWith('[Chương bài giảng]')
      ? 'VIDEO_CHAPTER'
      : ch.sourceType;

  if (
    ch.courseId === courseId &&
    ch.sessionId === sessionId &&
    (effectiveType === 'VIDEO_TRANSCRIPT' || effectiveType === 'VIDEO_CHAPTER') &&
    ch.startSec != null &&
    ch.startSec >= 0
  ) {
    const startSec = Math.floor(ch.startSec);
    const endSec =
      ch.endSec != null && Number.isFinite(ch.endSec) && Math.floor(ch.endSec) > startSec
        ? Math.floor(ch.endSec)
        : startSec;
    const rangeText =
      endSec > startSec
        ? `[${formatMmSs(startSec)} – ${formatMmSs(endSec)}]`
        : `[${formatMmSs(startSec)}]`;
    const isChapter = effectiveType === 'VIDEO_CHAPTER';
    return {
      label: isChapter ? `Phần bài giảng ${rangeText}` : rangeText,
      jumpSec: startSec,
      startSec,
      endSec,
      sourceType: effectiveType,
      slideLabel: isChapter ? 'Mục lục phần bài giảng' : 'Đoạn giảng trên video',
    };
  }

  const pages = Array.isArray(ch.pageNumbers) && ch.pageNumbers.length > 0
    ? ch.pageNumbers.filter((p) => p > 0)
    : ch.pageNumber && ch.pageNumber > 0
      ? [ch.pageNumber]
      : [];
  const compact = formatCompactPageRanges(pages);
  const fileName = (ch.attachmentFileName || '').trim();

  let label: string;
  if (fileName) {
    label = compact ? `${fileName} · Trang ${compact}` : fileName;
  } else if (pages.length === 1) {
    label = `Tài liệu trang ${pages[0]}`;
  } else if (pages.length > 1) {
    label = `Tài liệu PDF · Trang ${compact}`;
  } else {
    label = 'Tài liệu buổi học';
  }

  return {
    label,
    slideLabel: label,
    ...(effectiveType ? { sourceType: effectiveType } : {}),
    ...(ch.attachmentId != null ? { attachmentId: ch.attachmentId } : {}),
    ...(fileName ? { attachmentFileName: fileName } : {}),
    ...(pages.length > 0 ? { pageNumber: pages[0], pageNumbers: pages } : {}),
  };
}

/**
 * Hợp nhất danh sách trích dẫn cho Trợ giảng AI ở tầng Backend:
 * 1. Chỉ gộp các đoạn `VIDEO_TRANSCRIPT` cùng buổi học khi gối đầu hoặc sát nhau (`next.startSec <= prev.endSec + 5`).
 * 2. Tách riêng `VIDEO_CHAPTER`: ẩn nếu đã có đoạn `VIDEO_TRANSCRIPT` nằm trong phạm vi chương đó; nếu đứng độc lập thì hiển thị `Phần bài giảng [MM:SS – MM:SS]`.
 * 3. Gom số trang `ATTACHMENT_DOC` theo từng tệp (`attachmentId` / `attachmentFileName`) trước rồi mới gộp dãy số trang (`Trang 2–4, 6`).
 */
export function buildGroundedTutorCitations(
  chunks: SourceMetadata[],
  courseId: number,
  sessionId: number,
  maxVideoMergeGapSec = 5
): TutorCitationDto[] {
  const sameCourseChunks = chunks.filter(
    (c) => c.courseId === courseId && (!c.sessionId || c.sessionId === sessionId)
  );
  if (sameCourseChunks.length === 0) return [];

  type IndexedItem = SourceMetadata & { effectiveType: string; order: number };
  const indexed: IndexedItem[] = sameCourseChunks.map((c, idx) => ({
    ...c,
    effectiveType:
      c.sourceType === 'VIDEO_TRANSCRIPT' && (c.content || '').trimStart().startsWith('[Chương bài giảng]')
        ? 'VIDEO_CHAPTER'
        : c.sourceType,
    order: idx,
  }));

  // 1. Gộp VIDEO_TRANSCRIPT cùng buổi học
  const videoTx = indexed
    .filter(
      (c) =>
        c.sessionId === sessionId &&
        c.effectiveType === 'VIDEO_TRANSCRIPT' &&
        c.startSec != null &&
        c.startSec >= 0
    )
    .map((c) => {
      const st = Math.floor(c.startSec!);
      const en = c.endSec != null && Math.floor(c.endSec) > st ? Math.floor(c.endSec) : st;
      return { ...c, st, en };
    })
    .sort((a, b) => a.st - b.st || a.en - b.en);

  const mergedVideo: Array<{ st: number; en: number; order: number }> = [];
  for (const seg of videoTx) {
    const prev = mergedVideo[mergedVideo.length - 1];
    if (prev && seg.st <= prev.en + maxVideoMergeGapSec) {
      prev.st = Math.min(prev.st, seg.st);
      prev.en = Math.max(prev.en, seg.en);
      prev.order = Math.min(prev.order, seg.order);
    } else {
      mergedVideo.push({ st: seg.st, en: seg.en, order: seg.order });
    }
  }

  // 2. Xử lý VIDEO_CHAPTER (ẩn nếu đã có đoạn VIDEO_TRANSCRIPT mịn hơn nằm đè bên trong)
  const keptChapters: Array<{ st: number; en: number; order: number }> = [];
  for (const ch of indexed) {
    if (
      ch.sessionId === sessionId &&
      ch.effectiveType === 'VIDEO_CHAPTER' &&
      ch.startSec != null &&
      ch.startSec >= 0
    ) {
      const st = Math.floor(ch.startSec);
      const en = ch.endSec != null && Math.floor(ch.endSec) > st ? Math.floor(ch.endSec) : st;
      const covered = mergedVideo.some(
        (tx) => tx.st <= en + maxVideoMergeGapSec && tx.en >= st - maxVideoMergeGapSec
      );
      if (!covered) {
        keptChapters.push({ st, en, order: ch.order });
      }
    }
  }

  // 3. Gom số trang ATTACHMENT_DOC tách riêng theo từng file tài liệu
  const docGroups = new Map<
    string,
    {
      order: number;
      attachmentId: number | null;
      attachmentFileName: string | null;
      pages: number[];
    }
  >();

  for (const ch of indexed) {
    if (
      ch.sessionId === sessionId &&
      (ch.effectiveType === 'VIDEO_TRANSCRIPT' || ch.effectiveType === 'VIDEO_CHAPTER') &&
      ch.startSec != null &&
      ch.startSec >= 0
    ) {
      continue;
    }
    const fileName = (ch.attachmentFileName || '').trim() || null;
    const key =
      ch.attachmentId != null
        ? `att:${ch.attachmentId}`
        : fileName
          ? `name:${fileName.toLowerCase()}`
          : `default:${ch.sessionId ?? 0}`;

    const incomingPages =
      Array.isArray(ch.pageNumbers) && ch.pageNumbers.length > 0
        ? ch.pageNumbers.filter((p) => p > 0)
        : ch.pageNumber != null && ch.pageNumber > 0
          ? [ch.pageNumber]
          : [];

    const existing = docGroups.get(key);
    if (!existing) {
      docGroups.set(key, {
        order: ch.order,
        attachmentId: ch.attachmentId ?? null,
        attachmentFileName: fileName,
        pages: [...incomingPages],
      });
    } else {
      existing.order = Math.min(existing.order, ch.order);
      if (!existing.attachmentFileName && fileName) {
        existing.attachmentFileName = fileName;
      }
      existing.pages.push(...incomingPages);
    }
  }

  const out: Array<{ order: number; dto: TutorCitationDto }> = [];

  for (const v of mergedVideo) {
    out.push({
      order: v.order,
      dto: tutorSourceLabel(
        {
          courseId,
          sessionId,
          sourceType: 'VIDEO_TRANSCRIPT',
          startSec: v.st,
          endSec: v.en,
          pageNumber: null,
        },
        courseId,
        sessionId
      ),
    });
  }

  for (const c of keptChapters) {
    out.push({
      order: c.order,
      dto: tutorSourceLabel(
        {
          courseId,
          sessionId,
          sourceType: 'VIDEO_CHAPTER',
          startSec: c.st,
          endSec: c.en,
          pageNumber: null,
        },
        courseId,
        sessionId
      ),
    });
  }

  for (const grp of docGroups.values()) {
    const uniqPages = Array.from(new Set(grp.pages)).sort((a, b) => a - b);
    out.push({
      order: grp.order,
      dto: tutorSourceLabel(
        {
          courseId,
          sessionId,
          sourceType: 'ATTACHMENT_DOC',
          startSec: null,
          pageNumber: uniqPages[0] ?? null,
          pageNumbers: uniqPages,
          attachmentId: grp.attachmentId,
          attachmentFileName: grp.attachmentFileName,
        },
        courseId,
        sessionId
      ),
    });
  }

  out.sort((a, b) => a.order - b.order);
  return out.map((x) => x.dto);
}

function parseVttTimestampSec(raw: string): number | null {
  const parts = raw.trim().split(':');
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => Number(p.replace(',', '.')));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (nums.length === 3) {
    return nums[0]! * 3600 + nums[1]! * 60 + nums[2]!;
  }
  return nums[0]! * 60 + nums[1]!;
}

export function parseWebVttCues(vttContent: string): SubtitleSourceBlock[] {
  const lines = (vttContent || '').replace(/\r\n/g, '\n').split('\n');
  const cues: SubtitleSourceBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!.trim();
    const arrowIdx = line.indexOf('-->');
    if (arrowIdx > 0) {
      const startStr = line.slice(0, arrowIdx).trim();
      const endStr = (line.slice(arrowIdx + 3).trim().split(/\s+/)[0] || '').trim();
      const st = parseVttTimestampSec(startStr);
      const en = parseVttTimestampSec(endStr);
      i += 1;
      const textLines: string[] = [];
      while (i < lines.length && lines[i]!.trim() !== '') {
        textLines.push(lines[i]!.trim());
        i += 1;
      }
      const text = textLines.join(' ').replace(/\s+/g, ' ').trim();
      if (st !== null && text) {
        cues.push({
          startSec: st,
          endSec: en !== null && en > st ? en : st + 4,
          text,
          pageNumber: null,
        });
      }
    } else {
      i += 1;
    }
  }
  return cues;
}

const DOT_TOKEN_MASK = '\uE000';

function cleanChunkHeaderPrefix(raw: string): string {
  let text = (raw || '').replace(/\s+/g, ' ').trim();
  // Loại bỏ tiền tố tiêu đề buổi học kèm nhãn khoảng thời gian dạng `Tiêu đề — [03:12 - 04:00] ...`
  const dashBracketMatch = text.match(/^[^—\n]{2,140}\s+—\s+\[\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2}\]\s*/);
  if (dashBracketMatch) {
    text = text.slice(dashBracketMatch[0].length).trim();
  } else {
    text = text.replace(/^\[\d{1,2}:\d{2}\s*[-–]\s*\d{1,2}:\d{2}\]\s*/, '').trim();
    const dashPos = text.indexOf(' — ');
    if (dashPos > 0 && dashPos <= 110) {
      text = text.slice(dashPos + 3).trim();
    }
  }
  return text;
}

function splitLongClauseSafely(clause: string, maxChars: number): string[] {
  const clean = clause.trim();
  if (clean.length <= maxChars) return clean ? [clean] : [];

  const result: string[] = [];
  let remaining = clean;

  while (remaining.length > maxChars) {
    // Ưu tiên ngắt tại dấu phẩy, chấm phẩy, hai chấm hoặc gạch ngang trong vùng hợp lý [40%..100% maxChars]
    const minCut = Math.floor(maxChars * 0.42);
    let cutPos = -1;

    for (let pos = Math.min(maxChars, remaining.length - 1); pos >= minCut; pos -= 1) {
      const ch = remaining[pos];
      const nextCh = remaining[pos + 1];
      if ((ch === ',' || ch === ';' || ch === ':') && nextCh === ' ') {
        cutPos = pos + 1;
        break;
      }
    }

    if (cutPos < 0) {
      for (let pos = Math.min(maxChars, remaining.length - 1); pos >= minCut; pos -= 1) {
        if (remaining[pos] === ' ') {
          cutPos = pos;
          break;
        }
      }
    }

    if (cutPos < 0) {
      const nextSpace = remaining.indexOf(' ', maxChars);
      cutPos = nextSpace > 0 ? nextSpace : maxChars;
    }

    const head = remaining.slice(0, cutPos).trim();
    if (head) result.push(head);
    remaining = remaining.slice(cutPos).trim();
  }

  if (remaining) result.push(remaining);
  return result;
}

export function splitItSafeSentences(rawText: string, maxCharsPerCue = 105): string[] {
  const cleaned = cleanChunkHeaderPrefix(rawText);
  if (!cleaned) return [];

  // Bảo vệ dấu chấm bên trong thuật ngữ CNTT, tên tệp, phiên bản số và chữ viết tắt (`Node.js`, `React.js`, `1.5`, `3.12`, `Socket.IO`, `v.v.`)
  const masked = cleaned
    .replace(/\b(v\.v|e\.g|i\.e|tp\.hcm)\./gi, (m) => m.replace(/\./g, DOT_TOKEN_MASK))
    .replace(/([\p{L}\p{N}_])\.(?=[\p{L}\p{N}_])/gu, `$1${DOT_TOKEN_MASK}`);

  // Chỉ tách câu tại dấu kết câu (`.`, `?`, `!`, `…`) khi phía sau là khoảng trắng hoặc hết chuỗi
  const rawSentences = masked
    .split(/(?<=[.?!…]+)\s+/u)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const fineCues: string[] = [];
  for (const sent of rawSentences) {
    const pieces = splitLongClauseSafely(sent, maxCharsPerCue);
    for (const p of pieces) {
      const unmasked = p.replaceAll(DOT_TOKEN_MASK, '.').trim();
      if (unmasked) {
        fineCues.push(unmasked);
      }
    }
  }
  return fineCues;
}

function normalizeDedupSignature(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

interface IndexedWordToken {
  norm: string;
  startChar: number;
  endChar: number;
}

function tokenizeWithCharOffsets(text: string): IndexedWordToken[] {
  const tokens: IndexedWordToken[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    tokens.push({
      norm: match[0].toLowerCase(),
      startChar: match.index,
      endChar: match.index + match[0].length,
    });
  }
  return tokens;
}

function roundTenthSec(sec: number): number {
  return Math.round(Math.max(0, sec) * 10) / 10;
}

/**
 * Cắt bỏ chính xác phần lời giảng bị lặp ở đầu `currCleanText` do cửa sổ trượt (`sliding window overlap`)
 * giữa 2 chunk Whisper liên tiếp. Nhờ cắt đúng ranh giới từ tại `prevEnd`, phần văn bản mới còn lại
 * khớp 100% với khoảng thời gian `[timelineCursorSec, rawEnd]`, triệt tiêu hiện tượng phụ đề bị đẩy trễ 4–8 giây.
 */
function trimSlidingWindowWordOverlap(
  prevCleanText: string,
  currCleanText: string
): { trimmedText: string; trimmedRatio: number; didTrim: boolean } {
  if (!prevCleanText || !currCleanText) {
    return { trimmedText: currCleanText, trimmedRatio: 0, didTrim: false };
  }

  const prevTokens = tokenizeWithCharOffsets(prevCleanText);
  const currTokens = tokenizeWithCharOffsets(currCleanText);
  if (prevTokens.length < 3 || currTokens.length < 3) {
    return { trimmedText: currCleanText, trimmedRatio: 0, didTrim: false };
  }

  let cutEndChar = -1;

  // Nhánh 1: Khớp hậu tố của chunk trước với tiền tố của chunk sau (Suffix-Prefix Exact Token Match)
  const maxOverlapTokens = Math.min(prevTokens.length, currTokens.length, 120);
  for (let len = maxOverlapTokens; len >= 3; len -= 1) {
    const prevOffset = prevTokens.length - len;
    let allMatch = true;
    for (let j = 0; j < len; j += 1) {
      if (prevTokens[prevOffset + j]!.norm !== currTokens[j]!.norm) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) {
      cutEndChar = currTokens[len - 1]!.endChar;
      break;
    }
  }

  // Nhánh 2: Khớp mỏ neo (Anchor Match) phòng trường hợp rìa cửa sổ Whisper lệch 1–2 từ ở đầu/cuối chunk
  if (cutEndChar < 0) {
    const tailWindowStart = Math.max(0, prevTokens.length - 20);
    const maxCurrSearch = Math.min(currTokens.length, Math.max(12, Math.ceil(currTokens.length * 0.65)));

    for (let anchorLen = 6; anchorLen >= 4 && cutEndChar < 0; anchorLen -= 1) {
      for (
        let pStart = prevTokens.length - anchorLen;
        pStart >= tailWindowStart && cutEndChar < 0;
        pStart -= 1
      ) {
        for (let cStart = 0; cStart <= maxCurrSearch - anchorLen; cStart += 1) {
          let match = true;
          for (let k = 0; k < anchorLen; k += 1) {
            if (prevTokens[pStart + k]!.norm !== currTokens[cStart + k]!.norm) {
              match = false;
              break;
            }
          }
          if (match) {
            let pIdx = pStart + anchorLen;
            let cIdx = cStart + anchorLen;
            while (
              pIdx < prevTokens.length &&
              cIdx < currTokens.length &&
              prevTokens[pIdx]!.norm === currTokens[cIdx]!.norm
            ) {
              pIdx += 1;
              cIdx += 1;
            }
            cutEndChar = currTokens[cIdx - 1]!.endChar;
            break;
          }
        }
      }
    }
  }

  if (cutEndChar <= 0) {
    return { trimmedText: currCleanText, trimmedRatio: 0, didTrim: false };
  }

  const remainder = currCleanText
    .slice(cutEndChar)
    .replace(/^[.,;:?!…—–\-\s]+/u, '')
    .trim();

  const trimmedRatio = Math.min(1, Math.max(0, cutEndChar / Math.max(1, currCleanText.length)));
  return {
    trimmedText: remainder,
    trimmedRatio,
    didTrim: true,
  };
}

/**
 * Chuyển danh sách đoạn lời giảng thành các câu phụ đề ngắn chuẩn trình phát video:
 * - Không cắt đứt thuật ngữ chứa dấu chấm (`Node.js`, `React.js`, `1.5`...).
 * - Cắt chính xác vùng gối đầu từng từ (`word-level overlap`) giữa 2 chunk trượt liên tiếp để không lặp lời và không đẩy trễ mốc thời gian.
 * - Nội suy mốc thời gian `[startSec, endSec]` với độ chính xác `0.1s` theo đúng tỷ lệ độ dài ký tự của từng câu.
 */
export function splitTranscriptIntoSubtitleCues(
  blocks: SubtitleSourceBlock[],
  options?: { maxCharsPerCue?: number; defaultBlockSpanSec?: number }
): GeneratedSubtitleCue[] {
  const maxChars = options?.maxCharsPerCue ?? 92;
  const defaultSpan = options?.defaultBlockSpanSec ?? 30;
  if (!blocks || blocks.length === 0) return [];

  const sortedBlocks = [...blocks].sort((a, b) => a.startSec - b.startSec);
  const cues: GeneratedSubtitleCue[] = [];
  const recentSignatures: string[] = [];
  let timelineCursorSec = 0;
  let prevCleanedBlockText = '';

  for (let bIdx = 0; bIdx < sortedBlocks.length; bIdx += 1) {
    const blk = sortedBlocks[bIdx]!;
    const rawStart = Math.max(0, Number(blk.startSec) || 0);
    const rawEnd =
      blk.endSec != null && Number(blk.endSec) > rawStart
        ? Number(blk.endSec)
        : rawStart + defaultSpan;

    const fullCleanedText = cleanChunkHeaderPrefix(blk.text);
    if (!fullCleanedText) continue;

    const isOverlappingWithPrev = bIdx > 0 && rawStart < timelineCursorSec - 0.15;
    let workingText = fullCleanedText;
    let didTrimWordOverlap = false;

    if (isOverlappingWithPrev && prevCleanedBlockText) {
      const overlapRes = trimSlidingWindowWordOverlap(prevCleanedBlockText, fullCleanedText);
      if (overlapRes.didTrim) {
        workingText = overlapRes.trimmedText;
        didTrimWordOverlap = true;
      }
    }

    prevCleanedBlockText = fullCleanedText;
    if (!workingText) {
      timelineCursorSec = Math.max(timelineCursorSec, rawEnd);
      continue;
    }

    const candidateSentences = splitItSafeSentences(workingText, maxChars);
    if (candidateSentences.length === 0) continue;

    let droppedLeadingCount = 0;
    const freshSentences = candidateSentences.filter((s, idx) => {
      if (!isOverlappingWithPrev) return true;
      const sig = normalizeDedupSignature(s);
      const isDup = sig.length > 0 && recentSignatures.includes(sig);
      if (isDup && idx === droppedLeadingCount) {
        droppedLeadingCount += 1;
      }
      return !isDup;
    });

    if (freshSentences.length === 0) {
      timelineCursorSec = Math.max(timelineCursorSec, rawEnd);
      continue;
    }

    // Chỉ đẩy mốc bắt đầu lên `timelineCursorSec` khi thực sự đã cắt phần lời trùng ở đầu chunk
    const shouldAdvanceStartToCursor =
      isOverlappingWithPrev && (didTrimWordOverlap || droppedLeadingCount > 0);
    const effectiveStart = shouldAdvanceStartToCursor
      ? Math.min(timelineCursorSec, Math.max(rawStart, rawEnd - 0.8))
      : rawStart;
    const effectiveEnd = Math.max(effectiveStart + Math.max(0.8, freshSentences.length * 0.6), rawEnd);
    const totalSpanSec = effectiveEnd - effectiveStart;
    const totalChars = freshSentences.reduce((sum, s) => sum + Math.max(1, s.length), 0);

    let cumChars = 0;
    const validSlidePage =
      blk.pageNumber != null && Number(blk.pageNumber) > 0 ? Math.floor(Number(blk.pageNumber)) : null;

    for (let sIdx = 0; sIdx < freshSentences.length; sIdx += 1) {
      const sentence = freshSentences[sIdx]!;
      const len = Math.max(1, sentence.length);
      const cueStartFloat = effectiveStart + (totalSpanSec * cumChars) / totalChars;
      cumChars += len;
      const cueEndFloat = effectiveStart + (totalSpanSec * cumChars) / totalChars;

      const cueStart = roundTenthSec(cueStartFloat);
      const cueEnd = Math.max(roundTenthSec(cueStart + 0.6), roundTenthSec(cueEndFloat));

      cues.push({
        id: `cue-${blk.id ?? bIdx + 1}-${sIdx + 1}`,
        sec: cueStart,
        startSec: cueStart,
        endSec: cueEnd,
        timeLabel: formatMmSs(cueStart),
        rangeLabel: `${formatMmSs(cueStart)} – ${formatMmSs(cueEnd)}`,
        text: sentence,
        slidePage: validSlidePage,
      });

      const sig = normalizeDedupSignature(sentence);
      if (sig) {
        recentSignatures.push(sig);
        if (recentSignatures.length > 8) {
          recentSignatures.shift();
        }
      }
    }

    timelineCursorSec = Math.max(timelineCursorSec, effectiveEnd);
  }

  return cues;
}
