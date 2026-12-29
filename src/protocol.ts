import type { Point, Scenario, World } from './world.js';

export const HZ = 60;
export const EVERY = 2;

export interface Build {
  build: string;
  runtime: string;
}

export interface Command {
  tick: number;
  seq: number;
  point: Point;
}

export interface Checkpoint {
  tick: number;
  digest: string;
}

export interface Recording extends Build {
  version: 1;
  scenario: Scenario;
  revision: string;
  hz: number;
  stopTick: number;
  commands: Command[];
  checks: Checkpoint[];
}

export interface RouteRequest extends Command {
  from: Point;
  revision: string;
}

export interface RouteResult extends RouteRequest {
  route: Point[] | null;
}

export interface Stats {
  hz: number;
  sentHz: number;
  meanMs: number;
  p95Ms: number;
  p99Ms: number;
  late: number;
  lastWaitMs: number;
  totalWaitMs: number;
  jobs: number;
  clients: number;
  generationMs: number;
}

export interface Snapshot {
  type: 'snapshot';
  tick: number;
  entity: 1;
  position: Point;
  route: Point[];
  // Keep the complete accepted path for the trail, even after arrival.
  path: Point[];
  seq: number;
  stats: Stats;
}

export type ServerMessage =
  | ({ type: 'init'; world: World; scenario: Scenario; preview: Point[] } & Build)
  | Snapshot
  | { type: 'accepted'; tick: number; seq: number }
  | { type: 'error'; message: string }
  | { type: 'recording'; recording: Recording };

export type NetworkEvent =
  | { type: 'connect' | 'disconnect' | 'export'; id: number }
  | { type: 'move'; id: number; point: Point };
