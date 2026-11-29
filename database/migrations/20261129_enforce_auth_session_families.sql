DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM refresh_tokens WHERE session_id IS NULL) THEN
    RAISE EXCEPTION 'refresh_tokens.session_id contient encore des valeurs NULL';
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_attach_legacy_refresh_token_session ON refresh_tokens;
DROP FUNCTION IF EXISTS attach_legacy_refresh_token_session();

ALTER TABLE refresh_tokens
  ALTER COLUMN session_id SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'refresh_tokens_session_id_fkey'
      AND conrelid = 'refresh_tokens'::regclass
  ) THEN
    ALTER TABLE refresh_tokens
      ADD CONSTRAINT refresh_tokens_session_id_fkey
      FOREIGN KEY (session_id)
      REFERENCES auth_sessions(id)
      ON DELETE CASCADE
      NOT VALID;
  END IF;
END $$;

ALTER TABLE refresh_tokens
  VALIDATE CONSTRAINT refresh_tokens_session_id_fkey;

COMMENT ON COLUMN refresh_tokens.session_id IS
  'Required session family for refresh rotation, revocation and reuse detection';
