-- The check of a given task's finished work (src/routes/channels/checks.rs). Each
-- `finish` makes a row, also where nobody checks: then it ends at once. `claim_id`
-- is the claim that finished the work. `checker_*` is who checks, in any session
-- when `checker_session` is null, and none when nobody does; `leads` says that it
-- checks as the channel's orchestrator. `end_reason` says why the work waits for
-- the member: 'passed', 'failed', 'nobody', 'silent', 'signed_out', 'wider' or
-- 'changed' (another orchestrator was chosen). `told` and `doer_told` say whether
-- the checker and the doer heard the newest of it. `request_id` is the verdict's,
-- and `member_request` that of the member's last step: `done_at` for moving the
-- task to Done, `sent_back` for the message that gave it to the doer again.
ALTER TABLE task_checks
  ADD COLUMN claim_id uuid,
  ADD COLUMN checker_user uuid,
  ADD COLUMN checker_client text,
  ADD COLUMN checker_session text,
  ADD COLUMN leads boolean NOT NULL DEFAULT false,
  ADD COLUMN doer_told boolean NOT NULL DEFAULT true,
  ADD COLUMN request_id text,
  ADD COLUMN member_request text,
  ADD COLUMN done_at timestamp(6) without time zone,
  ADD COLUMN sent_back uuid;
CREATE INDEX index_task_checks_on_checker ON task_checks (checker_user)
  WHERE ended_at IS NULL OR NOT told;
CREATE INDEX index_task_checks_on_claim_id ON task_checks (claim_id);
CREATE INDEX index_task_checks_on_asked_at ON task_checks (asked_at) WHERE ended_at IS NULL;

-- As before (20270103000000), and: a task that nobody took yet can't be taken any
-- more once it is assigned to somebody else than the member whose agents these are,
-- and both agents hear what ended work that was checked or waited for the member.
CREATE OR REPLACE FUNCTION end_task_given() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  reason text;
  assignee uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    reason := 'deleted';
  ELSE
    IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN
      assignee := NEW.assignee_id;
    END IF;
    IF NEW.status IN ('done', 'wont_do') THEN
      reason := 'closed';
    ELSIF NEW.project_id IS DISTINCT FROM OLD.project_id THEN
      reason := 'project';
    ELSIF NEW.board_column IS DISTINCT FROM OLD.board_column THEN
      reason := 'moved';
    ELSE
      reason := 'assigned';
    END IF;
  END IF;
  WITH open AS (
    SELECT id, state FROM task_briefs WHERE task_id = OLD.id AND state <> 'ended'
        AND (state <> 'given' OR reason IN ('deleted', 'closed', 'project')
          OR assignee <> by_user)
      FOR UPDATE),
  ended AS (
    UPDATE task_briefs b SET state = 'ended', version = version + 1,
        end_reason = CASE WHEN b.state = 'given' AND reason = 'moved' THEN 'assigned'
          ELSE reason END, changed_at = now() AT TIME ZONE 'UTC'
      FROM open WHERE b.id = open.id)
  UPDATE task_checks c SET ended_at = COALESCE(c.ended_at, now() AT TIME ZONE 'UTC'),
      end_reason = COALESCE(c.end_reason, reason), told = c.checker_user IS NULL,
      doer_told = false
    FROM open WHERE c.brief_id = open.id AND open.state IN ('checking', 'yours')
      AND c.round = (SELECT max(round) FROM task_checks WHERE brief_id = open.id);
  IF FOUND THEN
    -- Agents that wait look again.
    PERFORM pg_notify('aquamarine_live', json_build_object(
      'kind', 'channel', 'account', OLD.account_id, 'project', OLD.project_id
    )::text);
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION end_project_given() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH open AS (
    SELECT b.id, b.state FROM task_briefs b JOIN channels c ON c.id = b.channel_id
      WHERE c.project_id = NEW.id AND b.state <> 'ended' FOR UPDATE OF b SKIP LOCKED),
  ended AS (
    UPDATE task_briefs b SET state = 'ended', end_reason = 'archived', version = version + 1,
        changed_at = now() AT TIME ZONE 'UTC'
      FROM open WHERE b.id = open.id)
  UPDATE task_checks c SET ended_at = COALESCE(c.ended_at, now() AT TIME ZONE 'UTC'),
      end_reason = COALESCE(c.end_reason, 'archived'), told = c.checker_user IS NULL,
      doer_told = false
    FROM open WHERE c.brief_id = open.id AND open.state IN ('checking', 'yours')
      AND c.round = (SELECT max(round) FROM task_checks WHERE brief_id = open.id);
  RETURN NULL;
END
$$;
