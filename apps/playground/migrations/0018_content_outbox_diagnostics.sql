ALTER TABLE content_outbox_delivery
  ADD COLUMN last_error_code text,
  ADD COLUMN last_http_status smallint,
  ADD CONSTRAINT ck_content_outbox_error_code
    CHECK (last_error_code IS NULL OR length(last_error_code) BETWEEN 1 AND 64),
  ADD CONSTRAINT ck_content_outbox_http_status
    CHECK (last_http_status IS NULL OR last_http_status BETWEEN 100 AND 599);
