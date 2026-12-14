import { Migration } from 'aonida/migrations'

/** Remove legacy foreign keys for logical references after the transactional Content integrity layer is installed. */
export class Migration20261212040000_reference_isolation extends Migration {
  override up(): void {
    this.addSql('ALTER TABLE IF EXISTS public.articles DROP CONSTRAINT IF EXISTS articles_category_categories_id_fk;')
    this.addSql('ALTER TABLE IF EXISTS public.articles_published DROP CONSTRAINT IF EXISTS articles_published_category_categories_id_fk;')
    this.addSql('ALTER TABLE IF EXISTS public.articles_related_articles_relations DROP CONSTRAINT IF EXISTS articles_related_articles_relations_target_id_articles_id_fk;')
    this.addSql('ALTER TABLE IF EXISTS public.articles_published_related_articles_relations DROP CONSTRAINT IF EXISTS articles_published_related_articles_relations_target_id_article;')
    this.addSql('ALTER TABLE IF EXISTS public.assets DROP CONSTRAINT IF EXISTS assets_poster_assets_id_fk;')
    this.addSql('ALTER TABLE IF EXISTS public.products_categories_relations DROP CONSTRAINT IF EXISTS products_categories_relations_target_id_categories_id_fk;')
    this.addSql('ALTER TABLE IF EXISTS public.products_published_categories_relations DROP CONSTRAINT IF EXISTS products_published_categories_relations_target_id_categories_id;')
    this.addSql('ALTER TABLE IF EXISTS public.cms_notifications DROP CONSTRAINT IF EXISTS fk_cms_notifications_recipient;')
    this.addSql('ALTER TABLE IF EXISTS public.cms_notification_preferences DROP CONSTRAINT IF EXISTS fk_cms_notification_preferences_recipient;')
  }
}
