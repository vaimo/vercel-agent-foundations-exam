"use client";

import { useEffect, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
import {
  isToolUIPart,
  lastAssistantMessageIsCompleteWithToolCalls,
  type DynamicToolUIPart,
  type ToolUIPart,
} from "ai";
import { AlertCircle, Check, RotateCcw, ShoppingBag } from "lucide-react";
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
import { closeInterruptedToolCalls } from "@/lib/interrupted-tool-calls";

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

// Each chat turn runs as a durable workflow (lib/workflows/chat-flow.ts).
// The browser keeps the conversation and the ID of the run still streaming,
// so a reload or dropped connection reconnects to that run instead of losing
// the reply. Only the shopper's own chat is stored, in their own browser.
const MESSAGES_KEY = "ship-it-shop:chat-messages";
const RUN_KEY = "ship-it-shop:chat-run-id";
const MAX_STORED_MESSAGES = 50;

function readStoredMessages(): ShoppingAgentUIMessage[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(MESSAGES_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const transport = new WorkflowChatTransport<ShoppingAgentUIMessage>({
  api: "/api/chat",
  onChatSendMessage: (response) => {
    const runId = response.headers.get("x-workflow-run-id");
    if (runId) localStorage.setItem(RUN_KEY, runId);
  },
  onChatEnd: () => localStorage.removeItem(RUN_KEY),
  prepareReconnectToStreamRequest: ({ api, ...rest }) => {
    const runId = localStorage.getItem(RUN_KEY);
    if (!runId) throw new Error("No chat reply to resume.");
    return { ...rest, api: `/api/chat/${encodeURIComponent(runId)}/stream` };
  },
});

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

/**
 * Loads the saved conversation after mount (localStorage isn't available
 * during server rendering), then mounts the chat with it.
 */
export function AgentChat() {
  const [saved, setSaved] = useState<{
    messages: ShoppingAgentUIMessage[];
    resume: boolean;
  } | null>(null);

  useEffect(() => {
    setSaved({
      messages: readStoredMessages(),
      resume: Boolean(localStorage.getItem(RUN_KEY)),
    });
  }, []);

  if (!saved) return null;
  return <ChatSession initialMessages={saved.messages} resume={saved.resume} />;
}

function ChatSession({
  initialMessages,
  resume,
}: {
  initialMessages: ShoppingAgentUIMessage[];
  resume: boolean;
}) {
  const [input, setInput] = useState("");

  const { messages, setMessages, sendMessage, status, stop, error, regenerate, addToolOutput } =
    useChat<ShoppingAgentUIMessage>({
      transport,
      messages: initialMessages,
      // Reconnect to a reply that was still streaming when the page was
      // closed or the connection dropped.
      resume,
      // Resume the agent once the shopper answers a client-side tool (the return form).
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithToolCalls,
    });

  const busy = status === "submitted" || status === "streaming";

  // Save the conversation as soon as a message is sent and when a reply has
  // finished, never mid-stream: after a reload, the unfinished reply comes
  // back from the workflow run instead.
  useEffect(() => {
    if (status === "streaming") return;
    if (messages.length === 0) localStorage.removeItem(MESSAGES_KEY);
    else localStorage.setItem(MESSAGES_KEY, JSON.stringify(messages.slice(-MAX_STORED_MESSAGES)));
  }, [messages, status]);

  // Stop means stop: cut the stream, cancel the run on the server (no more
  // model or tool calls) and forget it, so a refresh doesn't resume it.
  // What was already shown stays in the conversation.
  const stopReply = () => {
    const runId = localStorage.getItem(RUN_KEY);
    localStorage.removeItem(RUN_KEY);
    // Tool calls cut off by Stop get a "stopped" result, so their rows stop
    // spinning and the next message isn't refused for a missing result.
    void stop().finally(() => setMessages((current) => closeInterruptedToolCalls(current)));
    if (runId) {
      fetch(`/api/chat/${encodeURIComponent(runId)}`, { method: "DELETE" }).catch(() => {});
    }
  };

  const newChat = () => {
    if (busy) return;
    setMessages([]);
    localStorage.removeItem(MESSAGES_KEY);
    localStorage.removeItem(RUN_KEY);
  };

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
                      case "tool-openReturnForm":
                        return (
                          <AgentReturnForm
                            key={key}
                            invocation={p}
                            onSubmit={(output) =>
                              addToolOutput({
                                tool: "openReturnForm",
                                toolCallId: p.toolCallId,
                                output,
                              })
                            }
                          />
                        );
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
            <PromptInputTools>
              {messages.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8 gap-1.5 px-2 text-xs text-muted-foreground"
                  onClick={newChat}
                  disabled={busy}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  New chat
                </Button>
              )}
            </PromptInputTools>
            <PromptInputSubmit
              status={status}
              onStop={stopReply}
              disabled={!busy && !input.trim()}
            />
          </PromptInputFooter>
        </PromptInput>
      </div>
    </div>
  );
}
