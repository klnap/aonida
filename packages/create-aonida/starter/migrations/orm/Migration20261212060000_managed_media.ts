import { Migration } from 'aonida/migrations'

/** Rename in place. A conflicting user table must stop migration before any data is moved. */
export class Migration20261212060000_managed_media extends Migration {
  override up(): void {
    this.addSql('ALTER TABLE public.media_objects RENAME TO media')
    this.addSql('ALTER TABLE public.media_references RENAME TO media_reference')
    this.addSql('ALTER TABLE public.media_reference ADD COLUMN field text, ADD COLUMN position integer, ADD COLUMN usage jsonb')
    this.addSql('CREATE UNIQUE INDEX media_reference_position ON public.media_reference (owner_model,scope,record_id,locale,field,position) WHERE field IS NOT NULL')
  }
}
