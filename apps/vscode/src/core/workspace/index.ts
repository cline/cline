/**
 * Workspace module exports for multi-workspace support
 */

// Export workspace path parsing utilities
export { getWorkspaceBasename, workspaceResolver } from "./WorkspaceResolver"
export { WorkspaceRootManager } from "./WorkspaceRootManager"
// Re-export convenience function at module level for easier imports
// Usage: import { resolveWorkspacePath } from "@core/workspace"

export { analyzeProject, formatProjectAnalysisReport } from "./ProjectIntelligence"
export type { ProjectAnalysisOptions, ProjectAnalysisReport } from "./ProjectIntelligence"

export { analyzeProjectArchitecture, formatProjectArchitectureReport } from "./ProjectArchitecture"
export type { ProjectArchitectureOptions, ProjectArchitectureReport, ArchitectureNode, ArchitectureEdge } from "./ProjectArchitecture"

export { diagnoseProjectCode, formatCodeDiagnosticReport } from "./CodeDiagnostic"
export type { CodeDiagnosticOptions, CodeDiagnosticFinding, CodeDiagnosticReport } from "./CodeDiagnostic"

export { prioritizeCodeDiagnostic, formatIntelligentDiagnosticReport } from "./CodeDiagnosticPrioritizer"
export type { DiagnosticPriority, PrioritizedCodeFinding, IntelligentDiagnosticReport } from "./CodeDiagnosticPrioritizer"

export { createDevelopmentPlan, formatDevelopmentPlan } from "./DevelopmentPlanner"
export type { DevelopmentPlanningInput, DevelopmentPlan, DevelopmentPlanStep, DevelopmentPlanRisk } from "./DevelopmentPlanner"

export { analyzeProjectTests, formatTestIntelligenceReport } from "./TestIntelligence"
export type { TestIntelligenceOptions, TestIntelligenceReport } from "./TestIntelligence"

export { createTddScenarioPlan, formatTddScenarioPlan } from "./TddScenarioPlanner"

export { analyzeProjectCoverage, formatProjectCoverageReport } from "./CoverageIntelligence"
export type { CoverageMetric, CoverageFileSummary, ProjectCoverageReport, ProjectCoverageOptions } from "./CoverageIntelligence"
export type { TddScenarioCategory, TddScenario, TddScenarioInput, TddScenarioPlan } from "./TddScenarioPlanner"

export {
	createDevelopmentExecutionState,
	approveDevelopmentExecution,
	rejectDevelopmentExecution,
	startDevelopmentExecutionTask,
	finishDevelopmentExecutionTask,
	requestDevelopmentExecutionCancellation,
} from "./DevelopmentExecution"
export type {
	ExecutionApproval,
	ExecutionStatus,
	ExecutionTaskStatus,
	ExecutionTaskDefinition,
	ExecutionTaskState,
	DevelopmentExecutionState,
} from "./DevelopmentExecution"

export {
	authorizeDevelopmentTaskToolCall,
} from "./DevelopmentExecutionAdapter"
export type {
	ExistingToolApprovalRequest,
	ExistingToolApprovalDecision,
	ExistingToolApprovalPort,
	DevelopmentTaskToolAuthorization,
} from "./DevelopmentExecutionAdapter"

export {
	normalizeDebugEvidence,
	createDebuggingProposal,
	approveDebuggingProposal,
	rejectDebuggingProposal,
	assertDebuggingProposalApproved,
} from "./DebuggingEvidence"
export type {
	DebugEvidenceSource,
	DebugEvidenceSeverity,
	DebugEvidenceInput,
	DebugEvidenceRecord,
	DebugEvidenceReport,
	DebugEvidenceOptions,
	DebuggingHypothesis,
	DebuggingProposal,
} from "./DebuggingEvidence"

export { DevelopmentExecutionSessionBridge } from "./DevelopmentExecutionSessionBridge"

export {
	createControlledRepairLoop,
	startControlledRepairAttempt,
	finishControlledRepairAttempt,
	cancelControlledRepairLoop,
} from "./ControlledRepairLoop"
export type {
	RepairCheckStatus,
	RepairLoopStatus,
	RepairValidationCheck,
	RepairAttemptResult,
	ControlledRepairLoop,
	ControlledRepairOptions,
} from "./ControlledRepairLoop"
