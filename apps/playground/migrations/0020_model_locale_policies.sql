-- Persist only explicit Selected policies. A model without rows dynamically uses all registered locales.
CREATE TABLE cms_model_locale_policies (
  model text NOT NULL,
  locale text NOT NULL REFERENCES cms_content_locales(code) ON DELETE RESTRICT,
  CONSTRAINT pk_cms_model_locale_policies PRIMARY KEY (model, locale),
  CONSTRAINT ck_cms_model_locale_policy_model CHECK (length(btrim(model)) >= 1 AND model = btrim(model))
);

CREATE INDEX ix_cms_model_locale_policies_locale ON cms_model_locale_policies (locale);
