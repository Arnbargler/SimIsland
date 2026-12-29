import { HISTORY, type ClientReport, type ClientSample } from './protocol.js';

export function round(value: number) {
  return Math.round(value * 1000) / 1000;
}

export function timings(costs: number[]) {
  const n = costs.length;
  costs.sort((a, b) => a - b);
  return {
    meanMs: round(costs.reduce((a, b) => a + b, 0) / (n || 1)),
    p95Ms: round(costs[Math.ceil(.95 * n) - 1] ?? 0),
    p99Ms: round(costs[Math.ceil(.99 * n) - 1] ?? 0),
    maxMs: round(costs[n - 1] ?? 0),
  };
}

// One meter per browser connection and run. Never send a client's stats
// to another observer or use them to choose a simulation step.
export class BrowserMeter {
  private readonly start = performance.now();
  private window = this.start;
  private frameAt = 0;
  private poseAt = 0;
  private costs: number[] = [];
  private history: ClientSample[] = [];
  private frames = 0;
  private bytes = 0;
  private snapshots = 0;
  private windowBytes = 0;
  private windowFrames = 0;
  private windowPoses = 0;
  private maxGap = 0;
  private worstGap = 0;
  private firstTick = 0;
  private hidden = false;

  packet(bytes: number, tick?: number, paused = false) {
    this.bytes += bytes;
    this.windowBytes += bytes;
    if (tick === undefined) return;
    const now = performance.now();
    if (!this.snapshots) this.firstTick = tick;
    if (this.poseAt && !paused) {
      this.maxGap = Math.max(this.maxGap, now - this.poseAt);
      this.worstGap = Math.max(this.worstGap, this.maxGap);
    }
    this.poseAt = paused ? 0 : now;
    this.snapshots++;
    this.windowPoses++;
  }

  pauseChanged() { this.poseAt = 0; }

  frame(now: number) {
    if (this.frameAt) this.costs.push(now - this.frameAt);
    this.frameAt = now;
    this.frames++;
    this.windowFrames++;
  }

  private read(tick: number, paused: boolean) {
    const now = performance.now();
    const sec = Math.max(1, now - this.window) / 1000;
    const frames = timings(this.costs);
    return { tick, elapsedMs: Math.round(now - this.start), paused,
      visible: !this.hidden && !document.hidden,
      fps: round(this.windowFrames / sec), p95FrameMs: frames.p95Ms,
      p99FrameMs: frames.p99Ms, maxFrameMs: frames.maxMs,
      receivedHz: round(this.windowPoses / sec), bytesPerSecond: Math.round(this.windowBytes / sec),
      maxGapMs: round(this.maxGap) };
  }

  sample(tick: number, paused: boolean) {
    this.hidden ||= document.hidden;
    if (performance.now() - this.window < 1000) return;
    const sample = this.read(tick, paused);
    this.history.push(sample);
    if (this.history.length > HISTORY) this.history.shift();
    this.window = performance.now();
    this.hidden = document.hidden;
    this.windowBytes = this.windowFrames = this.windowPoses = this.maxGap = 0;
    this.costs = [];
    return sample;
  }

  report(tick: number, paused: boolean): ClientReport {
    const partial = this.read(tick, paused);
    return {
      viewport: { width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio },
      startedAtTick: this.firstTick, frames: this.frames, snapshots: this.snapshots,
      bytes: this.bytes, longestGapMs: round(this.worstGap),
      samples: this.history, latest: this.history.at(-1) ?? partial, partial,
    };
  }
}
