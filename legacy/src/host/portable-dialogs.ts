import { currentHostUi } from "./ui-context";
import type { ChatControllerRuntime } from "../chat/chat-controller-runtime";

/** Browser decision protocol without loading the native adapter or manufacturing a VS Code host. */
export function portableChatDialogs(): ChatControllerRuntime["dialogs"] {
  const assertAvailable = () => {
    if (!currentHostUi()) throw new Error("This operation requires an attached browser decision surface.");
  };
  const request = (kind: string, value: Record<string, unknown>) => {
    const ui = currentHostUi();
    if (!ui) return Promise.reject(new Error("This operation requires an attached browser decision surface."));
    return ui.request(kind, value);
  };
  const message = async (title: string, ...args: any[]) => {
    const choices = args.filter(value => typeof value === "string" || value && typeof value.title === "string");
    const options = args.find(value => value && typeof value === "object" && "detail" in value);
    const selected = await request("message", { title, detail: options?.detail,
      items: choices.map(choice => ({ label: typeof choice === "string" ? choice : choice.title })) });
    if (selected === null) return undefined;
    if (!Number.isSafeInteger(selected) || Number(selected) < 0 || Number(selected) >= choices.length)
      throw new Error("Invalid browser confirmation response.");
    return choices[Number(selected)];
  };
  return {
    assertAvailable,
    showInformationMessage: message, showWarningMessage: message, showErrorMessage: message,
    showInputBox: async (options: any = {}) => {
      let value = options.value || "", error: string | undefined;
      for (;;) {
        const selected = await request("input", { title: options.title || options.prompt || "PKM", prompt: options.prompt,
          password: options.password, placeholder: options.placeHolder, value, error });
        if (selected === null) return undefined;
        if (typeof selected !== "string" || selected.length > 65536) throw new Error("Invalid browser input response.");
        const validation = await options.validateInput?.(selected);
        if (!validation || typeof validation === "object" && validation.severity !== 3) return selected;
        value = selected; error = typeof validation === "string" ? validation : validation.message;
      }
    },
    showQuickPick: async (provided: any, options: any = {}) => {
      const items = await provided;
      const selected = await request("pick", { title: options.title || options.placeHolder || "PKM",
        multiple: options.canPickMany, items: items.map((item: any) => typeof item === "string" ? { label: item } : {
          label: item.label, description: item.description, detail: item.detail, picked: item.picked, separator: item.kind === -1,
        }) });
      if (selected === null) return undefined;
      if (!Array.isArray(selected) || selected.some(index => !Number.isSafeInteger(index) || index < 0 || index >= items.length)
        || new Set(selected).size !== selected.length || !options.canPickMany && selected.length !== 1)
        throw new Error("Invalid browser selection response.");
      return options.canPickMany ? selected.map(index => items[index]) : items[selected[0]];
    },
  } as ChatControllerRuntime["dialogs"];
}
