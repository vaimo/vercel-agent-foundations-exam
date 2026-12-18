"use client";

import { useId, useState } from "react";
import { ChevronDown, Lightbulb } from "lucide-react";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import { cn } from "@/lib/utils";

type ChatSuggestionsProps = {
  suggestions: readonly string[];
  onSelect: (suggestion: string) => void;
  disabled?: boolean;
  /** True once the conversation has messages. */
  started: boolean;
};

/**
 * Starter prompts above the chat input. Before the first message they are
 * all shown, wrapped. Once the conversation has started they shrink, and on
 * phones they fold behind a "Suggestions" button so they don't take over the
 * screen from the conversation.
 */
export function ChatSuggestions({
  suggestions,
  onSelect,
  disabled,
  started,
}: ChatSuggestionsProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();

  const select = (suggestion: string) => {
    setOpen(false);
    onSelect(suggestion);
  };

  return (
    <div className="flex flex-col gap-2">
      {started && (
        <button
          type="button"
          className="flex w-fit items-center gap-1.5 rounded-full text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:hidden"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((value) => !value)}
        >
          <Lightbulb className="size-3.5" aria-hidden />
          Suggestions
          <ChevronDown
            className={cn(
              "size-3.5 transition-transform",
              open && "rotate-180",
            )}
            aria-hidden
          />
        </button>
      )}
      {/* On phones the list scrolls within a third of the screen, and after
          the first message it stays hidden until the button opens it. */}
      <div
        id={listId}
        className={cn(
          "max-h-[33svh] overflow-y-auto overscroll-contain sm:max-h-none sm:overflow-visible",
          started && !open && "hidden sm:block",
        )}
      >
        <Suggestions
          // Wrapped, never a hidden horizontal scroll.
          className={cn("w-full flex-wrap", started && "gap-1.5")}
          aria-label="Suggested questions"
        >
          {suggestions.map((s) => (
            <Suggestion
              key={s}
              suggestion={s}
              onClick={select}
              disabled={disabled}
              // Long prompts wrap inside the chip on narrow screens instead of
              // running off the edge.
              className={cn(
                "h-auto max-w-full py-1.5 text-left whitespace-normal",
                started ? "min-h-7 px-3 py-1 text-xs" : "min-h-8",
              )}
            />
          ))}
        </Suggestions>
      </div>
    </div>
  );
}
