/**
 * ============================================================================
 * TỆP: apps/api/src/integrations/proctoringStorage.service.ts
 * VAI TRÒ:
 *   Lưu trữ ảnh Khuôn mặt mẫu dự thi (`faces/...`) và Ảnh bằng chứng vi phạm Phòng thi
 *   (`proctoring/...`) lên Cloudflare R2 kèm cơ chế dự phòng tĩnh cục bộ (`/materials/proctoring/...`)
 *   để giao diện Học viên & Cổng Giảng viên luôn hiển thị ảnh mượt mà 100%.
 * ============================================================================
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { isR2Configured, uploadBufferToR2 } from './r2.service.js';
import { logger } from '../config/logger.js';

const LOCAL_PROCTORING_DIR = path.resolve(process.cwd(), '../web/public/materials/proctoring');

export function stripBase64ImagePrefix(imageBase64: string): Buffer {
  const clean = (imageBase64 || '').trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
  return Buffer.from(clean, 'base64');
}

export async function saveProctoringJpegBuffer(params: {
  category: 'faces' | 'evidence';
  ownerKey: string;
  jpegBuffer: Buffer;
}): Promise<string> {
  const safeOwner = params.ownerKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${params.category}-${safeOwner}-${Date.now()}.jpg`;
  const objectKey = `proctoring/${params.category}/${safeOwner}/${fileName}`;

  if (isR2Configured()) {
    try {
      const up = await uploadBufferToR2({
        objectKey,
        body: params.jpegBuffer,
        contentType: 'image/jpeg',
      });
      return up.publicUrl;
    } catch (err) {
      logger.warn({ err: String(err), objectKey }, 'R2 proctoring image upload fallback to local static');
    }
  }

  await fs.mkdir(LOCAL_PROCTORING_DIR, { recursive: true });
  await fs.writeFile(path.join(LOCAL_PROCTORING_DIR, fileName), params.jpegBuffer);
  return `/materials/proctoring/${fileName}`;
}
