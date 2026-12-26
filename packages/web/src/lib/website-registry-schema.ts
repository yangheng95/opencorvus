import { createHash } from "node:crypto"
import { statSync } from "node:fs"
import { Database } from "bun:sqlite"
import { assertRevisionProjection, revisionProjection } from "./website-registry-revisions"
import {
  registryDigest,
  websiteRegistryFacts,
  WebsiteRegistryIntegrityError,
  WebsiteRegistryStorageError,
} from "./website-registry-contract"

export const SCHEMA_VERSION = 3
export const LEGACY_SCHEMA_CHECKSUM = "d9e63ae0d83599605266918d3a2a12c76bfc9d0e941f66b62437eecefdf176f8"
const LEGACY_SCHEMA_FINGERPRINT = "35f48b3d0a60b66d16389e8e202c1153067c6cbc8edc377271b4dc7ca259cc79"

export const V1_DDL = `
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

// Preserve the v1 DDL verbatim. New databases and upgrades run the same
// versioned transformation, including SQLite's own ALTER TABLE rewrites.
const V1_CHECKSUM = sha256(V1_DDL)
const PREPARE_V2 = "CREATE TEMP TABLE publication_key (id INTEGER PRIMARY KEY, projection_sha256 TEXT NOT NULL);"
const MIGRATE_V2 = `
CREATE TABLE publication_next (
  id INTEGER PRIMARY KEY,
  catalog_sha256 TEXT NOT NULL CHECK (length(catalog_sha256) = 64 AND catalog_sha256 NOT GLOB '*[^0-9a-f]*'),
  catalog_path TEXT NOT NULL CHECK (catalog_path = '/expert-squads/catalogs/' || catalog_sha256 || '.json'),
  catalog_bytes INTEGER NOT NULL CHECK (catalog_bytes > 0),
  resource_total INTEGER NOT NULL CHECK (resource_total > 0),
  embedded_total INTEGER NOT NULL CHECK (embedded_total >= 0),
  importable_total INTEGER NOT NULL CHECK (importable_total >= 0),
  imported_at TEXT NOT NULL,
  activated_at TEXT,
  projection_sha256 TEXT NOT NULL CHECK (length(projection_sha256) = 64 AND projection_sha256 NOT GLOB '*[^0-9a-f]*'),
  UNIQUE (catalog_sha256, projection_sha256),
  CHECK (embedded_total + importable_total = resource_total)
);
INSERT INTO publication_next SELECT p.*, k.projection_sha256 FROM publication p JOIN publication_key k USING (id);
DROP TABLE publication_key;
DROP TABLE publication;
ALTER TABLE publication_next RENAME TO publication;

CREATE TABLE membership (
  publication_id INTEGER NOT NULL REFERENCES publication(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES squad_revision(id),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  projection_sha256 TEXT NOT NULL CHECK (length(projection_sha256) = 64 AND projection_sha256 NOT GLOB '*[^0-9a-f]*'),
  projected_skills INTEGER NOT NULL CHECK (projected_skills >= 0),
  projected_tools INTEGER NOT NULL CHECK (projected_tools >= 0),
  projected_mcp INTEGER NOT NULL CHECK (projected_mcp >= 0),
  PRIMARY KEY (publication_id, revision_id),
  UNIQUE (publication_id, ordinal)
);
INSERT INTO membership SELECT pr.*, r.facts_sha256, r.projected_skills, r.projected_tools, r.projected_mcp
  FROM publication_revision pr JOIN squad_revision r ON r.id = pr.revision_id;
DROP TABLE publication_revision;
ALTER TABLE membership RENAME TO publication_revision;
CREATE INDEX publication_revision_revision ON publication_revision(revision_id);

CREATE TABLE publication_locale (
  publication_id INTEGER NOT NULL,
  revision_id INTEGER NOT NULL,
  locale TEXT NOT NULL CHECK (locale IN ('en', 'zh-CN')),
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  selector_summary TEXT NOT NULL,
  PRIMARY KEY (publication_id, revision_id, locale),
  FOREIGN KEY (publication_id, revision_id) REFERENCES publication_revision ON DELETE CASCADE
);
CREATE TABLE publication_agent_locale (
  publication_id INTEGER NOT NULL,
  revision_id INTEGER NOT NULL,
  agent_id TEXT NOT NULL,
  en_label TEXT NOT NULL,
  zh_label TEXT NOT NULL,
  en_description TEXT,
  zh_description TEXT,
  PRIMARY KEY (publication_id, revision_id, agent_id),
  FOREIGN KEY (publication_id, revision_id) REFERENCES publication_revision ON DELETE CASCADE,
  FOREIGN KEY (revision_id, agent_id) REFERENCES squad_agent
);
CREATE TABLE publication_workflow_locale (
  publication_id INTEGER NOT NULL,
  revision_id INTEGER NOT NULL,
  workflow_id TEXT NOT NULL,
  en_label TEXT NOT NULL,
  zh_label TEXT NOT NULL,
  en_description TEXT NOT NULL,
  zh_description TEXT NOT NULL,
  PRIMARY KEY (publication_id, revision_id, workflow_id),
  FOREIGN KEY (publication_id, revision_id) REFERENCES publication_revision ON DELETE CASCADE,
  FOREIGN KEY (revision_id, workflow_id) REFERENCES squad_workflow
);
CREATE TABLE publication_workflow_node_locale (
  publication_id INTEGER NOT NULL,
  revision_id INTEGER NOT NULL,
  workflow_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  en_description TEXT NOT NULL,
  zh_description TEXT NOT NULL,
  PRIMARY KEY (publication_id, revision_id, workflow_id, node_id),
  FOREIGN KEY (publication_id, revision_id) REFERENCES publication_revision ON DELETE CASCADE,
  FOREIGN KEY (revision_id, workflow_id, node_id) REFERENCES squad_workflow_node
);

INSERT INTO publication_locale SELECT pr.publication_id, l.* FROM publication_revision pr JOIN squad_revision_locale l USING (revision_id);
INSERT INTO publication_agent_locale SELECT pr.publication_id, a.revision_id, a.agent_id, a.label, a.zh_label, a.description, a.zh_description
  FROM publication_revision pr JOIN squad_agent a USING (revision_id);
INSERT INTO publication_workflow_locale SELECT pr.publication_id, w.revision_id, w.workflow_id, w.label, w.zh_label, w.description, w.zh_description
  FROM publication_revision pr JOIN squad_workflow w USING (revision_id);
INSERT INTO publication_workflow_node_locale SELECT pr.publication_id, n.revision_id, n.workflow_id, n.node_id, n.description, n.zh_description
  FROM publication_revision pr JOIN squad_workflow_node n USING (revision_id);
DROP TABLE squad_revision_locale;
ALTER TABLE squad_agent DROP COLUMN zh_label;
ALTER TABLE squad_agent DROP COLUMN zh_description;
ALTER TABLE squad_workflow DROP COLUMN zh_label;
ALTER TABLE squad_workflow DROP COLUMN zh_description;
ALTER TABLE squad_workflow_node DROP COLUMN zh_description;
ALTER TABLE squad_revision DROP COLUMN projected_skills;
ALTER TABLE squad_revision DROP COLUMN projected_tools;
ALTER TABLE squad_revision DROP COLUMN projected_mcp;
`
export const V2_DDL = V1_DDL + PREPARE_V2 + MIGRATE_V2
const V2_CHECKSUM = sha256(V2_DDL)
const MIGRATE_V3 = `
CREATE TABLE membership (
  publication_id INTEGER NOT NULL REFERENCES publication(id) ON DELETE CASCADE,
  revision_id INTEGER NOT NULL REFERENCES squad_revision(id),
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  projection_sha256 TEXT NOT NULL CHECK (length(projection_sha256) = 64 AND projection_sha256 NOT GLOB '*[^0-9a-f]*'),
  projected_skills INTEGER NOT NULL CHECK (projected_skills >= 0),
  projected_tools INTEGER NOT NULL CHECK (projected_tools >= 0),
  projected_mcp INTEGER NOT NULL CHECK (projected_mcp >= 0),
  archive_sha256 TEXT NOT NULL REFERENCES archive(sha256),
  archive_path TEXT NOT NULL CHECK (archive_path LIKE '/expert-squads/archives/%'),
  disposition TEXT NOT NULL CHECK (disposition IN ('embedded_already_available', 'bundled_market_importable')),
  PRIMARY KEY (publication_id, revision_id),
  UNIQUE (publication_id, ordinal)
);
INSERT INTO membership
  SELECT pr.*, r.archive_sha256, r.archive_path, r.disposition
  FROM publication_revision pr JOIN squad_revision r ON r.id = pr.revision_id;
DROP TABLE publication_revision;
ALTER TABLE membership RENAME TO publication_revision;
CREATE INDEX publication_revision_revision ON publication_revision(revision_id);
ALTER TABLE squad_revision DROP COLUMN archive_sha256;
ALTER TABLE squad_revision DROP COLUMN archive_path;
ALTER TABLE squad_revision DROP COLUMN disposition;
`
export const DDL = V2_DDL + MIGRATE_V3
export const SCHEMA_CHECKSUM = sha256(DDL)

function fingerprint(source: Database) {
  return source
    .query<
      { name: string; type: string; sql: string },
      []
    >("SELECT name, type, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all()
}

function verifyObjects(database: Database, ddl: string) {
  const expected = new Database(":memory:", { strict: true })
  try {
    expected.run(ddl)
    if (JSON.stringify(fingerprint(expected)) !== JSON.stringify(fingerprint(database))) {
      throw new WebsiteRegistryIntegrityError("Website Registry SQLite objects drifted from the canonical DDL")
    }
  } finally {
    expected.close()
  }
}

function schemaState(database: Database) {
  const rows = database
    .query<{ version: number; checksum: string }, []>("SELECT version, checksum FROM registry_schema")
    .all()
  const schema = rows[0]
  if (rows.length === 1 && schema) {
    if (schema.version === SCHEMA_VERSION && schema.checksum === SCHEMA_CHECKSUM) {
      verifyObjects(database, DDL)
      return "current"
    }
    if (schema.version === 2 && schema.checksum === V2_CHECKSUM) {
      verifyObjects(database, V2_DDL)
      return "v2"
    }
    if (schema.version === 1 && schema.checksum === V1_CHECKSUM) {
      verifyObjects(database, V1_DDL)
      return "v1"
    }
    if (
      schema.version === 1 &&
      schema.checksum === LEGACY_SCHEMA_CHECKSUM &&
      sha256(JSON.stringify(fingerprint(database))) === LEGACY_SCHEMA_FINGERPRINT
    )
      return "legacy"
  }
  throw new WebsiteRegistryIntegrityError(
    "Website Registry schema version or DDL fingerprint does not match this release",
  )
}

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
      // The activation protocol distinguishes in-place import from legacy reset.
      // Read-only inspection accepts the exact upgrade source without mutating it.
      return schemaState(database) === "legacy" ? ("legacy" as const) : ("current" as const)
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

function migrateSchema(database: Database, from: "v1" | "v2") {
  if (
    database.query("PRAGMA foreign_key_check").get() ||
    database.query("SELECT id FROM squad_revision WHERE id NOT IN (SELECT revision_id FROM publication_revision)").get()
  ) {
    throw new WebsiteRegistryIntegrityError(`Invalid Website Registry ${from} revision references`)
  }
  if (from === "v1") {
    database.run(PREPARE_V2)
    for (const publication of database
      .query<{ id: number; resource_total: number }, []>("SELECT id, resource_total FROM publication")
      .all()) {
      const hashes = database
        .query<{ facts_sha256: string }, [number]>(
          `SELECT r.facts_sha256 FROM publication_revision pr JOIN squad_revision r ON r.id = pr.revision_id
         WHERE pr.publication_id = ? ORDER BY pr.ordinal`,
        )
        .all(publication.id)
      if (hashes.length !== publication.resource_total)
        throw new WebsiteRegistryIntegrityError(`Invalid v1 membership for publication ${publication.id}`)
      database.run("INSERT INTO publication_key VALUES (?, ?)", [
        publication.id,
        registryDigest(hashes.map((row) => row.facts_sha256)),
      ])
    }
    database.run(MIGRATE_V2)
  }
  database.run(MIGRATE_V3)
  // Reconstruct every historical publication before accepting the migration.
  // Only v1 needs its full projection digest converted to an intrinsic digest.
  for (const row of database
    .query<
      { publication_id: number; revision_id: number },
      []
    >("SELECT publication_id, revision_id FROM publication_revision")
    .all()) {
    if (from === "v2") {
      assertRevisionProjection({ sqlite: database }, row.revision_id, undefined, row.publication_id)
      continue
    }
    const { projection } = revisionProjection({ sqlite: database }, row.revision_id, row.publication_id)
    database.run("UPDATE squad_revision SET facts_sha256 = ? WHERE id = ?", [
      registryDigest(websiteRegistryFacts(projection)),
      row.revision_id,
    ])
  }
  if (database.query("PRAGMA foreign_key_check").get())
    throw new WebsiteRegistryIntegrityError("Invalid Website Registry v3 revision references")
  database.run("UPDATE registry_schema SET version = ?, checksum = ?, applied_at = ?", [
    SCHEMA_VERSION,
    SCHEMA_CHECKSUM,
    new Date().toISOString(),
  ])
  verifyObjects(database, DDL)
}

export function assertSchema(database: Database) {
  const state = schemaState(database)
  if (state === "current") return
  if (state === "legacy") throw new WebsiteRegistryIntegrityError("Unexpected legacy Website Registry")
  // Rebuilding the parent tables requires disabling cascades on this
  // connection only. Recheck under the write lock in case another opener won.
  database.run("PRAGMA foreign_keys = OFF")
  try {
    database
      .transaction(() => {
        const locked = schemaState(database)
        if (locked === "legacy") throw new WebsiteRegistryIntegrityError("Unexpected legacy Website Registry")
        if (locked !== "current") migrateSchema(database, locked)
      })
      .immediate()
  } finally {
    database.run("PRAGMA foreign_keys = ON")
  }
}

export function provisionSchema(database: Database) {
  database
    .transaction(() => {
      database.run(
        `${DDL}\nINSERT INTO registry_schema(version, checksum, applied_at) VALUES (${SCHEMA_VERSION}, ${quoteLiteral(SCHEMA_CHECKSUM)}, ${quoteLiteral(new Date().toISOString())}); INSERT INTO registry_state(singleton, active_publication_id) VALUES (1, NULL); INSERT INTO site_view_summary(singleton, total_views, updated_at) VALUES (1, 0, 0);`,
      )
    })
    .immediate()
}
