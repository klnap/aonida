# Translation glossary

Use the optional glossary to agree on terms while editing localized text and Rich Text. It requires no translation provider. Register it once in the existing model list.

```ts
import { translationGlossary } from 'aonida'

const models = [products, articles, translationGlossary()]
```

Include `models` in the App config. Generate, review and apply the ordinary application migration before opening the Dashboard. Existing applications acquire no glossary table until they opt in. Reserve the model ID `translationGlossary`. For predictable suggestions set the editorial source locale, for example `translationDrift: { sourceLocale: 'en' }`. When no workspace source is available the editor uses the default locale or the first started translation.

## Managing terms

Open **Settings → Localization → Translation glossary** or the collection in navigation. Use the standard search, target-language picker, source-locale filter, page controls, create, edit and confirmed trash actions. Select multiple rows for bulk actions. Use **All Languages** to include concepts without a translation in the selected locale.

Each document ID represents one meaning. Enter the source term and exact registered source code, for example `en`. Context, optional model ID and field path, case sensitivity and **Do not translate** apply to the concept. Preferred terms, accepted alternatives and discouraged terms (one per line) and usage notes belong to individual target languages. Leave scope blank for general use. Give different meanings separate records and describe them clearly.

Grant glossary model and field access like any other collection. Separate read, create, update and trash permissions. Use the model locale policy for language availability. Source term, source code and context are shared with authorized concept readers. Model and field scope narrow suggestions only. Use permissions to protect confidential terms. The model and fields have public delivery disabled. Suggestions use authenticated collection reads with the target locale and exact stored values.

## Using suggestions

Open **Translation glossary** below a target text field or choose **Focus field** on its cell in **Translations**. The server checks the saved source. The panel checks the current target locally. Insert a suggestion explicitly into an empty editable text field. For existing text or Rich Text copy the term and place it manually. Review the result before saving. A suggestion or warning never changes a field automatically or blocks publication.

Open the panel to match all eligible concepts independently of management pagination. A saved document, full read grants on both models and access to both locales are required. Glossaries with custom read policies are unavailable for matching. One request covers localized text fields in a document. Results stay fresh for five seconds for that actor, version and language pair. Normal collection edits invalidate matches. Refresh to see changes from another session. Typing does not transmit field text. Public delivery performs no glossary lookups.

The server reads 500 candidates at a time in one snapshot. It reports incomplete results when limited by 20,000 candidates, four seconds of cooperative processing, 100 matches, 32 fields or 48,000 characters in total. Narrow the source or catalog before relying on an incomplete result.

Matching checks the first literal occurrence using NFC, normalized whitespace, locale-aware case handling and word boundaries. At the same position longer phrases win, then stable IDs. Equal spans retain their contexts and suppress ambiguous warnings. It considers the first 12,000 text characters, 2,000 Rich Text nodes, 24 levels and 20 alternatives or discouraged terms per list. It does not interpret regular expressions, infer grammatical forms or disambiguate meanings. Word boundaries can vary by language and runtime. Private locale identifiers use English segmentation when Intl cannot accept the identifier.

## Use Cases

- A merchandising team keeps collection names consistent across regional storefronts.
- A museum distinguishes technical vocabulary from the same words used in public descriptions.
- A brand protects a product name during translation.

## Example Usage

An e-commerce editor creates **Collection** in English with context “curated product group”, preferred Polish **Kolekcja** and German **Kollektion**. The editor scopes the concept to the product model. In the Polish translation of a product title, open the glossary and insert **Kolekcja** into the empty field. A matching concept on management page 80 appears without paging through the glossary.

A museum adds another meaning of **Collection** for the object catalog with Polish **Zbiór** and a note explaining when to use **Kolekcja**. A curator reads the context and copies the correct term into Rich Text.

A brand manager creates **Aonida** with **Do not translate** and case sensitivity enabled. If a translation omits the original name the editor sees a reminder and decides how to correct it.
