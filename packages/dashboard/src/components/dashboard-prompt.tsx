import { Icon } from './ui/icon.js'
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
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "./ui/alert-dialog.js";
import type { DashboardActionIcon } from "../core/extensions/dashboard-actions.js";

interface PromptCopy {
  readonly title: string;
  readonly description: string;
  readonly confirmText: string;
  readonly confirmIcon?: DashboardActionIcon;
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
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) accepted.current = false;
      }}
      onOpenChangeComplete={(next) => {
        if (!next) finish(accepted.current);
      }}
    >
      <AlertDialogContent className="bg-background text-foreground"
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
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="font-heading text-base leading-none">
            {copy.title}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-sm text-muted-foreground">
            {copy.description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel type="button">
            {copy.cancelText}
          </AlertDialogCancel>
          <AlertDialogAction
            type="button"
            variant={copy.variant === "danger" ? "destructive" : "default"}
            onClick={() => close(true)}
          >
            {copy.confirmIcon && <Icon icon={copy.confirmIcon} />}
            {copy.confirmText}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
