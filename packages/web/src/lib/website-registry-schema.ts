import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import { Database } from "bun:sqlite"
import { WebsiteRegistryIntegrityError, WebsiteRegistryStorageError } from "./website-registry-contract"

export const SCHEMA_VERSION = 1
export const LEGACY_SCHEMA_CHECKSUM = "d9e63ae0d83599605266918d3a2a12c76bfc9d0e941f66b62437eecefdf176f8"
const LEGACY_SCHEMA_FINGERPRINT = "35f48b3d0a60b66d16389e8e202c1153067c6cbc8edc377271b4dc7ca259cc79"

export const DDL = `
CREATE TABLE registry_schema (
  version INTEGER PRIMARY KEY,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
CREATE TABLE publication (
  id INTEGER PRIMARY KEY,
  catalog_sha256 TEXT NOT NULL UNIQUE CHECK (length(catalog_sha256) = 64 AND catalog_sha256 NOT GLOB '*[^0-9a-f]*'),
  catalog_path TEXT NOT NULL CHECK (catalog_path = '/expert-squads/catalogs/' || catalog_sha256 || '.json'),
  catalog_bytes INTEGER NOT NULL CHECK (catalog_bytes > 0),
  resource_total INTEGER NOT NULL CHECK (resource_total > 0),
  embedded_total INTEGER NOT NULL CHECK (embedded_total >= 0),
  importable_total INTEGER NOT NULL CHECK (importable_total >= 0),
  imported_at TEXT NOT NULL,
  activated_at TEXT,
  CHECK (embedded_total + importable_total = resource_total)
);
CREATE TABLE registry_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  active_publication_id INTEGER REFERENCES publication(id)
);
CREATE TABLE archive (
  sha256 TEXT PRIMARY KEY CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  file_count INTEGER NOT NULL CHECK (file_count > 0),
  relative_path TEXT NOT NULL UNIQUE
);
CREATE TABLE squad_revision (
  id INTEGER PRIMARY KEY,
  namespace TEXT NOT NULL CHECK (length(namespace) BETWEEN 1 AND 128),
  squad_id TEXT NOT NULL CHECK (length(squad_id) BETWEEN 1 AND 128),
  version TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 128),
  package_digest TEXT NOT NULL CHECK (length(package_digest) = 64 AND package_digest NOT GLOB '*[^0-9a-f]*'),
  facts_sha256 TEXT NOT NULL CHECK (length(facts_sha256) = 64 AND facts_sha256 NOT GLOB '*[^0-9a-f]*'),
  archive_sha256 TEXT NOT NULL REFERENCES archive(sha256),
  archive_path TEXT NOT NULL CHECK (archive_path LIKE '/expert-squads/archives/%'),
  disposition TEXT NOT NULL CHECK (disposition IN ('embedded_already_available', 'bundled_market_importable')),
  name TEXT NOT NULL,
  label TEXT NOT NULL,
  canonical_description TEXT NOT NULL,
  canonical_selector_summary TEXT NOT NULL,
  projected_skills INTEGER NOT NULL CHECK (projected_skills >= 0),
  projected_tools INTEGER NOT NULL CHECK (projected_tools >= 0),
  projected_mcp INTEGER NOT NULL CHECK (projected_mcp >= 0),
  package_skills INTEGER NOT NULL CHECK (package_skills >= 0),
  package_tools INTEGER NOT NULL CHECK (package_tools >= 0),
  package_mcp INTEGER NOT NULL CHECK (package_mcp >= 0),
  configuration_fields INTEGER NOT NULL CHECK (configuration_fields >= 0),
  configuration_required INTEGER NOT NULL CHECK (configuration_required >= 0),
  created_at TEXT NOT NULL,
  UNIQUE(namespace, squad_id, version),
  UNIQUE(package_digest)
);
CREATE TABLE squad_revision_locale (
  revision_id INTEGER NOT NULL REFERENCES squad_revision(id) ON DELETE CASCADE,
  locale TEXT NOT NULL CHECK (locale IN ('en', 'zh-CN')),
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  selector_summary TEXT NOT NULL,
  PRIMARY KEY (revision_id, locale)
);
CREATE TABLE squad_revision_pillar (
  revision_id INTEGER NOT NULL REFERENCES squad_revision(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  pillar TEXT NOT NULL CHECK (pillar IN ('code', 'work')),
  PRIMARY KEY (revision_id, ordinal),
  UNIQUE (revision_id, pillar)
);
CREATE TABLE squad_agent (
  revision_id INTEGER NOT NULL REFERENCES squad_revision(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  agent_id TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT,
  base_role TEXT NOT NULL,
  zh_label TEXT NOT NULL,
  zh_description TEXT,
  PRIMARY KEY (revision_id, agent_id),
  UNIQUE (revision_id, ordinal)
);
CREATE TABLE squad_workflow (
  revision_id INTEGER NOT NULL REFERENCES squad_revision(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  workflow_id TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  zh_label TEXT NOT NULL,
  zh_description TEXT NOT NULL,
  PRIMARY KEY (revision_id, workflow_id),
  UNIQUE (revision_id, ordinal)
);
CREATE TABLE squad_workflow_node (
  revision_id INTEGER NOT NULL,
  workflow_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  node_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  description TEXT NOT NULL,
  zh_description TEXT NOT NULL,
  PRIMARY KEY (revision_id, workflow_id, node_id),
  UNIQUE (revision_id, workflow_id, ordinal),
  FOREIGN KEY (revision_id, workflow_id) REFERENCES squad_workflow(revision_id, workflow_id) ON DELETE CASCADE,
  FOREIGN KEY (revision_id, agent_id) REFERENCES squad_agent(revision_id, agent_id)
);
CREATE TABLE squad_workflow_dependency (
  revision_id INTEGER NOT NULL,
  workflow_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  depends_on_node_id TEXT NOT NULL,
  PRIMARY KEY (revision_id, workflow_id, node_id, depends_on_node_id),
  UNIQUE (revision_id, workflow_id, node_id, ordinal),
  FOREIGN KEY (revision_id, workflow_id, node_id) REFERENCES squad_workflow_node(revision_id, workflow_id, node_id) ON DELETE CASCADE,
  FOREIGN KEY (revision_id, workflow_id, depends_on_node_id) REFERENCES squad_workflow_node(revision_id, workflow_id, node_id)
);
CREATE TABLE publication_revision (
  publication_id INTEGER NOT NULL REFERENCES publication(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES squad_revision(id),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  PRIMARY KEY (publication_id, revision_id),
  UNIQUE (publication_id, ordinal)
);
CREATE TABLE revision_download_counter (
  revision_id INTEGER PRIMARY KEY REFERENCES squad_revision(id) ON DELETE CASCADE,
  response_count INTEGER NOT NULL DEFAULT 0 CHECK (response_count >= 0),
  last_response_at TEXT
);
CREATE TABLE site_view_month (
  month TEXT PRIMARY KEY CHECK (length(month) = 7 AND month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  views INTEGER NOT NULL CHECK (views >= 0)
);
CREATE TABLE site_view_summary (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  total_views INTEGER NOT NULL CHECK (total_views >= 0),
  updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
);
CREATE INDEX publication_revision_revision ON publication_revision(revision_id);
CREATE INDEX squad_revision_identity ON squad_revision(namespace, squad_id);
`
export const SCHEMA_CHECKSUM = createHash("sha256").update(DDL).digest("hex")

export function inspectWebsiteRegistrySchema(databasePath: string) {
  try {
    statSync(databasePath)
  } catch (error) {
    if (isMissing(error)) return "absent" as const
    throw new WebsiteRegistryStorageError("Cannot inspect website registry", { cause: error })
  }
  try {
    const database = new Database(databasePath, { readonly: true, strict: true })
    try {
      const schema = database
        .query<{ version: number; checksum: string }, []>("SELECT version, checksum FROM registry_schema")
        .get()
      if (!schema || schema.version !== SCHEMA_VERSION)
        throw new WebsiteRegistryIntegrityError("Website Registry schema version is not 1")
      if (schema.checksum === SCHEMA_CHECKSUM) {
        assertSchema(database)
        return "current" as const
      }
      if (schema.checksum === LEGACY_SCHEMA_CHECKSUM) {
        const fingerprint = database
          .query<
            { name: string; type: string; sql: string },
            []
          >("SELECT name, type, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
          .all()
        if (sha256(JSON.stringify(fingerprint)) === LEGACY_SCHEMA_FINGERPRINT) return "legacy" as const
      }
      throw new WebsiteRegistryIntegrityError("Website Registry v1 DDL fingerprint is not eligible for reset")
    } finally {
      database.close()
    }
  } catch (error) {
    throw classifyRegistryError(error)
  }
}

export function isMissing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}
export function classifyRegistryError(error: unknown) {
  if (error instanceof WebsiteRegistryIntegrityError || error instanceof WebsiteRegistryStorageError) return error
  if (
    error instanceof Error &&
    "code" in error &&
    ["SQLITE_ERROR", "SQLITE_CORRUPT", "SQLITE_NOTADB"].includes(String(error.code))
  )
    return new WebsiteRegistryIntegrityError("Website registry is corrupt or has an invalid schema", { cause: error })
  return new WebsiteRegistryStorageError("Website registry storage unavailable", { cause: error })
}

export function quoteLiteral(value: string) {
  return `'${value.replaceAll("'", "''")}'`
}

export function sha256(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex")
}

export function assertSchema(database: Database) {
  const schema = database
    .query<{ version: number; checksum: string }, []>("SELECT version, checksum FROM registry_schema")
    .get()
  if (!schema || schema.version !== SCHEMA_VERSION || schema.checksum !== SCHEMA_CHECKSUM) {
    throw new WebsiteRegistryIntegrityError(
      "Website Registry schema version or DDL fingerprint does not match this release",
    )
  }
  const expected = new Database(":memory:", { strict: true })
  try {
    expected.exec(DDL)
    const fingerprint = (source: Database) =>
      source
        .query<
          { name: string; type: string; sql: string },
          []
        >("SELECT name, type, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
        .all()
    if (JSON.stringify(fingerprint(expected)) !== JSON.stringify(fingerprint(database))) {
      throw new WebsiteRegistryIntegrityError("Website Registry SQLite objects drifted from the canonical DDL")
    }
  } finally {
    expected.close()
  }
}
export function provisionSchema(database: Database) {
  database
    .transaction(() => {
      database.exec(
        `${DDL}\nINSERT INTO registry_schema(version, checksum, applied_at) VALUES (${SCHEMA_VERSION}, ${quoteLiteral(SCHEMA_CHECKSUM)}, ${quoteLiteral(new Date().toISOString())}); INSERT INTO registry_state(singleton, active_publication_id) VALUES (1, NULL); INSERT INTO site_view_summary(singleton, total_views, updated_at) VALUES (1, 0, 0);`,
      )
    })
    .immediate()
}
