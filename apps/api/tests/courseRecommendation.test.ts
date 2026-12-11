import { describe, expect, it } from 'vitest';
import { aiServiceClient } from '../src/integrations/aiService.client.js';
import { isAiServiceUp } from './helpers/aiService.js';

const aiUp = await isAiServiceUp();

describe('Personalized Course Recommendation AI Contract (V2 Hybrid)', () => {
  const sampleCatalog = [
    {
      id: 4,
      slug: 'lap-trinh-python-sql-thuc-chien-cho-ky-su-du-lieu-ai',
      title: 'Lập trình Python & SQL Thực chiến cho Kỹ sư Dữ liệu & AI',
      categoryName: 'Lập trình Nền tảng',
      shortDescription: 'Làm chủ Python 3.12, OOP, pytest, asyncio và PostgreSQL CTE, Window Functions.',
      difficultyLevel: 1,
      syllabusTopics: ['Python 3.12', 'PostgreSQL & Window Functions'],
      skills: [
        { code: 'PYTHON', name: 'Python 3.12 & Asyncio', role: 'LEARNING_OUTCOME', weight: 1.0 },
        { code: 'SQL', name: 'PostgreSQL & Window Functions', role: 'LEARNING_OUTCOME', weight: 1.0 },
      ],
      enrolledStudentsCount: 42,
      ratingAvg: 4.9,
      reviewCount: 18,
    },
    {
      id: 1,
      slug: 'ky-su-ai-thuc-chien-rag-agents-llmops',
      title: 'Kỹ sư AI Thực chiến: Hybrid RAG, Multi-Agent & LLMOps',
      categoryName: 'Trí tuệ nhân tạo & AI',
      shortDescription: 'Thiết kế Hybrid RAG, pgvector HNSW, BM25 RRF, ReAct Agent và đánh giá RAGAS.',
      difficultyLevel: 4,
      syllabusTopics: ['Hybrid RAG & pgvector HNSW', 'Multi-Agent & LLMOps'],
      skills: [
        { code: 'PYTHON', name: 'Python 3', role: 'PREREQUISITE', weight: 1.0 },
        { code: 'SQL', name: 'PostgreSQL', role: 'PREREQUISITE', weight: 0.8 },
        { code: 'RAG_VECTOR', name: 'Hybrid RAG & pgvector', role: 'LEARNING_OUTCOME', weight: 1.2 },
      ],
      enrolledStudentsCount: 58,
      ratingAvg: 5.0,
      reviewCount: 24,
    },
    {
      id: 4,
      slug: 'ky-su-du-lieu-hien-dai-streaming-kafka-pyspark-lakehouse',
      title: 'Kỹ sư Dữ liệu Hiện đại: Streaming Kafka, PySpark & Lakehouse',
      categoryName: 'Kỹ thuật Dữ liệu',
      shortDescription: 'Apache Kafka, Spark Structured Streaming, Parquet và Star Schema với dbt.',
      difficultyLevel: 4,
      syllabusTopics: ['Apache Kafka & Spark Streaming', 'Medallion Lakehouse & dbt'],
      skills: [
        { code: 'PYTHON', name: 'Python', role: 'PREREQUISITE', weight: 1.0 },
        { code: 'SQL', name: 'SQL', role: 'PREREQUISITE', weight: 1.0 },
        { code: 'KAFKA_SPARK', name: 'Apache Kafka & PySpark', role: 'LEARNING_OUTCOME', weight: 1.2 },
      ],
      enrolledStudentsCount: 31,
      ratingAvg: 4.9,
      reviewCount: 14,
    },
  ];

  it.skipIf(!aiUp)('routes non-IT beginner aiming for AI RAG to foundational Python & SQL first and advances Python-proficient learner to AI RAG via live AI Service', async () => {
    const beginnerRes = await aiServiceClient.recommendCourses({
      learner: {
        fullName: 'Sinh viên Kinh tế',
        careerGoal:
          'Em học Kinh tế trái ngành chưa biết lập trình, muốn trở thành Kỹ sư AI xây dựng Chatbot RAG',
        bio: 'Mới bắt đầu từ con số 0',
        cvSkills: [],
        completedCourseIds: [],
        interactions: [],
      },
      courses: sampleCatalog,
      topK: 3,
      mode: 'v2',
    });

    expect(beginnerRes.mode).toBe('v2');
    expect(beginnerRes.recommendations[0]?.slug).toBe('lap-trinh-python-sql-thuc-chien-cho-ky-su-du-lieu-ai');
    expect(beginnerRes.recommendations[0]?.recommendationStage).toBe('FOUNDATION_START');

    const advancedRes = await aiServiceClient.recommendCourses({
      learner: {
        fullName: 'Nguyễn Văn An',
        careerGoal: 'Trở thành AI Engineer chuyên sâu Hybrid RAG, pgvector HNSW và LLM Agents',
        bio: 'Lập trình viên Python đã nắm vững SQL',
        cvSkills: ['Python', 'PostgreSQL', 'FastAPI'],
        completedCourseIds: [4],
        interactions: [],
      },
      courses: sampleCatalog,
      topK: 2,
      mode: 'v2',
    });

    expect(advancedRes.recommendations[0]?.slug).toBe('ky-su-ai-thuc-chien-rag-agents-llmops');
    expect(advancedRes.recommendations[0]?.matchScorePct).toBeGreaterThanOrEqual(80);
  }, 15000);
});
