import { Migration } from 'aonida/database/postgres'

export class Migration20261230000100_editorial_review_runs extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE public.editorial_review_run (
      id text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 120),
      definition_id text NOT NULL,
      definition_version integer NOT NULL CHECK (definition_version > 0),
      version integer NOT NULL CHECK (version > 0),
      status text NOT NULL CHECK (status IN ('draft', 'in-review', 'changes-requested', 'ready', 'cancelled')),
      model_id text NOT NULL,
      document_id text NOT NULL,
      locale text,
      candidate jsonb NOT NULL,
      snapshot jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      FOREIGN KEY (definition_id, definition_version)
        REFERENCES public.editorial_change(definition_id, version)
    )`)
    this.addSql(`CREATE INDEX editorial_review_run_scope ON public.editorial_review_run
      (model_id, document_id, locale, updated_at DESC)`)
    this.addSql(`CREATE TABLE public.editorial_review_event (
      run_id text NOT NULL REFERENCES public.editorial_review_run(id),
      version integer NOT NULL CHECK (version > 0),
      event jsonb NOT NULL,
      request_id uuid NOT NULL UNIQUE,
      downstream_intent jsonb NOT NULL,
      delivered_at timestamptz,
      PRIMARY KEY (run_id, version)
    )`)
    this.addSql(`CREATE INDEX editorial_review_pending ON public.editorial_review_event (run_id, version)
      WHERE delivered_at IS NULL`)
  }
}
