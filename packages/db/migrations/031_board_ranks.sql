-- P1-04. Reserve ranks even when a card leaves a column or becomes hidden.
-- Swapping or compacting ranks is atomic under the board row lock.
CREATE TABLE public.board_ranks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  board_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  rank_value bigint NOT NULL CHECK (rank_value>0),
  in_backlog boolean NOT NULL DEFAULT false,
  FOREIGN KEY (tenant_id,board_id) REFERENCES public.boards(tenant_id,id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  UNIQUE (tenant_id,board_id,issue_id),
  UNIQUE (tenant_id,board_id,rank_value) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (tenant_id,id)
);
CREATE INDEX board_ranks_issue ON public.board_ranks(tenant_id,issue_id,board_id);
SELECT public.secure_tenant_table('public.board_ranks','SELECT, INSERT, UPDATE');
