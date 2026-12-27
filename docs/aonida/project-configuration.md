# Project Configuration

`app.config.ts` configures the code-first application: PostgreSQL connection, models, modules, providers, and supported startup options. App project configuration is a separate, portable representation of supported settings. It currently covers the runtime locale registry, default locale, and supported model locale policies.

The App project API exposes `exportConfiguration`, `planConfiguration`, and `applyConfiguration`. Export reads current state; plan is read-only; apply treats its input as untrusted, revalidates the target and current state, and applies eligible changes transactionally. Omitted values are preserved. Locales are not deleted, and the dynamic `All` locale option is not persisted as a fixed list.

Use the CLI or authorized Management API to perform these operations. There is no automatic startup reconciliation, stored plan, or infrastructure provisioning.

## Language groups and fallback

A group is a display label. Set **Language group** in Dashboard Settings → Localization to put related variants together. **Content fallback** independently names one registered language. Neither the group, the spelling of a tag, the default language nor the translation review source implies inheritance. Projects can omit both options.

### Use Cases

- A publisher groups English, US, British and Australian editions. US readers can see the English edition while an editor prepares a separate US translation.
- A museum groups Chinese scripts for navigation while keeping their texts independent. A missing Traditional Chinese translation stays missing.

### Example Usage

After initialization, review a partial configuration against the current installation. The same locale metadata works with `locale.registerLocale` and `locale.updateLocale`.

```ts
const plan = await app.run(({ locale }) => locale.planConfiguration({
  version: 1,
  localization: {
    locales: [
      { code: 'en', group: 'English' },
      { code: 'en-US', group: 'English', fallback: 'en' },
      { code: 'en-GB', group: 'English', fallback: 'en' },
      { code: 'en-AU', group: 'English' },
      { code: 'pt', group: 'Portuguese' },
      { code: 'pt-BR', group: 'Portuguese', fallback: 'pt' },
      { code: 'pt-PT', group: 'Portuguese' },
      { code: 'fr', group: 'French', fallback: 'en' },
      { code: 'fr-FR', group: 'French' },
      { code: 'fr-CA', group: 'French', fallback: 'fr' },
      { code: 'zh-Hans', group: 'Chinese' },
      { code: 'zh-Hant', group: 'Chinese' },
      { code: 'zh-Hant-TW', group: 'Chinese', fallback: 'zh-Hant' },
    ],
  },
}))
// After reviewing the changes and blockers on this installation
if (plan.eligible && plan.changesRequired) await app.run(({ locale }) => locale.applyConfiguration(plan))
```

Omit a property to preserve it. Send `null` to clear it. A chain can contain up to 16 distinct registered locales including the requested one. Duplicate declarations, cycles, self-links and unknown targets are rejected. Remove inbound links before deleting a locale. Configuration application rechecks the plan under the project lock.

For Management v1 configuration export, plan and apply, request `Accept: application/vnd.aonida.localization+json` to round-trip routing metadata. These operations require full model and locale scope. Ordinary JSON project and locale responses keep the original closed shape. Callers with human locale management access can also set or clear properties through locale create and update.

### Which content is returned

Public Content queries, including SDK queries and PostgreSQL search, choose **one whole eligible translation per document** before filtering, sorting and pagination. A Canadian French request tries fr-CA, fr, then en. The path stops at the first disabled or unauthorized language. The requested locale must itself be allowed. The selected row supplies localized fields and links. Related records independently resolve from the requested locale under their own policy. Shared fields remain on the parent. There is no public source marker or translation inventory.

- Missing, draft-only and unpublished variants on publishing models have no public row. A model without publication uses its current saved row. No eligible row means an absent result.
- Once selected, the row is authoritative. A missing field keeps its normal projection, including null where applicable. Explicit null, an empty string, an empty array, cleared relationships or a deliberately blank translation never trigger field-level inheritance. Removing the variant makes it absent again.
- Working previews, Local document operations, Management reads, translation status, history and review remain exact. Use the Content API for delivery. Opening or reading a missing translation never creates it. Create or edit that locale explicitly. Publication and restoration target only the chosen scope.

Apply the reviewed forward native migration `Native0002_locale_routing` before starting the upgraded application. It adds two nullable columns to the registry and preserves existing identifiers, translation data and policies. Follow the [upgrade procedure](migrations.md#native-installations-and-upgrades). Cache versions follow the registry and source model writes across instances. Reissue cursor queries from the first page after changing routing.
