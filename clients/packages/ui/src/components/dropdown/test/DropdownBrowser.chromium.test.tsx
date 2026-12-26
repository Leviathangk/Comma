import "@comma/ui/styles.css";
import { cleanup, render } from "@comma/test-utils/render";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Dropdown } from "../../index";
import { SearchSelect } from "../SearchSelect";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-comma-font-size");
  document.documentElement.style.fontSize = "";
});

const languageItems = [
  { id: "system", label: "Auto detect" },
  { id: "en", label: "English" },
  { id: "zh-CN", label: "Simplified Chinese" },
];

const longEdgeItems = Array.from({ length: 20 }, (_, index) => ({
  id: `option-${index + 1}`,
  label: `Option ${index + 1}`,
}));

function ContentWidthDropdown() {
  const [value, setValue] = useState("system");
  return (
    <div className="px-3xl pt-7xl pb-3xl">
      <Dropdown
        items={languageItems}
        onChange={setValue}
        placeholder="Select language"
        size="sm"
        value={value}
        width="content"
      />
    </div>
  );
}

describe("Dropdown browser geometry", () => {
  it("opens content-width popover and selects an option", async () => {
    await page.viewport(800, 600);
    render(<ContentWidthDropdown />);

    const trigger = page.getByRole("button", { name: /Auto detect/ });
    await userEvent.click(trigger);

    const listbox = page.getByRole("listbox");
    await expect.element(listbox).toBeVisible();
    const rect = listbox.element().getBoundingClientRect();
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.bottom).toBeLessThanOrEqual(600);

    await userEvent.click(page.getByRole("option", { name: "English" }));
    await expect.element(page.getByRole("button", { name: /English/ })).toBeVisible();
  });

  it("keeps long viewport-edge popover inside the viewport bounds", async () => {
    await page.viewport(800, 480);
    render(
      <div className="fixed right-xl bottom-7xl">
        <Dropdown
          defaultValue="option-3"
          items={longEdgeItems}
          size="sm"
          width="content"
        />
      </div>
    );

    await userEvent.click(page.getByRole("button", { name: /Option 3/ }));
    const listbox = page.getByRole("listbox");
    await expect.element(listbox).toBeVisible();
    const popover = listbox
      .element()
      .closest<HTMLElement>('[data-slot="dropdown-popover"]')!;
    const rect = popover.getBoundingClientRect();
    expect(rect.top).toBeGreaterThanOrEqual(0);
    expect(rect.right).toBeLessThanOrEqual(800);
    expect(rect.bottom).toBeLessThanOrEqual(480);
  });

  it("renders compact trigger heights/radii and centers selected option over trigger", async () => {
    await page.viewport(800, 600);
    const cases = [
      { size: "xs" as const, triggerHeight: 28, triggerRadius: 6, rowHeight: 32 },
      { size: "sm" as const, triggerHeight: 28, triggerRadius: 6, rowHeight: 36 },
      { size: "md" as const, triggerHeight: 32, triggerRadius: 8, rowHeight: 40 },
    ];

    for (const entry of cases) {
      cleanup();
      render(
        <div className="p-24">
          <Dropdown
            ariaLabel={`Select ${entry.size}`}
            defaultValue="en"
            items={languageItems}
            size={entry.size}
          />
        </div>
      );

      const trigger = page.getByRole("button", { name: `Select ${entry.size}` });
      const triggerEl = trigger.element();
      const triggerRect = triggerEl.getBoundingClientRect();
      expect(triggerRect.height).toBeCloseTo(entry.triggerHeight, 1);
      expect(
        Number.parseFloat(getComputedStyle(triggerEl).borderTopLeftRadius)
      ).toBeCloseTo(entry.triggerRadius, 1);

      await userEvent.click(trigger);
      const selectedOption = page.getByRole("option", { name: "English" });
      await expect.element(selectedOption).toBeVisible();
      const optionRect = selectedOption.element().getBoundingClientRect();
      expect(optionRect.height).toBeCloseTo(entry.rowHeight, 1);

      const triggerCenterY = triggerRect.top + triggerRect.height / 2;
      const optionCenterY = optionRect.top + optionRect.height / 2;
      expect(Math.abs(optionCenterY - triggerCenterY)).toBeLessThanOrEqual(1.5);
    }

    cleanup();
    render(
      <div className="p-24">
        <SearchSelect
          display="English"
          emptyText="No match"
          items={() => languageItems}
          label="Search language"
          onChange={() => {}}
          searchPlaceholder="Search…"
          value="en"
        />
      </div>
    );

    const searchTrigger = page.getByRole("button", { name: "Search language" });
    const searchTriggerEl = searchTrigger.element();
    expect(searchTriggerEl.getBoundingClientRect().height).toBeCloseTo(28, 1);
    expect(
      Number.parseFloat(getComputedStyle(searchTriggerEl).borderTopLeftRadius)
    ).toBeCloseTo(6, 1);
  });

  it("keeps selected option centered over trigger at smaller (14px) and larger (20px) root font sizes", async () => {
    await page.viewport(960, 720);
    const eightItems = Array.from({ length: 8 }, (_, index) => ({
      id: `option-${index + 1}`,
      label: `Option ${index + 1}`,
    }));
    const fontPrefs = [
      { pref: "smaller", px: 14 },
      { pref: "larger", px: 20 },
    ] as const;
    const sizes = ["xs", "sm", "md"] as const;

    for (const { pref, px } of fontPrefs) {
      document.documentElement.setAttribute("data-comma-font-size", pref);
      document.documentElement.style.fontSize = `${px}px`;

      for (const size of sizes) {
        cleanup();
        render(
          <div className="px-24 pt-[300px]">
            <Dropdown
              ariaLabel={`Scaled ${pref} ${size}`}
              defaultValue="option-6"
              items={eightItems}
              size={size}
            />
          </div>
        );

        const trigger = page.getByRole("button", { name: `Scaled ${pref} ${size}` });
        const triggerRect = trigger.element().getBoundingClientRect();
        await userEvent.click(trigger);

        const selectedOption = page.getByRole("option", { name: "Option 6" });
        await expect.element(selectedOption).toBeVisible();
        const optionRect = selectedOption.element().getBoundingClientRect();

        const triggerCenterY = triggerRect.top + triggerRect.height / 2;
        const optionCenterY = optionRect.top + optionRect.height / 2;
        expect(Math.abs(optionCenterY - triggerCenterY)).toBeLessThanOrEqual(1.5);
      }
    }
  });

  it("lays out virtualized rows without overlap or gaps at smaller (14px) and larger (20px) root font sizes", async () => {
    await page.viewport(960, 720);
    const sixtyItems = Array.from({ length: 60 }, (_, index) => ({
      id: `item-${index + 1}`,
      label: `Item ${index + 1}`,
    }));
    const fontPrefs = [
      { pref: "smaller", px: 14 },
      { pref: "larger", px: 20 },
    ] as const;

    for (const { pref, px } of fontPrefs) {
      document.documentElement.setAttribute("data-comma-font-size", pref);
      document.documentElement.style.fontSize = `${px}px`;

      cleanup();
      render(
        <div className="p-24">
          <Dropdown
            ariaLabel={`Virtualized ${pref}`}
            defaultValue="item-1"
            items={sixtyItems}
            size="sm"
            virtualized
          />
        </div>
      );

      const trigger = page.getByRole("button", { name: `Virtualized ${pref}` });
      await userEvent.click(trigger);

      const listbox = page.getByRole("listbox");
      await expect.element(listbox).toBeVisible();

      const optionRects = Array.from(
        listbox.element().querySelectorAll<HTMLElement>('[role="option"]')
      )
        .map((el) => el.getBoundingClientRect())
        .filter((rect) => rect.height > 0)
        .toSorted((a, b) => a.top - b.top);

      expect(optionRects.length).toBeGreaterThanOrEqual(4);
      for (let i = 1; i < optionRects.length; i += 1) {
        const prev = optionRects[i - 1]!;
        const next = optionRects[i]!;
        expect(Math.abs(next.top - prev.bottom)).toBeLessThanOrEqual(1);
        expect(Math.abs(next.top - prev.top - prev.height)).toBeLessThanOrEqual(1);
      }
    }
  });
});
