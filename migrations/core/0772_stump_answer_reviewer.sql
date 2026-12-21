-- Existing reviews were made by signed-in people. reviewer_id remains the
-- native person responsible for a delegated decision.
ALTER TABLE stump_answer_reviews ADD COLUMN agent_id TEXT;
ALTER TABLE stump_answer_reviews ADD COLUMN agent_name TEXT;
ALTER TABLE stump_answer_reviews ADD COLUMN consent_id TEXT;
