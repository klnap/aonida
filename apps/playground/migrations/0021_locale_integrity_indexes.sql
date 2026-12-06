-- Support restrictive locale deletion and model-policy usage checks without scanning content history.
CREATE INDEX ix_categories_locales_locale ON categories_locales (locale);
CREATE INDEX ix_categories_locales_published_locale ON categories_locales_published (locale);
CREATE INDEX ix_categories_revisions_locale ON categories_revisions (locale) WHERE locale IS NOT NULL;
CREATE INDEX ix_comment_threads_model_locale ON editorial_comment_threads (model, (anchor ->> 'locale'));
CREATE INDEX ix_media_references_locale_owner ON media_references (locale, owner_model);
