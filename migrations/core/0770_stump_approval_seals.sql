-- Stump holds write-only arguments sealed until decision. Base withdrawals
-- now close some holds in SQL, without returning to the approval handler.
UPDATE agent_door_approvals SET saved=json_remove(saved,'$.sealed')
  WHERE state IN ('refused','expired','rejected','executed','uncertain')
    AND json_type(saved,'$.sealed') IS NOT NULL;

CREATE TRIGGER stump_approval_drop_seal AFTER UPDATE OF state ON agent_door_approvals
WHEN NEW.state IN ('refused','expired','rejected','executed','uncertain')
  AND json_type(NEW.saved,'$.sealed') IS NOT NULL
BEGIN
  UPDATE agent_door_approvals SET saved=json_remove(saved,'$.sealed') WHERE id=NEW.id;
END;
