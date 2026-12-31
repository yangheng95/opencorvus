import { describe, expect, test } from "bun:test"
import { isArtifactFrameExpandable } from "../src/services/artifact-space"
import { shouldShowAutomationTargetStart } from "../src/services/automations"

describe("Round 5 non-UI contracts — Space, Automations, Select & Goal HUD", () => {
  test("shouldShowAutomationTargetStart deduplicates same-second single-target runs while keeping multi-target and delayed starts", () => {
    const formatSecond = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString()

    // Single-target run whose target starts 26ms after the fire inside the same formatted second
    expect(
      shouldShowAutomationTargetStart({
        heading: true,
        fireStartedAt: 1_798_652_368_010,
        targetStartedAt: 1_798_652_368_036,
        formatTimestamp: formatSecond,
      }),
    ).toBe(false)

    // Single-target run whose target actually started in a later formatted second
    expect(
      shouldShowAutomationTargetStart({
        heading: true,
        fireStartedAt: 1_798_652_368_010,
        targetStartedAt: 1_798_652_371_250,
        formatTimestamp: formatSecond,
      }),
    ).toBe(true)

    // Multi-target child row (heading = false) always preserves its target start timestamp
    expect(
      shouldShowAutomationTargetStart({
        heading: false,
        fireStartedAt: 1_798_652_368_010,
        targetStartedAt: 1_798_652_368_036,
        formatTimestamp: formatSecond,
      }),
    ).toBe(true)

    // Non-finite or missing target timestamps yield false cleanly
    expect(
      shouldShowAutomationTargetStart({
        heading: false,
        fireStartedAt: 1_798_652_368_010,
        targetStartedAt: null,
        formatTimestamp: formatSecond,
      }),
    ).toBe(false)
  })

  test("isArtifactFrameExpandable suppresses nested fullscreen expansion when hosted in Artifact Space Inspector", () => {
    expect(isArtifactFrameExpandable({ propExpandable: undefined, hostedInSpaceInspector: false })).toBe(true)
    expect(isArtifactFrameExpandable({ propExpandable: true, hostedInSpaceInspector: false })).toBe(true)
    expect(isArtifactFrameExpandable({ propExpandable: false, hostedInSpaceInspector: false })).toBe(false)
    expect(isArtifactFrameExpandable({ propExpandable: true, hostedInSpaceInspector: true })).toBe(false)
    expect(isArtifactFrameExpandable({ propExpandable: undefined, hostedInSpaceInspector: true })).toBe(false)
  })
})
