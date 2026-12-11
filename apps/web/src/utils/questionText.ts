/**
 * Nội dung câu hỏi từ dữ liệu thường tự mở đầu bằng "Câu N (Tên buổi học): ..."
 * — trùng với số câu mà UI đã hiển thị và lặp lại tên buổi học. Bỏ tiền tố đó đi
 * để không ra "Câu 1: Câu 1 (Buổi 3 - ...): ...".
 */
export const stripLeadingQuestionLabel = (raw: string): string => {
  const original = (raw || '').trim();
  const m = original.match(/^Câu\s*\d+\s*/i);
  if (!m) return original;
  let i = m[0].length;
  if (original[i] === '(') {
    let depth = 0;
    while (i < original.length) {
      if (original[i] === '(') depth++;
      else if (original[i] === ')') {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
      i++;
    }
  }
  const cleaned = original.slice(i).replace(/^\s*:?\s*/, '');
  return cleaned || original;
};
