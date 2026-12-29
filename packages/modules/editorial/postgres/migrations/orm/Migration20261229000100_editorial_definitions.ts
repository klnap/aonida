import { Migration } from 'aonida/database/postgres'

export class Migration20261229000100_editorial_definitions extends Migration {
  override up(): void {
    this.addSql(`CREATE TABLE public.editorial_definition (
      id text PRIMARY KEY,
      version integer NOT NULL CHECK (version > 0),
      active_version integer,
      archived boolean NOT NULL DEFAULT false,
      CHECK (NOT archived OR active_version IS NULL)
    )`)
    this.addSql(`CREATE TABLE public.editorial_change (
      definition_id text NOT NULL REFERENCES public.editorial_definition(id),
      version integer NOT NULL CHECK (version > 0),
      action text NOT NULL CHECK (action IN ('create', 'save', 'activate', 'archive', 'clone')),
      draft jsonb NOT NULL,
      actor text NOT NULL CHECK (length(actor) > 0),
      changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (definition_id, version)
    )`)
    this.addSql(`ALTER TABLE public.editorial_definition
      ADD FOREIGN KEY (id, version) REFERENCES public.editorial_change(definition_id, version)
        DEFERRABLE INITIALLY DEFERRED,
      ADD FOREIGN KEY (id, active_version) REFERENCES public.editorial_change(definition_id, version)
        DEFERRABLE INITIALLY DEFERRED`)
    this.addSql(`CREATE TABLE public.editorial_binding (
      model_id text PRIMARY KEY,
      definition_id text NOT NULL REFERENCES public.editorial_definition(id)
    )`)
    this.addSql('CREATE INDEX editorial_binding_definition ON public.editorial_binding (definition_id)')
  }
}
