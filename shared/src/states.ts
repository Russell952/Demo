import type { DemoStatus } from "./types";

/**
 * Allowed demo status transitions. The pipeline is the only writer; these
 * rules keep an approval from running twice and stop a re-render while a
 * browser run is still in progress.
 */
export const VALID_STATUS_TRANSITIONS: Record<DemoStatus, DemoStatus[]> = {
  queued: ["planning", "failed"],
  planning: ["awaiting_approval", "failed"],
  awaiting_approval: ["running", "failed"],
  running: ["rendering", "failed"],
  rendering: ["done", "failed"],
  done: ["rendering", "failed"],
  failed: ["planning", "rendering", "failed"],
};

export function isValidStatusTransition(from: DemoStatus, to: DemoStatus): boolean {
  return VALID_STATUS_TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(from: string, to: string) {
    super(`Invalid demo status transition: ${from} → ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export function assertStatusTransition(from: DemoStatus, to: DemoStatus): void {
  if (!isValidStatusTransition(from, to)) throw new InvalidTransitionError(from, to);
}
