"use client";

import { useState } from "react";
import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithToolCalls,
  type DynamicToolUIPart,
  type ToolUIPart,
} from "ai";
import { AlertCircle, Check, ShoppingBag } from "lucide-react";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  type PromptInputMessage,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ShoppingAgentUIMessage } from "@/lib/agent";
import {
  AgentCategoryTiles,
  AgentOrderCard,
  AgentProductCard,
  AgentProductList,
  AgentReturnCard,
} from "@/components/agent-tool-cards";
import { AgentReturnForm } from "@/components/agent-return-form";
import type { ReturnFormOrder } from "@/lib/order-actions";

// One starter per capability: categories, catalog browsing, text search,
// product details, order lookup, and returns.
const SUGGESTIONS = [
  "What categories do you have?",
  "Browse all products",
  "Show me black mugs",
  "Is the black hoodie in stock?",
  "Do you have the Black Bucket Hat?",
  "What's in order 11111?",
  "I'd like to return an order",
];

/** Fallback progress line for tools without a card; never shows tool names. */
function ToolStatus({ part }: { part: ToolUIPart | DynamicToolUIPart }) {
  const [running, done] = ["Working…", "Done"];
  const finished = part.state === "output-available" || part.state === "output-error";
  return (
    <div
      className="flex items-center gap-2 text-xs text-muted-foreground"
      role="status"
    >
      {finished ? <Check className="size-3.5" aria-hidden="true" /> : <Spinner className="size-3.5" />}
      {finished ? done : running}
    </div>
  );
}

export function AgentChat() {
  const [input, setInput] = useState("");

  const { messages, sendMessage, status, stop, error, regenerate, addToolOutput } =
    useChat<ShoppingAgentUIMessage>({
      transport: new DefaultChatTransport({ api: "/api/chat" }),
      // Resume the agent once the shopper answers a client-side tool (the return form).
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    });

  /** Latest order summary the agent already looked up in this conversation. */
  const findOrder = (orderId: string): ReturnFormOrder | undefined => {
    for (let mi = messages.length - 1; mi >= 0; mi--) {
      for (const part of messages[mi].parts) {
        if (
          part.type === "tool-getOrderDetails" &&
          part.state === "output-available" &&
          part.output.ok &&
          part.output.order.id === orderId
        ) {
          return part.output.order;
        }
      }
    }
    return undefined;
  };

  const busy = status === "submitted" || status === "streaming";

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    sendMessage({ text: trimmed });
    setInput("");
  };

  const handleSubmit = (message: PromptInputMessage) => send(message.text);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Conversation className="flex-1" aria-label="Chat with the shopping assistant">
        <ConversationContent>
          {messages.length === 0 ? (
            <ConversationEmptyState
              icon={<ShoppingBag className="size-8" aria-hidden="true" />}
              title="How can I help you shop?"
              description="Ask about products, sizes, availability, or returns."
            />
          ) : (
            messages.map((m) => (
              <Message key={m.id} from={m.role}>
                <MessageContent>
                  {m.parts.map((p, i) => {
                    const key = `${m.id}-${i}`;
                    if (p.type === "text") {
                      return <MessageResponse key={key}>{p.text}</MessageResponse>;
                    }
                    switch (p.type) {
                      case "tool-searchProducts":
                        return (
                          <AgentProductList
                            key={key}
                            invocation={p}
                            onFilter={(text) => {
                              if (!busy) sendMessage({ text });
                            }}
                            disabled={busy}
                          />
                        );
                      case "tool-getProductDetails":
                        return <AgentProductCard key={key} invocation={p} />;
                      case "tool-getAllCategories":
                        return <AgentCategoryTiles key={key} invocation={p} />;
                      case "tool-getOrderDetails":
                        return <AgentOrderCard key={key} invocation={p} />;
                      case "tool-returnOrder":
                        return <AgentReturnCard key={key} invocation={p} />;
                      case "tool-selectReturnItems": {
                        const orderId = p.input?.orderId;
                        return (
                          <AgentReturnForm
                            key={key}
                            invocation={p}
                            knownOrder={orderId ? findOrder(orderId) : undefined}
                            onSubmit={(selection) =>
                              addToolOutput({
                                tool: "selectReturnItems",
                                toolCallId: p.toolCallId,
                                output: selection,
                              })
                            }
                          />
                        );
                      }
                    }
                    if (isToolUIPart(p)) {
                      return <ToolStatus key={key} part={p} />;
                    }
                    return null;
                  })}
                </MessageContent>
              </Message>
            ))
          )}

          {status === "submitted" && (
            <div
              className="flex items-center gap-2 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner /> Thinking…
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex flex-col items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
            >
              <span className="flex items-center gap-2 text-destructive">
                <AlertCircle className="size-4" aria-hidden="true" />
                Something went wrong. Please try again.
              </span>
              <Button size="sm" variant="outline" onClick={() => regenerate()}>
                Retry
              </Button>
            </div>
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <div className="flex flex-col gap-3 border-t p-3">
        {/* Always visible and wrapped (no hidden horizontal scroll); compact
            once the conversation has started so messages keep the space. */}
        <Suggestions
          className={messages.length === 0 ? "w-full flex-wrap" : "w-full flex-wrap gap-1.5"}
          aria-label="Suggested questions"
        >
          {SUGGESTIONS.map((s) => (
            <Suggestion
              key={s}
              suggestion={s}
              onClick={send}
              disabled={busy}
              className={messages.length === 0 ? undefined : "h-7 px-3 text-xs"}
            />
          ))}
        </Suggestions>
        <PromptInput onSubmit={handleSubmit}>
          <PromptInputBody>
            <PromptInputTextarea
              value={input}
              onChange={(e) => setInput(e.currentTarget.value)}
              placeholder="Ask about products or orders…"
              aria-label="Message the shopping assistant"
            />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools />
            <PromptInputSubmit
              status={status}
              onStop={stop}
              disabled={!busy && !input.trim()}
            />
          </PromptInputFooter>
        </PromptInput>
      </div>
    </div>
  );
}
