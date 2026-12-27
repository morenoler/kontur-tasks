-- Preserve M1 bookmarks and their IDs. Each row points at exactly one
-- tenant-scoped resource. Deleting a filter also removes its personal star.
ALTER TABLE public.favorites
  DROP CONSTRAINT favorites_target,
  ADD COLUMN board_id uuid,
  ADD COLUMN filter_id uuid,
  ADD CONSTRAINT favorites_target CHECK (num_nonnulls(project_id, issue_id, board_id, filter_id) = 1),
  ADD FOREIGN KEY (tenant_id, board_id) REFERENCES public.boards(tenant_id, id) ON DELETE CASCADE,
  ADD FOREIGN KEY (tenant_id, filter_id) REFERENCES public.filters(tenant_id, id) ON DELETE CASCADE,
  ADD UNIQUE (tenant_id, user_id, board_id),
  ADD UNIQUE (tenant_id, user_id, filter_id);

CREATE INDEX recent_issues_by_user ON public.recent_items(tenant_id, user_id, viewed_at DESC, issue_id)
  WHERE issue_id IS NOT NULL;
CREATE INDEX discussion_recent ON public.comments(tenant_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;
