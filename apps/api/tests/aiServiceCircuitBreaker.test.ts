import { afterEach, describe, expect, it } from 'vitest';
import { AiServiceClient } from '../src/integrations/aiService.client.js';

describe('AiServiceClient Dual-Endpoint GPU -> CPU Auto-Failover Circuit Breaker', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('trips CLOSED -> OPEN after consecutive GPU 503/network failures, serves seamlessly from CPU fallback without timeout wait, and recovers via HALF_OPEN -> CLOSED', async () => {
    let gpuHealthy = false;
    let gpuHits = 0;
    let cpuHits = 0;

    globalThis.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('http://gpu-primary:8000')) {
        gpuHits += 1;
        if (!gpuHealthy) {
          return new Response('GPU instance stopped', { status: 503, statusText: 'Service Unavailable' });
        }
        return new Response(JSON.stringify({ servedBy: 'GPU_T4', status: 'ANALYZED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.startsWith('http://cpu-fallback:8000')) {
        cpuHits += 1;
        return new Response(JSON.stringify({ servedBy: 'CPU_STANDBY', status: 'ANALYZED' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Unknown host', { status: 404 });
    };

    const client = new AiServiceClient({
      primaryUrl: 'http://gpu-primary:8000',
      fallbackUrl: 'http://cpu-fallback:8000',
      apiKey: 'internal_shared_secret_2026',
      failureThreshold: 2,
      cooldownMs: 500,
    });

    expect(client.getCircuitStatus().state).toBe('CLOSED');

    // Request 1: GPU fails (1/2) -> instant retry succeeds on CPU
    const r1 = await client.analyzeProctoringFrame<{ servedBy: string }>({ imageBase64: 'a'.repeat(40) });
    expect(r1.servedBy).toBe('CPU_STANDBY');
    expect(client.getCircuitStatus().state).toBe('CLOSED');
    expect(gpuHits).toBe(1);
    expect(cpuHits).toBe(1);

    // Request 2: GPU fails (2/2) -> trips breaker to OPEN + instant retry succeeds on CPU
    const r2 = await client.analyzeProctoringFrame<{ servedBy: string }>({ imageBase64: 'a'.repeat(40) });
    expect(r2.servedBy).toBe('CPU_STANDBY');
    expect(client.getCircuitStatus().state).toBe('OPEN');
    expect(gpuHits).toBe(2);
    expect(cpuHits).toBe(2);

    // Request 3 while OPEN: skips GPU completely (gpuHits stays 2!) -> 0ms wasted wait
    const r3 = await client.analyzeProctoringFrame<{ servedBy: string }>({ imageBase64: 'a'.repeat(40) });
    expect(r3.servedBy).toBe('CPU_STANDBY');
    expect(gpuHits).toBe(2);
    expect(cpuHits).toBe(3);

    // Wait for cooldown (500ms) & bring GPU back online -> HALF_OPEN probe reclaims GPU & closes breaker
    await new Promise((resolve) => setTimeout(resolve, 550));
    gpuHealthy = true;
    expect(client.getCircuitStatus().state).toBe('HALF_OPEN');

    const r4 = await client.analyzeProctoringFrame<{ servedBy: string }>({ imageBase64: 'a'.repeat(40) });
    expect(r4.servedBy).toBe('GPU_T4');
    expect(client.getCircuitStatus().state).toBe('CLOSED');
    expect(gpuHits).toBe(3);
    expect(cpuHits).toBe(3);
  });

  it('does NOT trip circuit breaker on logical 404 client errors', async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: 'Session not found' }), {
        status: 404,
        statusText: 'Not Found',
      });

    const client = new AiServiceClient({
      primaryUrl: 'http://gpu-primary:8000',
      fallbackUrl: 'http://cpu-fallback:8000',
      apiKey: 'internal_shared_secret_2026',
      failureThreshold: 1,
      cooldownMs: 1000,
    });

    await expect(
      client.askSessionTutor({ cohortId: 1, sessionId: 9999, question: 'Test', currentVideoSec: 0 })
    ).rejects.toThrow(/404/);

    expect(client.getCircuitStatus().state).toBe('CLOSED');
  });
});
