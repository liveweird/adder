-- Bounded, short-lived OIDC protocol state shared by every app replica. Only hashes of the
-- browser-visible state and hand-off code are stored. Provider tokens never enter PostgreSQL.
CREATE TABLE sso_seen_states (
    state_hash CHAR(64) PRIMARY KEY,
    expires_at BIGINT NOT NULL
);
CREATE INDEX idx_sso_seen_states_expires_at ON sso_seen_states(expires_at);

CREATE TABLE sso_handoffs (
    code_hash CHAR(64) PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    credential_revision BIGINT NOT NULL,
    bind_hash BYTEA NOT NULL,
    provider_hash CHAR(64) NOT NULL,
    expires_at BIGINT NOT NULL
);
CREATE INDEX idx_sso_handoffs_expires_at ON sso_handoffs(expires_at);
CREATE INDEX idx_sso_handoffs_user_id ON sso_handoffs(user_id);
