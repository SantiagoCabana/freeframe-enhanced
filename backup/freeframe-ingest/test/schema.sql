-- Espejo del esquema de FreeFrame, limitado a lo que toca el sidecar.
--
-- Transcrito de apps/api/models/{user,project,folder,asset}.py. Los enums usan
-- los mismos literales porque en FreeFrame name == value en todos los casos.
--
-- No es el esquema completo: faltan columnas que el sidecar nunca lee. Lo que
-- si se replica con fidelidad son las claves foraneas, los NOT NULL y los
-- constraints unicos, que son los que pueden hacer fallar un INSERT.

CREATE TYPE userstatus AS ENUM ('active', 'invited', 'deactivated');
CREATE TYPE projectrole AS ENUM ('owner', 'editor', 'reviewer', 'viewer');
CREATE TYPE assettype AS ENUM ('image', 'image_carousel', 'audio', 'video');
CREATE TYPE assetstatus AS ENUM ('draft', 'in_review', 'approved', 'rejected', 'archived');
CREATE TYPE processingstatus AS ENUM ('uploading', 'processing', 'ready', 'failed');
CREATE TYPE filetype AS ENUM ('image', 'audio', 'video');

CREATE TABLE users (
    id                       UUID PRIMARY KEY,
    email                    VARCHAR(255) NOT NULL UNIQUE,
    name                     VARCHAR(255),
    avatar_url               VARCHAR(1000),
    password_hash            VARCHAR(255),
    status                   userstatus NOT NULL DEFAULT 'active',
    is_superadmin            BOOLEAN NOT NULL DEFAULT FALSE,
    email_verified           BOOLEAN NOT NULL DEFAULT FALSE,
    invite_token             VARCHAR(255),
    invite_token_expires_at  TIMESTAMPTZ,
    preferences              JSONB DEFAULT '{}',
    token_version            INTEGER NOT NULL DEFAULT 1,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at               TIMESTAMPTZ
);

CREATE TABLE projects (
    id             UUID PRIMARY KEY,
    name           VARCHAR(255) NOT NULL,
    description    VARCHAR(2000),
    project_type   VARCHAR(50),
    created_by     UUID NOT NULL REFERENCES users(id),
    poster_s3_key  VARCHAR(1000),
    is_public      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at     TIMESTAMPTZ
);

CREATE TABLE project_members (
    id          UUID PRIMARY KEY,
    project_id  UUID NOT NULL REFERENCES projects(id),
    user_id     UUID NOT NULL REFERENCES users(id),
    role        projectrole NOT NULL,
    invited_by  UUID REFERENCES users(id),
    invited_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at  TIMESTAMPTZ,
    CONSTRAINT uq_project_members_project_user UNIQUE (project_id, user_id)
);

CREATE TABLE folders (
    id          UUID PRIMARY KEY,
    project_id  UUID NOT NULL REFERENCES projects(id),
    parent_id   UUID REFERENCES folders(id),
    name        VARCHAR(255) NOT NULL,
    created_by  UUID NOT NULL REFERENCES users(id),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at  TIMESTAMPTZ
);

CREATE TABLE assets (
    id           UUID PRIMARY KEY,
    project_id   UUID NOT NULL REFERENCES projects(id),
    name         VARCHAR(255) NOT NULL,
    description  VARCHAR(2000),
    asset_type   assettype NOT NULL,
    status       assetstatus DEFAULT 'draft',
    rating       INTEGER,
    assignee_id  UUID REFERENCES users(id),
    folder_id    UUID REFERENCES folders(id),
    due_date     TIMESTAMPTZ,
    keywords     JSONB DEFAULT '[]',
    created_by   UUID NOT NULL REFERENCES users(id),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at   TIMESTAMPTZ
);

CREATE INDEX ix_assets_project_folder_deleted ON assets (project_id, folder_id, deleted_at);

CREATE TABLE asset_versions (
    id                 UUID PRIMARY KEY,
    asset_id           UUID NOT NULL REFERENCES assets(id),
    version_number     INTEGER NOT NULL,
    processing_status  processingstatus DEFAULT 'uploading',
    upload_id          VARCHAR(255),
    last_activity_at   TIMESTAMPTZ,
    created_by         UUID NOT NULL REFERENCES users(id),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at         TIMESTAMPTZ,
    CONSTRAINT uq_asset_versions_asset_version UNIQUE (asset_id, version_number)
);

CREATE TABLE media_files (
    id                 UUID PRIMARY KEY,
    version_id         UUID NOT NULL REFERENCES asset_versions(id),
    file_type          filetype NOT NULL,
    original_filename  VARCHAR(500) NOT NULL,
    mime_type          VARCHAR(100) NOT NULL,
    file_size_bytes    BIGINT NOT NULL,
    s3_key_raw         VARCHAR(1000) NOT NULL,
    s3_key_processed   VARCHAR(1000),
    s3_key_thumbnail   VARCHAR(1000),
    width              INTEGER,
    height             INTEGER,
    duration_seconds   DOUBLE PRECISION,
    fps                DOUBLE PRECISION,
    sequence_order     INTEGER,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
