"use client";

import * as ResizablePrimitive from "react-resizable-panels";
import { cn } from "@/lib/utils";

function ResizablePanelGroup({ className, ...props }: React.ComponentProps<typeof ResizablePrimitive.PanelGroup>) {
    return (
        <ResizablePrimitive.PanelGroup
            data-slot="resizable-panel-group"
            className={cn("flex h-full w-full data-[panel-group-direction=vertical]:flex-col", className)}
            {...props}
        />
    );
}

function ResizablePanel(props: React.ComponentProps<typeof ResizablePrimitive.Panel>) {
    return <ResizablePrimitive.Panel data-slot="resizable-panel" {...props} />;
}

/** A 1px divider with a wider invisible hit area and a visible grip on hover/drag. */
function ResizableHandle({ className, ...props }: React.ComponentProps<typeof ResizablePrimitive.PanelResizeHandle>) {
    return (
        <ResizablePrimitive.PanelResizeHandle
            data-slot="resizable-handle"
            className={cn(
                "group relative flex w-px shrink-0 items-center justify-center bg-border outline-none transition-colors",
                "after:absolute after:inset-y-0 after:left-1/2 after:w-2 after:-translate-x-1/2",
                "hover:bg-primary/40 data-[resize-handle-state=drag]:bg-primary focus-visible:bg-primary",
                className
            )}
            {...props}
        >
            <span className="z-10 h-8 w-1 rounded-full bg-border opacity-0 transition-opacity group-hover:opacity-100 group-data-[resize-handle-state=drag]:bg-primary group-data-[resize-handle-state=drag]:opacity-100" />
        </ResizablePrimitive.PanelResizeHandle>
    );
}

export { ResizablePanelGroup, ResizablePanel, ResizableHandle };
