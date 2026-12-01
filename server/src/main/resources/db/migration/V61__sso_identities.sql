-- An administrator explicitly assigns one stable OIDC identity to an existing account.
-- Both values are retained on soft delete so deleting an account cannot release its external
-- identity for an accidental takeover. Passwords remain mandatory in this first SSO release.
ALTER TABLE users
    ADD COLUMN sso_issuer VARCHAR(512) NULL,
    ADD COLUMN sso_subject VARCHAR(255) NULL,
    ADD CONSTRAINT ck_users_sso_identity_pair
        CHECK ((sso_issuer IS NULL) = (sso_subject IS NULL));

-- Deliberately full rather than partial over active users. PostgreSQL permits multiple NULL pairs.
CREATE UNIQUE INDEX uq_users_sso_identity ON users (sso_issuer, sso_subject);
