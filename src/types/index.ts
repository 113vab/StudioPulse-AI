export type PageId =
  | 'command'
  | 'incidents'
  | 'investigator'
  | 'evidence-graph'
  | 'analytics'
  | 'performance'
  | 'insights'
  | 'action-center'
  | 'data-methodology'
  | 'about'
  | 'content-analysis'
  | 'streaming-monitor'
  | 'data-evidence'
  | 'workspaces'
  | 'dataset-studio';

export type ViewingContext = 'Mobile' | 'PC';
export type ProvenanceCategory = 'SOURCE VALUE' | 'CALCULATED VALUE' | 'ANALYTICAL INFERENCE';

export interface FilterState {
  context: ViewingContext | 'All';
  resolution: string | 'All';
  stallCondition: 'No Stalls' | 'Moderate Stalls' | 'Heavy Stalls' | 'All';
  minBitrateKbps: number;
  searchQuery: string;
}

export type RiskLevel = 'STABLE' | 'ATTENTION NEEDED' | 'CRITICAL';

export interface PlaybackProfile {
  id: string;
  pvsId: string; // Real PVS Identifier from ITU-T P.1203 dataset
  profileName: string;
  context: ViewingContext;
  codec: string;
  resolution: string;
  bitrateKbps: number;
  fps: number;
  stallCount: number;
  stallDurationSec: number;
  initialDelaySec: number;
  subjectiveMOS: number; // 1.00 - 5.00
  videoQualityO22: number; // 1.00 - 5.00
  integratedQoEO46: number; // 1.00 - 5.00
  status: 'ABOVE BASELINE' | 'NORMAL RANGE' | 'BELOW BASELINE';
  riskLevel: RiskLevel; // Calculated by StudioPulse AI
  isAnomaly?: boolean;
  provenance: {
    source: ProvenanceCategory;
    reference: string;
  };
}

export interface CorrelationItem {
  id: string;
  pair: string;
  rValue: number;
  rSquared: number;
  pValueStr: string;
  direction: 'Negative' | 'Positive';
  strength: 'Strong' | 'Moderate' | 'Weak';
  interpretation: string;
  provenance: ProvenanceCategory;
}

export interface HealthScoreData {
  score: number; // 0 - 100
  rating: string; // e.g. "Optimal", "Good", "Requires Attention"
  provenance: ProvenanceCategory;
  breakdown: {
    mosContribution: number;
    qoeContribution: number;
    stallPenalty: number;
    bitrateContribution: number;
  };
}

export interface ContextMetrics {
  context: ViewingContext;
  profileCount: number;
  avgMOS: number;
  avgVideoQualityO22: number;
  avgIntegratedQoE: number;
  avgStallDurationSec: number;
  avgBitrateKbps: number;
  topStallCondition: string;
}

export interface ResolutionMetrics {
  resolution: string;
  profileCount: number;
  avgMOS: number;
  avgBitrateKbps: number;
  avgStallDurationSec: number;
}

export type Severity = 'Critical' | 'Warning' | 'Positive';

export interface IncidentRecord {
  id: string;
  code: string;
  title: string;
  affectedArea: string; // e.g. Mobile Playback (PVS_05)
  severity: Severity;
  detectionSignal: string;
  evidenceStrength: 'VERY STRONG' | 'STRONG' | 'MODERATE' | 'WEAK';
  status: 'DETECTED' | 'INVESTIGATING' | 'EVIDENCE COLLECTED' | 'ACTION RECOMMENDED' | 'READY FOR INVESTIGATION';
  observedMOS: number;
  baselineMOS: number;
  stallDurationSec: number;
  impactScore: string;
  pvsId: string;
}

export interface HypothesisRecord {
  id: string;
  code: string;
  title: string;
  status: 'POSSIBLE' | 'STRONG SIGNAL' | 'MODERATE' | 'WEAK';
  evidenceScore: 'VERY STRONG' | 'STRONG' | 'MODERATE' | 'WEAK';
  scoreValue: number;
  evidenceDescription: string;
  details: string;
}

export interface EvidenceNode {
  id: string;
  label: string;
  sublabel: string;
  type: 'incident' | 'profile' | 'context' | 'metric' | 'signal' | 'action';
  observedValue: string;
  baselineValue: string;
  variance: string;
  evidenceText: string;
  ruleTriggered: string;
  connections: string[];
}

export interface SmartInsight {
  id: string;
  title: string;
  severity: Severity;
  category: 'Stalling' | 'Context' | 'Bitrate' | 'Quality Score';
  signal: string;
  evidence: string;
  whyItMatters: string;
  recommendedAction: string;
  affectedProfilesCount?: number;
  targetPage?: PageId;
  evidenceDetails?: {
    observedValue: string;
    baselineValue: string;
    variance: string;
    ruleTriggered: string;
    affectedDimension: string;
  };
}

export interface ActionPriorityItem {
  id: string;
  priorityCode: 'PRIORITY 01' | 'PRIORITY 02' | 'PRIORITY 03';
  priorityTitle: string;
  severity: Severity;
  whySignal: string;
  recommendedAreas: string[];
  effort: 'Low' | 'Medium' | 'High';
  status: 'Pending' | 'In Progress' | 'Optimized';
}

export interface Recommendation {
  id: string;
  priority: 'Critical' | 'High Priority' | 'Medium Priority' | 'Positive';
  title: string;
  summary: string;
  rootCause: string;
  actionItems: string[];
  expectedImpact: string;
  effort: 'Low' | 'Medium' | 'High';
  status: 'Pending' | 'In Progress' | 'Optimized';
}

export interface DetectedAnomaly {
  id: string;
  title: string;
  severity: Severity;
  dimension: 'Playback Profile' | 'Viewing Context' | 'Resolution' | 'Stall Condition';
  targetName: string;
  metric: string;
  observedValue: string;
  expectedBaseline: string;
  performanceImpact: string;
  recommendedInvestigation: string;
  zScore?: number;
}

export interface InvestigationQueryResult {
  question: string;
  dataAnalysis: string;
  metricComparison: {
    target: string;
    observed: string;
    baseline: string;
    variance: string;
  };
  anomalyDetection: string;
  evidence: string[];
  recommendation: string;
}

export interface ProfileRecord {
  id: string;
  pvsId: string;
  context: ViewingContext;
  resolution: string;
  bitrateKbps: number;
  stallDurationSec: number;
  subjectiveMOS: number;
  status: 'Optimal' | 'Degraded' | 'Critical Stalls';
}

export interface TimeSeriesPoint {
  time: string;
  overallMOS: number;
  mobileMOS: number;
  pcMOS: number;
  stallDurationSec: number;
}
