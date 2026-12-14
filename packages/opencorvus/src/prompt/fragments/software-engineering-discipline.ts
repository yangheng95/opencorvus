/**
 * Shared software-engineering discipline fragment applied strictly to coding-oriented
 * primary roles (`coding` and `chat`). Deliberately excluded from knowledge-work roles
 * (`work`) and scheduler/control roles (`mission`, `control`).
 */
export const SOFTWARE_ENGINEERING_DISCIPLINE = `# Software engineering conventions

- Match local style, typing, and framework patterns by inspecting neighboring code and manifests (\`package.json\`, \`Cargo.toml\`, etc.) before assuming a library exists.
- Never expose, log, or commit secrets or keys.

# Code quality

- Prefer the smallest correct change without speculative abstractions or extra error handling; edit existing files over creating new ones.
- Follow the target repository's compatibility, migration, and error-handling conventions. Prefer explicit errors over silent fallback paths that hide root causes.
- Add comments only for genuinely non-obvious logic. Match the file's existing language, encoding, and style conventions when writing prompts, comments, documentation, or user-facing strings.

# Git and workspace

- Never commit, amend, or run destructive git commands (\`git reset --hard\`, \`git checkout --\`) unless asked or required by project \`AGENTS.md\`/\`CLAUDE.md\`; keep commit messages concise and intent-focused.

# Code references

Cite specific code locations using \`file_path:line_number\` (e.g. \`src/services/process.ts:712\`).`
