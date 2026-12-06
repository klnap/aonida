CREATE TABLE cms_content_locales (
  code text PRIMARY KEY,
  label text NOT NULL,
  direction text NOT NULL,
  flag text,
  CONSTRAINT ck_cms_content_locale_code CHECK (length(code) BETWEEN 1 AND 128),
  CONSTRAINT ck_cms_content_locale_label CHECK (length(btrim(label)) BETWEEN 1 AND 120 AND label = btrim(label)),
  CONSTRAINT ck_cms_content_locale_direction CHECK (direction IN ('ltr', 'rtl')),
  CONSTRAINT ck_cms_content_locale_flag CHECK (flag IS NULL OR flag ~ '^[A-Z]{2}$')
);

CREATE UNIQUE INDEX uq_cms_content_locale_code_ci ON cms_content_locales (lower(code));

CREATE TABLE cms_project_settings (
  id smallint PRIMARY KEY,
  project_name text NOT NULL,
  default_locale text NOT NULL REFERENCES cms_content_locales(code) ON DELETE RESTRICT,
  initialized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ck_cms_project_settings_singleton CHECK (id = 1),
  CONSTRAINT ck_cms_project_name CHECK (length(btrim(project_name)) BETWEEN 1 AND 120 AND project_name = btrim(project_name))
);

-- The Playground is a deliberately preconfigured demo. Preserve its former
-- pl/en contract once; new installations using the library start uninitialized.
INSERT INTO cms_content_locales (code, label, direction, flag) VALUES
  ('pl', 'Polski', 'ltr', 'PL'),
  ('en', 'English', 'ltr', 'GB');

INSERT INTO cms_project_settings (id, project_name, default_locale)
VALUES (1, 'TBD-CMS Playground', 'pl');
