import {
  pgTable,
  bigserial,
  bigint,
  varchar,
  text,
  integer,
  smallint,
  timestamp,
  date,
  boolean,
  jsonb,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { cohortStatusEnum, sessionStatusEnum, videoSourceProviderEnum } from './enums.js';
import { courses } from './catalog.js';
import { accounts } from './identity.js';

export interface CohortScheduleSlot {
  dayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  startTime: string;
  endTime: string;
}

export const cohorts = pgTable(
  'cohorts',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    courseId: bigint('course_id', { mode: 'number' })
      .notNull()
      .references(() => courses.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 50 }).notNull().unique(),
    name: varchar('name', { length: 255 }).notNull(),
    instructorId: bigint('instructor_id', { mode: 'number' })
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    curriculumVersion: varchar('curriculum_version', { length: 120 }).notNull().default('v1.0'),
    techStackNotes: text('tech_stack_notes'),
    tuitionVnd: bigint('tuition_vnd', { mode: 'number' }).notNull(),
    maxSeats: integer('max_seats').notNull().default(35),
    enrolledCount: integer('enrolled_count').notNull().default(0),
    enrollmentOpenAt: timestamp('enrollment_open_at', { withTimezone: true }).notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    scheduleSlots: jsonb('schedule_slots').$type<CohortScheduleSlot[]>().notNull().default([]),
    replayExpiresAt: timestamp('replay_expires_at', { withTimezone: true }),
    status: cohortStatusEnum('status').notNull().default('DRAFT'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    check('chk_cohorts_tuition', sql`${table.tuitionVnd} >= 0`),
    check('chk_cohorts_max_seats', sql`${table.maxSeats} > 0`),
    check('chk_cohorts_enrolled_count', sql`${table.enrolledCount} >= 0`),
    check('chk_cohorts_dates', sql`${table.endDate} >= ${table.startDate}`),
  ]
);

export const classSessions = pgTable(
  'class_sessions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    cohortId: bigint('cohort_id', { mode: 'number' })
      .notNull()
      .references(() => cohorts.id, { onDelete: 'cascade' }),
    instructorId: bigint('instructor_id', { mode: 'number' })
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    sessionOrder: smallint('session_order').notNull(),
    activityTags: text('activity_tags').array().notNull().default([]),
    title: varchar('title', { length: 255 }).notNull(),
    descriptionMd: text('description_md'),
    scheduledStart: timestamp('scheduled_start', { withTimezone: true }),
    scheduledEnd: timestamp('scheduled_end', { withTimezone: true }),
    status: sessionStatusEnum('status').notNull().default('SCHEDULED'),
    livekitRoomName: varchar('livekit_room_name', { length: 120 }).unique(),
    videoProvider: videoSourceProviderEnum('video_provider'),
    videoR2Key: text('video_r2_key'),
    durationSeconds: integer('duration_seconds'),
    aiSummaryMd: text('ai_summary_md'),
    lastUpdatedBy: bigint('last_updated_by', { mode: 'number' }).references(() => accounts.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('idx_cohort_session_order').on(table.cohortId, table.sessionOrder),
    check('chk_class_sessions_order', sql`${table.sessionOrder} > 0`),
    check(
      'chk_class_sessions_duration',
      sql`${table.durationSeconds} IS NULL OR ${table.durationSeconds} >= 0`
    ),
    check(
      'chk_class_sessions_schedule_range',
      sql`${table.scheduledEnd} IS NULL OR ${table.scheduledStart} IS NULL OR ${table.scheduledEnd} > ${table.scheduledStart}`
    ),
  ]
);

export const sessionAttachments = pgTable(
  'session_attachments',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    sessionId: bigint('session_id', { mode: 'number' })
      .notNull()
      .references(() => classSessions.id, { onDelete: 'cascade' }),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    r2ObjectKey: text('r2_object_key').notNull(),
    mimeType: varchar('mime_type', { length: 100 }).notNull(),
    fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }).notNull(),
    uploadedBy: bigint('uploaded_by', { mode: 'number' }).references(() => accounts.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('chk_session_attachments_size', sql`${table.fileSizeBytes} > 0`)]
);

export const sessionSubtitles = pgTable(
  'session_subtitles',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    sessionId: bigint('session_id', { mode: 'number' })
      .notNull()
      .references(() => classSessions.id, { onDelete: 'cascade' }),
    languageCode: varchar('language_code', { length: 10 }).notNull().default('vi'),
    vttR2Key: text('vtt_r2_key').notNull(),
    vttContent: text('vtt_content'),
    isAutoGenerated: boolean('is_auto_generated').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('idx_session_subtitles_lang').on(table.sessionId, table.languageCode)]
);
