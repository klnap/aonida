import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type { PropsWithChildren } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Dialog } from "@base-ui/react/dialog";
import { Button } from "./ui/button.js";
import { cn } from "cn";

interface PromptCopy {
  readonly title: string;
  readonly description: string;
  readonly confirmText: string;
  readonly cancelText: string;
  readonly variant?: "danger" | "confirmation";
}

type PromptContent = (
  translate: TFunction<"dashboard">,
  language: string,
) => PromptCopy;
type Ask = (content: PromptContent) => Promise<boolean>;

interface Request {
  readonly content: PromptContent;
  readonly opener: HTMLElement | null;
  readonly resolve: (accepted: boolean) => void;
}

const PromptContext = createContext<Ask | undefined>(undefined);

export function useDashboardPrompt(): Ask {
  const ask = useContext(PromptContext);
  if (!ask) throw new Error("Dashboard prompt provider is missing.");
  return ask;
}

export function DashboardPrompts({ children }: PropsWithChildren) {
  const pending = useRef<Request | undefined>(undefined);
  const [request, setRequest] = useState<Request>();
  const ask = useCallback<Ask>((content) => {
    // Each confirmation belongs to one operation. Another request must not reuse its decision.
    if (pending.current) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const opener =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      const next = { content, opener, resolve };
      pending.current = next;
      setRequest(next);
    });
  }, []);
  useEffect(
    () => () => {
      const current = pending.current;
      pending.current = undefined;
      current?.resolve(false);
    },
    [],
  );
  return (
    <PromptContext.Provider value={ask}>
      {children}
      {request && (
        <ActivePrompt
          request={request}
          finish={(accepted) => {
            if (pending.current !== request) return;
            pending.current = undefined;
            setRequest(undefined);
            request.resolve(accepted);
          }}
        />
      )}
    </PromptContext.Provider>
  );
}

function ActivePrompt({
  request,
  finish,
}: {
  request: Request;
  finish: (accepted: boolean) => void;
}) {
  const { t, i18n } = useTranslation("dashboard");
  const copy = request.content(t, i18n.language);
  const [open, setOpen] = useState(true);
  const accepted = useRef(false);
  const close = (decision: boolean) => {
    accepted.current = decision;
    setOpen(false);
  };
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) accepted.current = false;
      }}
      onOpenChangeComplete={(next) => {
        if (!next) finish(accepted.current);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 isolate z-[70] bg-black/30 duration-100 supports-backdrop-filter:backdrop-blur-sm data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0" />
        <Dialog.Viewport className="rhea fixed inset-0 z-[71] flex items-center justify-center overflow-y-auto overscroll-contain p-4">
          <Dialog.Popup
            initialFocus
            finalFocus={() => {
              if (
                request.opener?.isConnected &&
                !request.opener.matches(":disabled, [aria-disabled=true]")
              ) {
                request.opener.focus({ preventScroll: true });
                return false;
              }
              return true;
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Escape" &&
                (event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229)
              ) {
                event.preventDefault();
                event.preventBaseUIHandler();
              }
            }}
            className={cn(
              "w-full max-w-[calc(100%-2rem)] overflow-hidden rounded-[min(var(--radius-4xl),24px)] bg-popover p-6 text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/5 outline-none duration-100 sm:max-w-md dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            )}
          >
            <header className="grid grid-rows-[auto_1fr] gap-1.5 text-left">
              <Dialog.Title className="font-heading text-base leading-none font-medium">
                {copy.title}
              </Dialog.Title>
              <Dialog.Description className="text-sm text-muted-foreground">
                {copy.description}
              </Dialog.Description>
            </header>
            <footer className="mt-6 flex justify-end gap-2">
              <Dialog.Close render={<Button type="button" variant="outline" />}>
                {copy.cancelText}
              </Dialog.Close>
              <Button
                type="button"
                variant={copy.variant === "danger" ? "destructive" : "default"}
                onClick={() => close(true)}
              >
                {copy.confirmText}
              </Button>
            </footer>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
