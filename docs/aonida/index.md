# aonida. documentation

This documentation ships with the installed `aonida` version at `node_modules/aonida/dist/docs/`. It describes the consumer contracts implemented by that release.

## Start here

Resolve the framework from the workspace declaring it. If dependencies are hoisted or linked, follow the resolved package location to `dist/docs`. The installed manifest identifies the version. Read the [development skill](skills/aonida-development/SKILL.md) directly for a coding procedure. No automatic discovery inside dependencies is assumed. The CLI and starter use Bun.

For a new field or relationship begin with the model guide, then check authorization, migrations and SDK generation. For localization distinguish the model declaration from the live locale registry in Project Configuration. For provider failures compare the declared adapter with diagnostics and its application tests.

- [Install and configure an application](installation.md)
- [Framework and Model Engine](model-engine.md)
- [Models, modules, and providers](models-modules-providers.md)
- [Independent packages, request scopes and Native Tags](external-modules.md)
- [Server runtime facades](application.md#runtime-facades)
- [Application execution and Context](application.md)
- [Business operations and Management](business-operations.md)
- [Native Workflows](workflows.md)
- [Authentication, authorization and publication](authorization-publication.md)
- [Encryption and data protection](encryption.md)
- [Offline password screening](password-screening.md)
- [Progressive modularization](progressive-modularization.md)
- [Migrations and PostgreSQL](migrations.md)
- [PostgreSQL search](search.md)
- [Application and published Content caching](caching.md)
- [Dashboard extensions](dashboard.md)
- [Dashboard design system](dashboard-design.md)
- [Developer and agent interfaces](agent-experience.md)
- [SDK, CLI, and MCP](interfaces.md)
- [CLI and application diagnostics](cli-and-diagnostics.md)
- [Project Configuration](project-configuration.md)
- [Application testing](testing.md)
- [Media metadata inspection](media-metadata.md)

These installed guides intentionally cover supported public behavior only.
