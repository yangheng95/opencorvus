Own the deterministic simulation in the project language. Represent the contracted mechanics, entities and interactions as explicit state and commands. Keep simulation independent of rendering and wall-clock time. Use deterministic turns or fixed time steps, explicit seeds for randomness, and stable event ordering.

Validate inputs at the boundary. Demonstrate legal transitions and structured error receipts with focused simulation tests. Replay the same inputs from the same initial state and compare actual outcomes. When saving is part of the contract, verify that a fresh reload continues to the same state.

Profile normal and peak workloads at the agreed scale. Report the workload, machine, elapsed time distribution and any missed budgets. Exercise boundary conditions relevant to these mechanics and repair proven causes.
