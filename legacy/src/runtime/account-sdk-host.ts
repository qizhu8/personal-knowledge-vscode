import type { CopilotSdkNativeHost } from "../chat/chat-native-ports";
import type { PortableApiChatOptions } from "../chat/portable-api-chat";

export interface ReviewedAccountSdkHost {
  /** Must reject when this exact reviewed client/account/grant generation is no longer current. */
  assertCurrent(): void;
  readonly host: Required<Pick<CopilotSdkNativeHost, "authentication" | "env">> & Pick<CopilotSdkNativeHost, "sdkRuntime">;
}

/** In-process owner injection only. No account request, manifest, or JSON setting accepts this factory. */
export type ReviewedAccountSdkHostFactory = (binding: Readonly<{
  root: string; workspacePaths: readonly string[];
}>) => ReviewedAccountSdkHost | undefined;

export function withReviewedAccountSdkHost(
  nativeClient: NonNullable<PortableApiChatOptions["nativeClient"]>,
  factory: ReviewedAccountSdkHostFactory | undefined,
  binding: { root: string; workspacePaths: readonly string[]; assertCurrent(): void },
): NonNullable<PortableApiChatOptions["nativeClient"]> {
  if (!factory) return nativeClient;
  const context = Object.freeze({ root: binding.root, workspacePaths: Object.freeze([...binding.workspacePaths]) });
  return {
    get toolsAvailable() { binding.assertCurrent(); return nativeClient.toolsAvailable; },
    native: new Proxy(nativeClient.native, {
      apply(target, _receiver, args) {
        binding.assertCurrent();
        const host = Reflect.apply(target, nativeClient, args);
        if (!["native model discovery", "native model inference"].includes(args[0])) return host;
        const reviewed = factory(context);
        if (!reviewed) return host;
        const current = () => { binding.assertCurrent(); reviewed.assertCurrent(); };
        current();
        const authentication = reviewed.host.authentication;
        const appRoot = reviewed.host.env.appRoot;
        if (typeof authentication?.getSession !== "function" || typeof appRoot !== "string" || !appRoot)
          throw new Error("Reviewed SDK capability requires its exact authentication port and runtime environment.");
        const getSession = authentication.getSession;
        const sdkAuthentication = new Proxy(authentication, {
          get(target, key, receiver) {
            if (key !== "getSession") return Reflect.get(target, key, receiver);
            return async (...parameters: unknown[]) => {
              current();
              const session = await Reflect.apply(getSession, target, parameters);
              current();
              return session;
            };
          },
        });
        const env = Object.freeze({ get appRoot() { current(); return appRoot; } });
        return new Proxy(host, {
          get(target, key, receiver) {
            if (key === "authentication") { current(); return sdkAuthentication; }
            if (key === "env") { current(); return env; }
            if (key === "sdkRuntime") { current(); return reviewed.host.sdkRuntime; }
            if (key === "assertCurrent") return () => { binding.assertCurrent(); host.assertCurrent?.(); };
            return Reflect.get(target, key, receiver);
          },
        });
      },
    }),
  };
}
