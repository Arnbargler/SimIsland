import type { Point, Rect, Scenario as OriginalScenario } from './world.js';
import type { IslandMap } from './map.js';
import type { Scenario } from './arena.js';

export const HZ = 60;
export const MAX_VEHICLES = 500;
export const EVERY = 2;
// Distinct from wall, visiting, riding and every physical actor ID.
export const CONTROL_WAIT = -32768;
export const HISTORY = 300;
// Diagnostic thresholds only. Steering never reads the stall clock.
export const STALL_TICKS = 3 * HZ;
export const PROGRESS_METRES = 0.5;
// An omitted travel mode retains the free-roaming simulation used by older recordings.
export const legacyScenario: Scenario = { version: 2, layout: 'island', seed: 42, count: 1000 };
export const defaultScenario: Scenario = { ...legacyScenario, travel: 'lots' };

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

interface Capture extends Build {
  revision: string;
  hz: number;
  stopTick: number;
  checks: Checkpoint[];
}

// Keep the original single-shape recordings readable.
export interface Recording extends Capture {
  version: 1;
  scenario: OriginalScenario;
  commands: Command[];
}

export interface Move extends Command { entity: number }

export interface WalkSummary {
  stalled: number;
  longestStallTicks: number;
  longestStallId: number;
  longestStallLocation: string;
  peakStallTicks: number;
  peakStallId: number;
  peakStallLocation: string;
}

// Cumulative location counters are exported once, outside the sample history.
export interface CongestionLocation {
  label: string;
  centre?: Point;
  stalls: number;
  peakStallTicks: number;
  peakStallId: number;
  peakAtTick?: number;
  peakPosition?: Point;
  arrivals?: number;
  departures?: number;
  junctionEntries?: number;
  crossings?: number;
  unmarkedCrossings?: number;
}

export interface PedestrianStats {
  walking: number;
  riding?: number;
  visiting: number;
  arrivals: number;
  crossings: number; // completed on a marked crosswalk
  unmarkedCrossings: number;
  offPavement: number;
  unreachableLots: number;
  progress?: WalkSummary;
}

export type SignalColor = 'green' | 'amber' | 'red' | 'walk' | 'wait';
export interface SignalHead { key:string; color:SignalColor; vehicleColor?:SignalColor }
export interface ControlStats {
  stops:number; requests:number; walkPhases:number; signalPhases:number;
  waitingDrivers:number; waitingWalkers:number; heads:SignalHead[];
}
export interface ControlStatus {
  id:number; kind:'stop'|'yield'|'signal'|'pedestrian'; reason:string;
}
export interface VehicleStats {
  controls?:ControlStats;
  parking?: { spaces: number; occupied: number; parking: number; reversing: number;
    arrivals: number; departures: number; alternatives: number };
  destinations?: { arrivals: number; redirects: number; excludedEnds: number };
  junctions?: { passed: number; yielding: number; blockedExits: number; committed: number; laneChanges?: number };
  laneReplans?: number;
  braking: number;
  stopped: number; // At a destination, distinct from a blocked vehicle.
  minClearance: number;
  maxSpeed: number; // km/h
  sweptChecks: number;
  safetyStops: number;
}

export interface RiderStatus {
  vehicle: number;
  seat: number;
  owner: boolean;
  phase: 'riding' | 'exiting' | 'walking to lot' | 'visiting' | 'returning' | 'boarding';
  lot?: number;
  door?: Point;
}
export interface OccupantStatus {
  owner: number;
  capacity: number;
  occupants: number[];
  party: number[];
  waitingFor?: number[];
}
export interface OwnershipStats {
  owners: number;
  seats: number;
  aboard: number;
  walking: number;
  visiting: number;
  waitingVehicles: number;
  boardings: number;
  alightings: number;
  passengerBoardings: number;
  blockedDoors: number;
}
export interface TransitRider {
  phase: 'driving'|'walking to stop'|'waiting'|'approaching bus'|'queued at door'|'boarding'|'riding'|'transfer'|'walking onward'|'visiting lot';
  route:number; from?:number; to?:number; vehicle?:number; seat?:number; lot?:number;
}
export interface TransitVehicle {
  route:number; stop:number; phase:'approach'|'entering'|'parked'|'leaving'|'reversing'; capacity:number;
  driver:number; passengers:number[]; waiting:number;
}
export interface TransitStats {
  buses:number; waiting:number; walking:number; aboard:number; boardings:number; alightings:number;
  transfers:number; completed:number; fullDepartures:number; blockedDoors:number; arrivals:number; departures:number;
}
export interface VehicleStatus {
  control?:ControlStatus;
  transit?: TransitVehicle;
  ownership?: OccupantStatus;
  parking?: { phase: 'approach' | 'entering' | 'parked' | 'reversing' | 'searching';
    lot: number; space?: number; reason?: string };
  destination?: { label: string; manual: boolean };
  junction?: { id: string; turn: 'straight' | 'left' | 'right' | 'turnaround';
    state: 'approaching' | 'yielding' | 'exit blocked' | 'committed'; blocker?: number };
  crossing?: { passed: number; target: number; creeping: boolean };
  profile: number;
  direction: 1 | -1;
  speed: number; // km/h
  heading: number; // Degrees clockwise from +X.
  steering: number;
  offset: number;
  clearance: number;
  braking: boolean;
  stoppingDistance: number;
  remaining: number;
  dwellTicks: number;
  lastStop?: { speed: number; distance: number };
}

export interface TrafficStats {
  transit?: TransitStats;
  ownership?: OwnershipStats;
  creeps?: number;
  vehiclesMoving: number;
  vehicleTrips: number;
  yieldingVehicles: number;
  waitingWalkers: number;
  yields: number;
  resumes: number;
  closest: number | null;
  impacts: number;
  overlaps: number;
}

export interface TrafficEvent {
  tick: number;
  type: 'brake' | 'resume' | 'wait' | 'cross' | 'impact' | 'overlap' | 'creep';
  vehicle: number;
  walker: number;
  speed: number;
  gap: number;
  steering: number;
  position: Point;
}

export interface Stats {
  tick: number;
  paused: boolean;
  elapsedMs: number;
  hz: number;
  sentHz: number;
  meanMs: number;
  p95Ms: number;
  p99Ms: number;
  maxStepMs: number;
  late: number;
  maxLagMs: number;
  queued: number;
  peakQueue: number;
  lastWaitMs: number;
  totalWaitMs: number;
  jobs: number;
  clients: number;
  generationMs: number;
  initialRoutesMs: number;
  rssMiB: number;
  moving: number;
  completed: number;
  distinctArrivals: number;
  blocked: number;
  longestWaitTicks: number;
  longestWaitId: number;
  pedestrians?: PedestrianStats;
  vehicles?: VehicleStats;
  traffic?: TrafficStats;
}

export interface ClientSample {
  tick: number;
  elapsedMs: number;
  paused: boolean;
  visible: boolean;
  fps: number;
  p95FrameMs: number;
  p99FrameMs: number;
  maxFrameMs: number;
  receivedHz: number;
  bytesPerSecond: number;
  maxGapMs: number;
}

export interface ClientReport {
  viewport: { width: number; height: number; pixelRatio: number };
  startedAtTick: number;
  frames: number;
  snapshots: number;
  bytes: number;
  longestGapMs: number;
  samples: ClientSample[];
  latest: ClientSample;
  partial: ClientSample;
}

export interface Incident extends Capture {
  version: 2;
  scenario: Scenario;
  commands: Move[];
  focus: number;
  inspection: {
    selected: Inspection;
    longestWaits: Inspection[];
    longestStalls?: Inspection[];
  };
  congestion?: CongestionLocation[];
  trafficEvents?: TrafficEvent[];
  transit?: {stats:TransitStats;vehicles:TransitVehicle[];residents:{id:number;state:TransitRider}[]};
  ownership?: { vehicles: OccupantStatus[]; residents: { id: number; state: RiderStatus }[] };
  performance: {
    server: { latest: Stats; samples: Stats[]; partial: Stats };
    client?: ClientReport;
  };
}

export interface VisitStatus {
  rider?: RiderStatus;
  transitRider?: TransitRider;
  vehicle?: VehicleStatus;
  yieldingTo?: number;
  destinationLot?: number;
  visitingTicks?: number;
  stallTicks?: number;
}

export interface Inspection extends VisitStatus {
  entity: number;
  position: Point;
  route: Point[];
  trips: number;
  waitTicks: number;
  blockedBy: number | 'wall' | 'traffic control' | null;
}

type RunControl = { runId: number } & (
  | { type: 'pause' | 'resume' | 'step' | 'export' }
  | { type: 'reset'; scenario: Scenario }
  | { type: 'select'; entity: number }
  | { type: 'move'; entity: number; point: Point }
);

// A complete local draft replaces the map. Only commands that operate
// on a particular live run carry its ID.
export type Request = RunControl | { type: 'applyMap'; map: IslandMap };

export type NetworkEvent = { id: number } & (Request | { type: 'connect' | 'disconnect' });

export type ServerMessage =
  | ({ type: 'init'; runId: number; world: { vehicles?: number[]; map?: IslandMap; revision: string; bounds: Rect; walls: Rect[]; radius: number };
       scenario: Scenario; paused: boolean; mapApplied?: true } & Build)
  | { type: 'state'; runId: number; paused: boolean; tick: number }
  | { type: 'stats'; stats: Stats }
  | ({ type: 'focus'; entity: number; goal: Point; route: Point[]; waitTicks: number; trips: number } & VisitStatus)
  | { type: 'accepted'; tick: number; seq: number; entity: number }
  | { type: 'error'; message: string }
  | { type: 'recording'; recording: Incident };
