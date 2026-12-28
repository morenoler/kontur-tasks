-- Seed each issue with real, indexed comment, change, outbox and SSE history.
-- A finished historic event must not be delivered to the current sessions again.
-- Builds one slice at a time to bound transaction size and pending FK checks.
create temp table load_slice as
select i.id,i.tenant_id,i.creator_id,i.key,i.created_at,i.updated_at
from issues i join load_projects p on p.id=i.project_id where p.pos between $1 and $2;
