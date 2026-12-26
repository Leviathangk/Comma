import { render, screen } from "@comma/test-utils/render";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { InboxItemMenuPopover } from "../InboxItemMenu";

describe("InboxItemMenuPopover", () => {
  it("orders notification actions before a separator and Archive task", () => {
    const triggerRef = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={triggerRef} type="button">
          Actions
        </button>
        <InboxItemMenuPopover
          actions={["mark-unread", "delete", "archive"]}
          isOpen
          onAction={vi.fn()}
          onOpenChange={vi.fn()}
          pointerOffsets={null}
          triggerRef={triggerRef}
        />
      </>
    );

    const menu = screen.getByRole("menu");
    const items = screen.getAllByRole("menuitem");
    expect(items.map((el) => el.textContent)).toEqual([
      "Mark as unread",
      "Delete notification",
      "Archive task",
    ]);

    const separator = screen.getByRole("separator");
    const deleteItem = items[1];
    const archiveItem = items[2];
    expect(deleteItem).toBeDefined();
    expect(archiveItem).toBeDefined();
    if (!deleteItem || !archiveItem) return;
    expect(
      deleteItem.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      separator.compareDocumentPosition(archiveItem) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(menu.contains(separator)).toBe(true);
  });

  it("omits the separator when Archive task is not offered", () => {
    const triggerRef = createRef<HTMLButtonElement>();
    render(
      <>
        <button ref={triggerRef} type="button">
          Actions
        </button>
        <InboxItemMenuPopover
          actions={["mark-read", "delete"]}
          isOpen
          onAction={vi.fn()}
          onOpenChange={vi.fn()}
          pointerOffsets={null}
          triggerRef={triggerRef}
        />
      </>
    );

    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual([
      "Mark as read",
      "Delete notification",
    ]);
    expect(screen.queryByRole("separator")).toBeNull();
  });
});
