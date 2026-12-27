# Dashboard Inspector

The Dashboard Inspector is a development-only overlay for checking extension plan targets and rendered contributions. It is included when the Dashboard is bundled with Vite's development environment and removed when `import.meta.env.DEV` is false.

Open the **Inspector** button at the bottom right of the Dashboard. The panel lists built-in and extension target IDs, owners, the operations registered in the compiled plan, contributions active in rendered targets, and diagnostics for overlapping singleton operations. Select an element target to outline its rendered host element. Use **Copy ID** to copy a target ID.

Target highlighting does not add a DOM wrapper. It annotates a direct host element rendered by an `ExtensionPoint`; targets whose rendered result is a component or fragment remain discoverable in the panel but cannot be outlined by this tool.

The inspector is a development tool outside the public extension API. Production bundles omit its interface and messages. It leaves extension registration and rendering behavior unchanged.
