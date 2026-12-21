---
name: game-production-method
description: Plan and verify playable games through deterministic simulation, asset provenance, measured performance and visible playtesting.
---

# Game production and verification

## Establish the play contract

Describe what players can do, how the world responds, the challenge and feedback, and what a complete session looks like. Choose mechanics, language, engine, controls, entity counts, content volume, supported locales and packaging from the request and project. Identify assumptions. Derive timing budgets from the target device, display and intended pace. State the scene, load, measurement interval and acceptable result.

## Make outcomes reproducible

Keep rendering separate from simulation. Use discrete turns or a fixed step appropriate to the design, explicit input ordering and seeded randomness. Compare actual state and outcomes after replaying the same commands. Verify save and resume when supported. Exercise normal play and meaningful boundary conditions with focused non-visual tests. For a puzzle, verify representative solutions and recovery. For continuous action, profile peak concurrent interactions and frame timing. Choose balance experiments from the game’s actual decisions and risks.

## Integrate assets and controls

Use supplied or original assets and verified permissively licensed materials. Record each external asset’s creator, source, license, local file, modifications and attribution. Match artwork, animation, sound and input feedback to the intended experience. Check readability and accessibility in every supported language. Validate distribution requirements in the actual target environment.

## Verify visible playability

Launch the real build in an isolated, user-visible window. Play the requested journey, inspect current screenshots and measure representative and demanding scenes against the agreed budgets. Check input response, feedback and sound where relevant. Report environment, measurements, defects and unresolved constraints. Repair and repeat affected journeys with fresh evidence. Never create or run automated interface tests, screenshot baselines or pixel comparisons.
