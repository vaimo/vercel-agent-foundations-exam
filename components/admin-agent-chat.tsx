"use client";

import { useEffect, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
import { isToolUIPart } from "ai";
import { AlertCircle, Bot, RotateCcw } from "lucide-react";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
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
import { AdminBashCard } from "@/components/admin-bash-card";
import { AdminMemoryNote } from "@/components/admin-memory-note";
import { AdminToolActivity } from "@/components/admin-tool-activity";
import type { AdminAgentUIMessage } from "@/lib/admin-agent";
import { closeInterruptedToolCalls } from "@/lib/interrupted-tool-calls";
import { cn } from "@/lib/utils";

// Starting prompts for operational questions, together covering every
// admin tool: inventory, sales, support, returns, catalog search, categories,
// sandbox computation and memory.
const SUGGESTIONS = [
  "Show me low-stock items",
  "Summarize this week's revenue",
  "Which open support tickets are urgent?",
  "Show this month's rejected returns with their orders and refunds",
  "How are hoodie sales this month?",
  "Which category earned the most revenue this month?",
  "Which products have the highest return rate?",
  "Remember: I prefer revenue in whole dollars",
];

// Each turn runs as a durable workflow (lib/workflows/admin-chat-flow.ts).
// The employee's browser keeps the conversation and the ID of the run still
// streaming, so a reload or dropped connection reconnects to that run instead
// of losing the reply; "New conversation" starts over. Admin keys are separate
// from the shop's.
const MESSAGES_KEY = "ship-it-shop:admin-chat-messages";
const RUN_KEY = "ship-it-shop:admin-chat-run-id";
const MAX_STORED_MESSAGES = 60;

function readStoredMessages(): AdminAgentUIMessage[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(MESSAGES_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** What went wrong, in words an employee can act on (no raw server text). */
function describeError(error: Error) {
  const message = error.message ?? "";
  if (/Failed to fetch chat: 401/.test(message)) {
    return { text: "Your admin session has expired. Sign in again to continue.", signIn: true };
  }
  if (/Failed to fetch chat: (5\d\d|4(08|29))/.test(message)) {
    return { text: "The admin agent is unavailable right now. Please try again.", signIn: false };
  }
  if (error.name === "TypeError" || /fetch failed|NetworkError|Load failed|Failed to fetch$/i.test(message)) {
    return { text: "Can't reach the server. Check your connection and try again.", signIn: false };
  }
  return { text: "Something went wrong. Please try again.", signIn: false };
}

const transport = new WorkflowChatTransport<AdminAgentUIMessage>({
  api: "/api/admin/chat",
  onChatSendMessage: (response) => {
    const runId = response.headers.get("x-workflow-run-id");
    if (runId) localStorage.setItem(RUN_KEY, runId);
  },
  onChatEnd: () => localStorage.removeItem(RUN_KEY),
  prepareReconnectToStreamRequest: ({ api, ...rest }) => {
    const runId = localStorage.getItem(RUN_KEY);
    if (!runId) throw new Error("No reply to resume.");
    return { ...rest, api: `/api/admin/chat/${encodeURIComponent(runId)}/stream` };
  },
});

/**
 * Loads the saved conversation after mount (localStorage isn't available
 * during server rendering), then mounts the chat with it.
 */
export function AdminAgentChat() {
  const [saved, setSaved] = useState<{ messages: AdminAgentUIMessage[]; resume: boolean } | null>(
    null,
  );
  useEffect(
    () => setSaved({ messages: readStoredMessages(), resume: Boolean(localStorage.getItem(RUN_KEY)) }),
    [],
  );
  if (!saved) return null;
  return <AdminChatSession initialMessages={saved.messages} resume={saved.resume} />;
}

function AdminChatSession({
  initialMessages,
  resume,
}: {
  initialMessages: AdminAgentUIMessage[];
  resume: boolean;
}) {
  const [input, setInput] = useState("");
  const { messages, setMessages, sendMessage, status, stop, error, regenerate } =
    useChat<AdminAgentUIMessage>({
      transport,
      messages: initialMessages,
      // Reconnect to a reply that was still streaming when the page was
      // closed or the connection dropped.
      resume,
    });

  const busy = status === "submitted" || status === "streaming";

  // Save when a message is sent and when a reply has finished, never mid-stream.
  useEffect(() => {
    if (status === "streaming") return;
    if (messages.length === 0) localStorage.removeItem(MESSAGES_KEY);
    else localStorage.setItem(MESSAGES_KEY, JSON.stringify(messages.slice(-MAX_STORED_MESSAGES)));
  }, [messages, status]);

  // Stop means stop: cut the stream, cancel the run on the server and forget
  // it, so a refresh doesn't resume it. What was shown stays.
  const stopReply = () => {
    const runId = localStorage.getItem(RUN_KEY);
    localStorage.removeItem(RUN_KEY);
    // Tool calls cut off by Stop get a "stopped" result, so their rows stop
    // spinning and the next message isn't refused for a missing result.
    void stop().finally(() => setMessages((current) => closeInterruptedToolCalls(current)));
    if (runId) {
      fetch(`/api/admin/chat/${encodeURIComponent(runId)}`, { method: "DELETE" }).catch(() => {});
    }
  };

  const newConversation = () => {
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
      <Conversation className="flex-1" aria-label="Conversation with the admin agent">
        <ConversationContent>
          {messages.length === 0 ? (
            <ConversationEmptyState
              icon={<Bot className="size-8" aria-hidden="true" />}
              title="Investigate store operations"
              description="Ask about support tickets, returns, inventory or sales. Data access is read-only. Tell me your preferences or corrections and I'll remember them in later conversations."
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
                    if (p.type === "tool-remember") {
                      return <AdminMemoryNote key={key} part={p} />;
                    }
                    if (p.type === "tool-bash") {
                      return <AdminBashCard key={key} part={p} />;
                    }
                    if (isToolUIPart(p)) {
                      return <AdminToolActivity key={key} part={p} />;
                    }
                    return null;
                  })}
                </MessageContent>
              </Message>
            ))
          )}

          {status === "submitted" && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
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
                {describeError(error).text}
              </span>
              {describeError(error).signIn ? (
                <Button size="sm" variant="outline" asChild>
                  <a href="/admin/login">Sign in</a>
                </Button>
              ) : (
                <Button size="sm" variant="outline" onClick={() => regenerate()}>
                  Retry
                </Button>
              )}
            </div>
          )}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <div className="flex flex-col gap-3 border-t p-3">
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
              // Long prompts wrap inside the chip on narrow screens instead
              // of running off the edge.
              className={cn(
                "h-auto max-w-full py-1.5 text-left whitespace-normal",
                messages.length === 0 ? "min-h-8" : "min-h-7 px-3 py-1 text-xs",
              )}
            />
          ))}
        </Suggestions>
        <PromptInput onSubmit={handleSubmit}>
          <PromptInputBody>
            <PromptInputTextarea
              value={input}
              onChange={(e) => setInput(e.currentTarget.value)}
              placeholder="Ask the admin agent…"
              aria-label="Message the admin agent"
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
                  onClick={newConversation}
                  disabled={busy}
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  New conversation
                </Button>
              )}
            </PromptInputTools>
            <PromptInputSubmit status={status} onStop={stopReply} disabled={!busy && !input.trim()} />
          </PromptInputFooter>
        </PromptInput>
      </div>
    </div>
  );
}
