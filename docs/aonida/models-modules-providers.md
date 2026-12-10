# Models, modules, and providers

Define content with the `Collection` and `Singleton` contracts exported by `aonida`. Pass model declarations through `models` in `aonida.config.ts`. The canonical schema compiler derives persistence and Content API behavior from these declarations.

Register modules explicitly in `modules`. A module may contribute models, field types, model extensions, lifecycle hooks, translations, or Dashboard contributions when those contracts are implemented by the module. Native contributions keep their module ID stable across code moves.

Providers implement capability contracts. For example, an email adapter is configured as `email`, and storage adapters are registered by named storage instance. Provider credentials belong in server configuration and must not enter browser bundles. Install an optional provider only when the application uses that capability.

Built-in server modules live in `packages/modules/native/`. IAM owns access policy and role resolution, Content owns document operations and publication, Media owns assets and references, Jobs owns execution records and scheduling, Notifications owns the inbox and comments, and Localization owns project language policy and translation. Ordering, taxonomy, and redirects each own their records and operations. PostgreSQL composition supplies the same connection and transaction to module repositories.

Runtime composition accepts declarations and provider instances; importing module or provider declarations does not activate unrelated application resources. Managed Application supplies the supported managed defaults for a normal consumer application.

The optional Content Transfer module owns JSON, CSV and XLSX import and export, plus its background jobs. Register `contentTransferModule` in `modules`. Background transfer requires the native PostgreSQL job store and explicitly private, durable artifact storage.

Use `createServerMediaProcessor` from `aonida/media/server-processing` for explicitly configured server media conversion. Image processing uses the optional Sharp dependency. Audio, video and poster processing use administrator-provisioned FFmpeg and ffprobe executables.
