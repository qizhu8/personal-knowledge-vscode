import * as native from "vscode";
import { currentHostUi, withHostUi, type HostUi } from "../host/ui-context";
export * from "vscode";

export type BrowserHostUi = HostUi;
export const withBrowserHostUi = withHostUi;
export const currentBrowserHostUi = currentHostUi;

export async function editBrowserDocument(document: native.TextDocument): Promise<boolean> {
  const ui = currentHostUi();
  if (!ui) return false;
  const version = document.version, original = document.getText();
  const value = await ui.request("editor", { title: document.uri.path, value: original });
  if (value === null) return true;
  if (typeof value !== "string" || Buffer.byteLength(value) > 2 * 1024 * 1024)
    throw new Error("The browser editor requires text no larger than 2 MiB.");
  if (document.isClosed || document.version !== version || document.getText() !== original)
    throw new Error("The document changed while editing. Your changes were not saved; reopen the latest version before trying again.");
  if (value === original) return true;
  const edit = new native.WorkspaceEdit();
  edit.replace(document.uri, new native.Range(document.positionAt(0), document.positionAt(original.length)), value);
  if (!await native.workspace.applyEdit(edit)) throw new Error("The browser document edit was not applied.");
  if (!await document.save()) throw new Error("The browser document was edited but saving failed. Inspect the host before retrying.");
  return true;
}

async function dialog(ui: BrowserHostUi, method: string, args: unknown[]): Promise<unknown> {
  if (method === "showInputBox") {
    const options = args[0] as native.InputBoxOptions | undefined;
    let value = options?.value || "", error: string | undefined;
    for (;;) {
      const selected = await ui.request("input", { title: options?.title || options?.prompt || "PKM",
        prompt: options?.prompt, password: options?.password, placeholder: options?.placeHolder, value, error });
      if (selected === null) return undefined;
      if (typeof selected !== "string" || selected.length > 65_536) throw new Error("Invalid browser input response.");
      const validation = await options?.validateInput?.(selected);
      if (!validation || typeof validation === "object" && validation.severity !== native.InputBoxValidationSeverity.Error) return selected;
      value = selected; error = typeof validation === "string" ? validation : validation.message;
    }
  }
  if (method === "showQuickPick") {
    const items = await args[0] as readonly (string | native.QuickPickItem)[];
    const options = args[1] as native.QuickPickOptions | undefined;
    const selected = await ui.request("pick", { title: options?.title || options?.placeHolder || "PKM",
      multiple: options?.canPickMany, items: items.map(item => typeof item === "string" ? { label: item } : {
        label: item.label, description: item.description, detail: item.detail, picked: item.picked,
        separator: item.kind === native.QuickPickItemKind?.Separator,
      }) });
    if (selected === null) return undefined;
    if (!Array.isArray(selected) || selected.some(index => !Number.isSafeInteger(index) || index < 0 || index >= items.length)
      || new Set(selected).size !== selected.length || !options?.canPickMany && selected.length !== 1)
      throw new Error("Invalid browser selection response.");
    return options?.canPickMany ? selected.map(index => items[index]) : items[selected[0]];
  }
  const choices = args.slice(1).filter((value): value is string | native.MessageItem => typeof value === "string"
    || !!value && typeof value === "object" && "title" in value);
  const options = args.find((value): value is native.MessageOptions => !!value && typeof value === "object" && "detail" in value);
  const selected = await ui.request("message", { title: String(args[0]), detail: options?.detail, items: choices.map(choice => ({
    label: typeof choice === "string" ? choice : choice.title,
  })) });
  if (selected === null) return undefined;
  if (!Number.isSafeInteger(selected) || typeof selected !== "number" || selected < 0 || selected >= choices.length)
    throw new Error("Invalid browser confirmation response.");
  return choices[selected];
}

const dialogs = new Set(["showInputBox", "showQuickPick", "showInformationMessage", "showWarningMessage", "showErrorMessage"]);
const hostOnly = new Set(["showOpenDialog", "showSaveDialog", "showTextDocument", "createWebviewPanel"]);
export const window = new Proxy(native.window || {}, {
  get(target, property) {
    const current = native.window || target;
    const original: unknown = Reflect.get(current, property);
    if (typeof property === "string" && (dialogs.has(property) || hostOnly.has(property))) {
      return (...args: unknown[]) => {
        const ui = currentHostUi();
        if (!ui) {
          if (typeof original !== "function") throw new Error(`VS Code window.${property} is unavailable.`);
          return Reflect.apply(original, current, args);
        }
        if (dialogs.has(property)) return dialog(ui, property, args);
        throw new Error("This action requires a native VS Code file picker, editor or auxiliary window. Open it in VS Code; no host dialog was opened.");
      };
    }
    return original;
  },
});
