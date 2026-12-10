/** API 1 plugins are trusted local Node programs, not security-sandboxed extensions. */
export interface PluginContext {
  readonly apiVersion: 1;
  readonly id: string;
  readonly version: string;
  readonly storage: {
    /** Namespaced, non-secret JSON state. Missing keys return null. Total quota: 256 KiB. */
    get(key: string): Promise<unknown>;
    update(key: string, value: unknown): Promise<void>;
  };
  readonly ui: {
    showMessage(text: string): Promise<void>;
    /** Opens a text-only view. Content is never interpreted as HTML. */
    openView(view: { title: string; content: string }): Promise<void>;
  };
}
export interface PluginInstance {
  /** Exactly the local command IDs declared in pkm-plugin.json. JSON input and output only. */
  commands: Record<string, (input: unknown) => unknown | Promise<unknown>>;
  deactivate?(): void | Promise<void>;
}
export interface Plugin {
  activate(context: PluginContext): PluginInstance | Promise<PluginInstance>;
}
export interface PluginManifest {
  schema: "pkm.plugin/v1";
  id: string;
  name: string;
  description: string;
  version: string;
  apiVersion: 1;
  execution: "trusted-node";
  entry: string;
  contributes: { commands: Array<{ id: string; title: string }> };
  files: Record<string, string>;
}
