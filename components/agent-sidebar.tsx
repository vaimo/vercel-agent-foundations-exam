"use client";

import { X } from "lucide-react";
import { AgentChat } from "@/components/agent-chat";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  useSidebar,
} from "@/components/ui/sidebar";

export function AgentSidebar() {
  const { isMobile, setOpen, setOpenMobile } = useSidebar();

  return (
    <Sidebar side="right" collapsible="offcanvas">
      <SidebarHeader className="flex-row items-center justify-between">
        <div className="px-2 py-1.5 text-sm font-semibold">
          Ship It Shop Agent
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={() => (isMobile ? setOpenMobile(false) : setOpen(false))}
          aria-label="Close agent panel"
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </SidebarHeader>
      <SidebarContent className="overflow-hidden p-0">
        <AgentChat />
      </SidebarContent>
    </Sidebar>
  );
}
