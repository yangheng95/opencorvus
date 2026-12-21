// Git reads these as the lowest-priority defaults. Project ignore negations
// can opt individual untracked inputs back in. Index entries are authoritative.
const generated = [
  "node_modules/",
  "dist/",
  "build/",
  "out/",
  "target/",
  ".next/",
  ".nuxt/",
  ".svelte-kit/",
  ".turbo/",
  ".parcel-cache/",
  ".cache/",
  ".venv/",
  "venv/",
  "__pycache__/",
  "*.pyc",
  "coverage/",
  ".nyc_output/",
  "*.exe",
  "*.dll",
  "*.dylib",
  "*.pdb",
  "*.pt",
  "*.witness",
  "*.log",
  "*.log.[0-9]*",
  "**/results/**/*.jsonl",
]

export const sessionSnapshotExcludes = [
  "# --- opencorvus snapshot baseline (auto-managed, do not edit) ---",
  ".opencorvus/",
  ...generated,
  "# --- end baseline ---",
  "",
].join("\n")

// Engine checkpoints capture project configuration, and declared result
// artifacts are added explicitly by prepareRepository after discovery.
export const taskCheckpointExcludes = [...generated, "*.zip", "*.npz", ""].join("\n")
